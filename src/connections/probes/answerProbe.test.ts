/**
 * Tests for the answer connection test: a fake chat model through `createModel`
 * (with the platform `fetch` stubbed where a response is needed), and the real
 * model factory against a local HTTP stub server.
 */

import http from "node:http";
import type { AddressInfo } from "node:net";
import { BaseChatModel } from "@langchain/core/language_models/chat_models";
import type { BaseMessage } from "@langchain/core/messages";
import { AIMessage } from "@langchain/core/messages";
import type { ChatResult } from "@langchain/core/outputs";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type {
  LibrarianModelOptions,
  LibrarianModelSettings,
} from "../../librarian/createLibrarianModel";
import { LibrarianConfigurationError } from "../../librarian/types";
import { logger } from "../../utils/logger";
import type { ProbeResult } from "../types";
import {
  type AnswerModelFactory,
  type AnswerProbeValues,
  answerProbe,
} from "./answerProbe";

/** What the fake model does when called. */
type Behaviour =
  | { reply: AIMessage["content"] }
  | { fail: unknown }
  | { hang: true }
  /** Sends one request through the given `fetch`, then throws an error with the status. */
  | { http: { status: number; body: unknown } };

/** A chat model that replies, fails or waits for the abort, as told. */
class FakeChatModel extends BaseChatModel {
  readonly calls: BaseMessage[][] = [];
  /** The `fetch` the factory was given. */
  fetch: typeof fetch | undefined;

  constructor(private readonly behaviour: Behaviour) {
    super({});
  }

  _llmType(): string {
    return "fake";
  }

  async _generate(
    messages: BaseMessage[],
    options: this["ParsedCallOptions"],
  ): Promise<ChatResult> {
    this.calls.push(messages);
    if ("fail" in this.behaviour) {
      throw this.behaviour.fail;
    }
    if ("http" in this.behaviour) {
      const { status, body } = this.behaviour.http;
      vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
        new Response(typeof body === "string" ? body : JSON.stringify(body), { status }),
      );
      await this.fetch?.("http://model.test/v1/chat/completions", { method: "POST" });
      throw apiError(
        status,
        `${status} ${typeof body === "string" ? body : JSON.stringify(body)}`,
      );
    }
    if ("hang" in this.behaviour) {
      await new Promise((_, reject) => {
        options.signal?.addEventListener("abort", () => reject(new Error("aborted")));
      });
    }
    const content = "reply" in this.behaviour ? this.behaviour.reply : "";
    return {
      generations: [
        {
          text: typeof content === "string" ? content : "",
          message: new AIMessage({ content }),
        },
      ],
    };
  }
}

/** An SDK-like API error with a status; its message may quote the body. */
function apiError(status: number, message = `${status} error`): Error {
  return Object.assign(new Error(message), { status });
}

/** A factory that records the settings and returns a fake model. */
function factory(behaviour: Behaviour): {
  createModel: AnswerModelFactory;
  model: FakeChatModel;
  settings: LibrarianModelSettings[];
  envs: NodeJS.ProcessEnv[];
} {
  const model = new FakeChatModel(behaviour);
  const settings: LibrarianModelSettings[] = [];
  const envs: NodeJS.ProcessEnv[] = [];
  return {
    model,
    settings,
    envs,
    createModel: async (given, env, options: LibrarianModelOptions) => {
      settings.push(given);
      envs.push(env);
      model.fetch = options.fetch;
      return model;
    },
  };
}

function values(overrides: Partial<AnswerProbeValues> = {}): AnswerProbeValues {
  return {
    model: "openai:qwen3",
    baseUrl: "http://127.0.0.1:8000/v1",
    apiKey: "submitted-key",
    requestOptions: "",
    ...overrides,
  };
}

function codes(result: ProbeResult): string[] {
  return result.findings.map((finding) => finding.code);
}

function messageOf(result: ProbeResult, code: string): string | undefined {
  return result.findings.find((finding) => finding.code === code)?.message;
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("answerProbe", () => {
  it("passes on a reply and reports the time", async () => {
    const { createModel, model } = factory({ reply: "ready" });

    const result = await answerProbe(values(), { env: {}, createModel });

    expect(result.ok).toBe(true);
    expect(messageOf(result, "replied")).toMatch(/^The model replied in \d+ ms\.$/);
    expect(model.calls).toHaveLength(1);
  });

  it("passes on a reply made of content blocks with text", async () => {
    const { createModel } = factory({
      reply: [
        { type: "thinking", thinking: "short" },
        { type: "text", text: "ready" },
      ],
    });

    const result = await answerProbe(values({ model: "anthropic:claude-haiku-5-5" }), {
      env: {},
      createModel,
    });

    expect(result.ok).toBe(true);
  });

  it("builds the model with the submitted values, a small output limit and the given env", async () => {
    const { createModel, settings, envs } = factory({ reply: "ready" });
    const env = { ANTHROPIC_API_KEY: "env-anthropic-key" };

    await answerProbe(values({ requestOptions: '{"top_k":20}' }), { env, createModel });

    expect(settings).toEqual([
      {
        model: "openai:qwen3",
        baseUrl: "http://127.0.0.1:8000/v1",
        apiKey: "submitted-key",
        temperature: 0.3,
        maxOutputTokens: 64,
        requestOptions: '{"top_k":20}',
      },
    ]);
    expect(envs[0]).toBe(env);
  });

  it("fails with the configuration error's message when the model cannot be created", async () => {
    const createModel: AnswerModelFactory = async () => {
      throw new LibrarianConfigurationError("librarian.requestOptions is not valid JSON");
    };

    const result = await answerProbe(values(), { env: {}, createModel });

    expect(result.ok).toBe(false);
    expect(result.findings).toEqual([
      {
        level: "error",
        code: "configuration_invalid",
        message: "librarian.requestOptions is not valid JSON",
      },
    ]);
  });

  it("fails with the status only when the error body has neither accepted shape", async () => {
    const bodies: Array<[label: string, body: unknown]> = [
      ["other JSON", { message: "internal page text" }],
      ["other error member", { error: "internal page text" }],
      ["not JSON", "<html>internal page text</html>"],
    ];
    for (const [label, body] of bodies) {
      const { createModel } = factory({ http: { status: 500, body } });

      const result = await answerProbe(values(), { env: {}, createModel });

      expect.soft(result.ok, label).toBe(false);
      expect.soft(result.findings, label).toEqual([
        {
          level: "error",
          code: "request_failed",
          message: "The model failed to reply (HTTP 500).",
        },
      ]);
    }
  });

  it("fails with the provider's message when the error body has an accepted shape", async () => {
    const bodies: Array<[label: string, body: unknown]> = [
      [
        "nested",
        { type: "error", error: { type: "overloaded_error", message: "Overloaded" } },
      ],
      ["vLLM flat", { object: "error", message: "Overloaded", code: 500 }],
    ];
    for (const [label, body] of bodies) {
      const { createModel } = factory({ http: { status: 500, body } });

      const result = await answerProbe(values(), { env: {}, createModel });

      expect
        .soft(messageOf(result, "request_failed"), label)
        .toBe("The model failed to reply (HTTP 500: Overloaded).");
    }
  });

  it("finds the status of an error wrapped as the cause of another", async () => {
    const wrapped = Object.assign(new Error("Input exceeded the context window"), {
      cause: apiError(400),
    });
    const { createModel } = factory({ fail: wrapped });

    const result = await answerProbe(values(), { env: {}, createModel });

    expect(messageOf(result, "request_failed")).toBe(
      "The model failed to reply (HTTP 400).",
    );
  });

  it("names a refused key, a missing model, a timeout and an unreachable server", async () => {
    const refused = Object.assign(new Error("Connection error."), {
      cause: Object.assign(new Error("fetch failed"), {
        cause: { code: "ECONNREFUSED" },
      }),
    });
    const cases: Array<[behaviour: Behaviour, code: string]> = [
      [{ fail: apiError(401) }, "key_rejected"],
      [{ fail: apiError(403) }, "key_rejected"],
      [{ fail: apiError(404) }, "not_found"],
      [{ hang: true }, "timeout"],
      [{ fail: refused }, "unreachable"],
    ];
    for (const [behaviour, code] of cases) {
      const { createModel } = factory(behaviour);

      const result = await answerProbe(values(), {
        env: {},
        createModel,
        requestTimeoutMs: 20,
      });

      expect.soft(codes(result), code).toEqual([code]);
    }
  });

  it("fails an empty reply, with the reasoning-model hint for an openai model", async () => {
    const { createModel } = factory({ reply: "" });

    const openai = await answerProbe(values(), { env: {}, createModel });
    const anthropic = await answerProbe(values({ model: "anthropic:claude-haiku-5-5" }), {
      env: {},
      createModel,
    });

    expect(openai.ok).toBe(false);
    expect(messageOf(openai, "empty_reply")).toContain(
      '{"chat_template_kwargs":{"enable_thinking":false}}',
    );
    expect(anthropic.ok).toBe(false);
    expect(messageOf(anthropic, "empty_reply")).toBe(
      "The model returned an empty reply.",
    );
  });

  it("keeps a marker key out of every result and log line", async () => {
    const marker = "marker-key-3f9c1d";
    const logged: string[] = [];
    for (const method of ["debug", "info", "warn", "error"] as const) {
      vi.spyOn(logger, method).mockImplementation((message: string) => {
        logged.push(message);
      });
    }
    for (const method of ["log", "info", "warn", "error", "debug"] as const) {
      vi.spyOn(console, method).mockImplementation((...args: unknown[]) => {
        logged.push(args.map(String).join(" "));
      });
    }
    const echoes = `invalid key ${marker}`;
    const behaviours: Behaviour[] = [
      { reply: "ready" },
      { reply: "" },
      { http: { status: 401, body: { type: "error", error: { message: echoes } } } },
      { http: { status: 500, body: { object: "error", message: echoes } } },
      { fail: apiError(500, echoes) },
      { fail: new Error(echoes) },
    ];
    const results: unknown[] = [];
    for (const behaviour of behaviours) {
      for (const model of ["openai:qwen3", "anthropic:claude-haiku-5-5"]) {
        const { createModel } = factory(behaviour);
        results.push(
          await answerProbe(values({ model, apiKey: marker }), { env: {}, createModel }),
        );
      }
    }
    const fromEnv = factory({
      http: { status: 401, body: { error: { message: echoes } } },
    });
    results.push(
      await answerProbe(values({ model: "anthropic:claude-haiku-5-5", apiKey: "" }), {
        env: { ANTHROPIC_API_KEY: marker },
        createModel: fromEnv.createModel,
      }),
    );

    expect(JSON.stringify(results)).not.toContain(marker);
    expect(logged.join("\n")).not.toContain(marker);
  });
});

describe("answerProbe with the real model factory", () => {
  let server: http.Server;
  let stubUrl: string;
  let reply: { status: number; body: unknown };

  beforeAll(async () => {
    server = http.createServer((req, res) => {
      req.resume();
      req.on("end", () => {
        res.writeHead(reply.status, { "Content-Type": "application/json" });
        res.end(JSON.stringify(reply.body));
      });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    stubUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterAll(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  });

  it("reports the provider's message that each client received", async () => {
    const cases: Array<[label: string, values: AnswerProbeValues, body: unknown]> = [
      [
        "openai",
        values({ baseUrl: `${stubUrl}/v1` }),
        { error: { message: "bad key", type: "invalid_request_error" } },
      ],
      [
        "anthropic",
        values({ model: "anthropic:claude-test", baseUrl: stubUrl }),
        { type: "error", error: { type: "authentication_error", message: "bad key" } },
      ],
    ];
    for (const [label, given, body] of cases) {
      reply = { status: 401, body };

      const result = await answerProbe(given, { env: {}, requestTimeoutMs: 5_000 });

      expect.soft(result.findings, label).toEqual([
        {
          level: "error",
          code: "key_rejected",
          message: "The server refused the key (HTTP 401: bad key).",
        },
      ]);
    }
  });

  it("reports the status only for a body with neither accepted shape", async () => {
    reply = { status: 401, body: { message: "internal page text" } };

    const result = await answerProbe(values({ baseUrl: `${stubUrl}/v1` }), {
      env: {},
      requestTimeoutMs: 5_000,
    });

    expect(result.findings).toEqual([
      {
        level: "error",
        code: "key_rejected",
        message: "The server refused the key (HTTP 401).",
      },
    ]);
  });
});

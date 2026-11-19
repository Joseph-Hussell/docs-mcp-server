/**
 * Tests for creating the answer model, against a local HTTP stub server. The
 * `OPENAI_*` variables hold marker values during each test, so a request that
 * used them would show the marker or reach the marker's path.
 */

import http from "node:http";
import type { AddressInfo } from "node:net";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import {
  ANTHROPIC_THINKING_HEADROOM_TOKENS,
  createLibrarianModel,
  type LibrarianModelSettings,
  OPENAI_DEFAULT_BASE_URL,
} from "./createLibrarianModel";
import { LibrarianConfigurationError } from "./types";

/** What the stub received in one request. */
interface Received {
  url?: string;
  headers: http.IncomingHttpHeaders;
  body: Record<string, unknown>;
}

const MARKER_KEY = "marker-openai-api-key";
const MARKED_VARIABLES = [
  "OPENAI_API_KEY",
  "OPENAI_API_BASE",
  "OPENAI_BASE_URL",
] as const;

const OPENAI_REPLY = {
  id: "chatcmpl-1",
  object: "chat.completion",
  created: 0,
  model: "test-model",
  choices: [
    {
      index: 0,
      message: { role: "assistant", content: "hello" },
      finish_reason: "stop",
    },
  ],
  usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
};

const ANTHROPIC_REPLY = {
  id: "msg_1",
  type: "message",
  role: "assistant",
  model: "claude-test",
  content: [{ type: "text", text: "hello" }],
  stop_reason: "end_turn",
  stop_sequence: null,
  usage: { input_tokens: 1, output_tokens: 1 },
};

let server: http.Server;
let stubUrl: string;
const received: Received[] = [];
const savedEnv: Partial<Record<string, string>> = {};
/** When set, the stub answers every request with status 500. */
let failEveryRequest = false;

beforeAll(async () => {
  server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      const text = Buffer.concat(chunks).toString("utf8");
      received.push({
        url: req.url,
        headers: req.headers,
        body: text ? JSON.parse(text) : {},
      });
      if (failEveryRequest) {
        res.writeHead(500, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: { message: "server error" } }));
        return;
      }
      const reply = req.url?.endsWith("/messages") ? ANTHROPIC_REPLY : OPENAI_REPLY;
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify(reply));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  stubUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

beforeEach(() => {
  for (const name of MARKED_VARIABLES) {
    savedEnv[name] = process.env[name];
  }
  process.env.OPENAI_API_KEY = MARKER_KEY;
  // Both point at the stub, under paths of their own, so a request that used them
  // is seen rather than refused.
  process.env.OPENAI_API_BASE = `${stubUrl}/marker-api-base`;
  process.env.OPENAI_BASE_URL = `${stubUrl}/marker-base-url`;
});

afterEach(() => {
  for (const name of MARKED_VARIABLES) {
    const value = savedEnv[name];
    if (value === undefined) {
      delete process.env[name];
    } else {
      process.env[name] = value;
    }
  }
  received.length = 0;
  failEveryRequest = false;
  vi.restoreAllMocks();
});

afterAll(async () => {
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
});

/** Settings for the stub's OpenAI-compatible route, overridden by `fields`. */
function openaiSettings(
  fields: Partial<LibrarianModelSettings> = {},
): LibrarianModelSettings {
  return {
    model: "openai:test-model",
    baseUrl: `${stubUrl}/v1`,
    apiKey: "librarian-key",
    temperature: 0.3,
    maxOutputTokens: 1500,
    requestOptions: '{"chat_template_kwargs":{"enable_thinking":false}}',
    ...fields,
  };
}

/** Settings for the stub's Anthropic route, overridden by `fields`. */
function anthropicSettings(
  fields: Partial<LibrarianModelSettings> = {},
): LibrarianModelSettings {
  return {
    model: "anthropic:claude-test",
    baseUrl: stubUrl,
    apiKey: "librarian-anthropic-key",
    temperature: 0.3,
    maxOutputTokens: 1500,
    requestOptions: "",
    ...fields,
  };
}

describe("createLibrarianModel with the openai provider", () => {
  it("sends the request to librarian.baseUrl with librarian.apiKey, never the OPENAI_* values", async () => {
    const model = await createLibrarianModel(openaiSettings());

    await model.invoke("hi");

    expect(received).toHaveLength(1);
    expect(received[0].url).toBe("/v1/chat/completions");
    expect(received[0].headers.authorization).toBe("Bearer librarian-key");
    expect(JSON.stringify(received[0])).not.toContain("marker");
  });

  it("puts requestOptions, the token limit and the temperature in the request body", async () => {
    const model = await createLibrarianModel(openaiSettings());

    await model.invoke("hi");

    expect(received[0].body).toMatchObject({
      model: "test-model",
      chat_template_kwargs: { enable_thinking: false },
      max_tokens: 1500,
      temperature: 0.3,
    });
  });

  it("sends a placeholder key when a base URL is set without a key", async () => {
    const model = await createLibrarianModel(openaiSettings({ apiKey: "" }));

    await model.invoke("hi");

    expect(received[0].headers.authorization).toBe("Bearer not-needed");
  });

  it("uses OpenAI's own address, not OPENAI_API_BASE, when only a key is set", async () => {
    const requests: Request[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      requests.push(new Request(input, init));
      return new Response(JSON.stringify(OPENAI_REPLY), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    });
    const model = await createLibrarianModel(openaiSettings({ baseUrl: "" }));

    await model.invoke("hi");

    expect(requests).toHaveLength(1);
    expect(requests[0].url).toBe(`${OPENAI_DEFAULT_BASE_URL}/chat/completions`);
    expect(requests[0].headers.get("authorization")).toBe("Bearer librarian-key");
    expect(received).toHaveLength(0);
  });

  it("reports the model as not configured without a base URL or a key", async () => {
    const pending = createLibrarianModel(openaiSettings({ baseUrl: "", apiKey: "" }));

    await expect(pending).rejects.toThrow(LibrarianConfigurationError);
    await expect(pending).rejects.toThrow(/librarian\.baseUrl.*OPENAI_/);
  });

  // Slower than a unit test should be: LangChain waits about 1 s, then 2 s, between attempts.
  it("tries a failing server at most three times", { timeout: 20_000 }, async () => {
    failEveryRequest = true;
    const model = await createLibrarianModel(openaiSettings());

    await expect(model.invoke("hi")).rejects.toThrow();

    expect(received.length).toBeGreaterThan(0);
    expect(received.length).toBeLessThanOrEqual(3);
  });

  it("raises LibrarianConfigurationError for requestOptions that are not JSON", async () => {
    await expect(
      createLibrarianModel(openaiSettings({ requestOptions: "{enable_thinking:false" })),
    ).rejects.toThrow(LibrarianConfigurationError);
  });

  it("raises LibrarianConfigurationError for a model without a provider", async () => {
    await expect(
      createLibrarianModel(openaiSettings({ model: "test-model" })),
    ).rejects.toThrow(LibrarianConfigurationError);
  });
});

describe("createLibrarianModel with the anthropic provider", () => {
  it("sends librarian.apiKey to librarian.baseUrl", async () => {
    const model = await createLibrarianModel(anthropicSettings(), {
      ANTHROPIC_API_KEY: "env-anthropic-key",
    });

    await model.invoke("hi");

    expect(received).toHaveLength(1);
    expect(received[0].url).toBe("/v1/messages");
    expect(received[0].headers["x-api-key"]).toBe("librarian-anthropic-key");
  });

  it("adds the thinking headroom to max_tokens and sends no sampling parameters", async () => {
    const model = await createLibrarianModel(anthropicSettings(), {});

    await model.invoke("hi");

    expect(received[0].body.max_tokens).toBe(1500 + ANTHROPIC_THINKING_HEADROOM_TOKENS);
    expect(received[0].body).not.toHaveProperty("temperature");
    expect(received[0].body).not.toHaveProperty("top_p");
    expect(received[0].body).not.toHaveProperty("top_k");
  });

  it("puts requestOptions in the request body", async () => {
    const model = await createLibrarianModel(
      anthropicSettings({ requestOptions: '{"output_config":{"effort":"low"}}' }),
      {},
    );

    await model.invoke("hi");

    expect(received[0].body).toMatchObject({ output_config: { effort: "low" } });
  });

  it("falls back to ANTHROPIC_API_KEY when librarian.apiKey is empty", async () => {
    const model = await createLibrarianModel(anthropicSettings({ apiKey: "" }), {
      ANTHROPIC_API_KEY: "env-anthropic-key",
    });

    await model.invoke("hi");

    expect(received[0].headers["x-api-key"]).toBe("env-anthropic-key");
  });

  it("reports the model as not configured without any key", async () => {
    await expect(
      createLibrarianModel(anthropicSettings({ apiKey: "" }), {}),
    ).rejects.toThrow(LibrarianConfigurationError);
  });
});

describe("createLibrarianModel with a fetch in the options", () => {
  it("sends each provider's requests through the given fetch", async () => {
    const cases: Array<[label: string, settings: LibrarianModelSettings]> = [
      ["openai", openaiSettings()],
      ["anthropic", anthropicSettings()],
    ];
    for (const [label, settings] of cases) {
      const urls: string[] = [];
      const recording: typeof fetch = (input, init) => {
        urls.push(input instanceof Request ? input.url : String(input));
        return fetch(input, init);
      };
      const model = await createLibrarianModel(settings, {}, { fetch: recording });

      await model.invoke("hi");

      expect.soft(urls, label).toHaveLength(1);
      expect.soft(urls[0], label).toMatch(/\/v1\/(chat\/completions|messages)$/);
    }
  });
});

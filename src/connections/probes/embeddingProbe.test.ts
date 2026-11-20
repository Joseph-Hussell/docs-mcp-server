/**
 * Tests for the embedding connection test against a local HTTP stub server.
 */
import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { logger } from "../../utils/logger";
import type { ProbeResult } from "../types";
import {
  type EmbeddingProbeContext,
  type EmbeddingProbeValues,
  embeddingProbe,
} from "./embeddingProbe";

/** What the stub received in one request. */
interface Received {
  authorization?: string;
  input: string[];
}

/** How the stub answers one request. */
type Responder = (received: Received, res: http.ServerResponse) => void;

let server: http.Server;
let baseUrl: string;
let responder: Responder;
const received: Received[] = [];

const MAX_CHUNK = 2000;

function json(res: http.ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { "Content-Type": "application/json" });
  res.end(JSON.stringify(body));
}

/** Embeds every input as a vector of `dimension` values. */
function embeds(dimension: number): Responder {
  return (request, res) =>
    json(res, 200, {
      object: "list",
      model: "stub",
      data: request.input.map((_, index) => ({
        object: "embedding",
        index,
        embedding: Array.from({ length: dimension }, (_, i) => (i + 1) / dimension),
      })),
      usage: { prompt_tokens: 1, total_tokens: 1 },
    });
}

/** Embeds short inputs; answers long ones with a status and a body. */
function rejectsLong(status: number, body: unknown): Responder {
  return (request, res) => {
    if (request.input.some((text) => text.length >= MAX_CHUNK)) {
      json(res, status, body);
    } else {
      embeds(8)(request, res);
    }
  };
}

beforeAll(async () => {
  server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      const body = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
      const input: string[] = Array.isArray(body.input) ? body.input : [body.input];
      const entry: Received = { authorization: req.headers.authorization, input };
      received.push(entry);
      responder(entry, res);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`;
});

afterEach(() => {
  received.length = 0;
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

afterAll(async () => {
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
});

function values(overrides: Partial<EmbeddingProbeValues> = {}): EmbeddingProbeValues {
  return {
    model: "openai:embeddinggemma-2",
    baseUrl,
    apiKey: "submitted-key",
    queryTemplate: "",
    documentTemplate: "",
    ...overrides,
  };
}

function context(overrides: Partial<EmbeddingProbeContext> = {}): EmbeddingProbeContext {
  return {
    maxChunkSize: MAX_CHUNK,
    stored: null,
    templatesInUse: { queryTemplate: "", documentTemplate: "" },
    requestTimeoutMs: 5_000,
    ...overrides,
  };
}

function codes(result: ProbeResult): string[] {
  return result.findings.map((finding) => finding.code);
}

function finding(result: ProbeResult, code: string) {
  return result.findings.find((candidate) => candidate.code === code);
}

/** Collects every logger and console line written while a test runs. */
function captureLogs(): string[] {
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
  return logged;
}

describe("embeddingProbe", () => {
  it("reports the dimension and the time", async () => {
    responder = embeds(8);

    const result = await embeddingProbe(values(), context());

    expect(result.ok).toBe(true);
    expect(result.elapsedMs).toBeGreaterThanOrEqual(0);
    expect(finding(result, "dimension")?.message).toMatch(
      /^The model returned a vector of 8 dimensions in \d+ ms\.$/,
    );
  });

  it("sends the submitted key and address, not the environment's", async () => {
    responder = embeds(8);
    vi.stubEnv("OPENAI_API_KEY", "environment-key");
    vi.stubEnv("OPENAI_API_BASE", "http://127.0.0.1:1/v1");

    await embeddingProbe(values(), context());

    expect(received.map((request) => request.authorization)).toEqual([
      "Bearer submitted-key",
      "Bearer submitted-key",
    ]);
  });

  it("embeds a text of the largest chunk size wrapped in the document template", async () => {
    responder = embeds(8);

    await embeddingProbe(
      values({ documentTemplate: "passage: {text}" }),
      context({
        templatesInUse: { queryTemplate: "", documentTemplate: "passage: {text}" },
      }),
    );

    expect(received[1].input).toHaveLength(1);
    expect(received[1].input[0]).toMatch(/^passage: /);
    expect(received[1].input[0]).toHaveLength("passage: ".length + MAX_CHUNK);
  });

  it("passes with a size warning for each wording of a rejected long text", async () => {
    const wordings = [
      "This model's maximum context length is 512 tokens",
      "input text too long",
      "token limit reached",
      "input is too large",
      "input (4684 tokens) is too large to process. increase the physical batch size",
      "input exceeds the batch size",
      "max allowed tokens is 512",
    ];
    for (const wording of wordings) {
      responder = rejectsLong(400, { error: { message: wording } });

      const result = await embeddingProbe(values(), context());

      expect.soft(result.ok, wording).toBe(true);
      expect.soft(finding(result, "chunk_too_large")?.level, wording).toBe("warning");
      expect
        .soft(finding(result, "chunk_too_large")?.message, wording)
        .toContain(`${MAX_CHUNK} characters`);
    }
  });

  it("warns that saving needs re-indexing when the model or the dimension differs", async () => {
    responder = embeds(8);
    const cases: Array<
      [label: string, stored: EmbeddingProbeContext["stored"], warns: boolean]
    > = [
      [
        "same model and dimension",
        { provider: "openai", model: "embeddinggemma-2", dimensions: 8 },
        false,
      ],
      ["no index yet", null, false],
      [
        "other model",
        { provider: "openai", model: "nomic-embed-text", dimensions: 8 },
        true,
      ],
      [
        "other dimension",
        { provider: "openai", model: "embeddinggemma-2", dimensions: 768 },
        true,
      ],
    ];
    for (const [label, stored, warns] of cases) {
      const result = await embeddingProbe(values(), context({ stored }));

      expect.soft(codes(result).includes("reindex_required"), label).toBe(warns);
    }
  });

  it("suggests the templates of each known family and none for an unknown model", async () => {
    responder = embeds(8);
    const cases: Array<[model: string, query?: string, document?: string]> = [
      [
        "openai:EmbeddingGemma-300m",
        "task: search result | query: {text}",
        "title: none | text: {text}",
      ],
      ["openai:nomic-embed-text-v1.5", "search_query: {text}", "search_document: {text}"],
      ["openai:multilingual-e5-large", "query: {text}", "passage: {text}"],
      ["openai:multilingual-e5-large-instruct"],
      ["openai:nomic-embed-code"],
      ["openai:text-embedding-3-small"],
    ];
    for (const [model, query, document] of cases) {
      const result = await embeddingProbe(values({ model }), context());

      const suggestion = finding(result, "template_suggestion");
      if (query === undefined || document === undefined) {
        expect.soft(suggestion, model).toBeUndefined();
      } else {
        expect.soft(suggestion?.message, model).toContain(`"${query}"`);
        expect.soft(suggestion?.message, model).toContain(`"${document}"`);
        expect
          .soft(suggestion?.values, model)
          .toEqual({ queryTemplate: query, documentTemplate: document });
      }
    }
  });

  it("warns with the family's templates when another family's are set", async () => {
    responder = embeds(8);

    const result = await embeddingProbe(
      values({
        queryTemplate: "search_query: {text}",
        documentTemplate: "search_document: {text}",
      }),
      context(),
    );

    expect(result.ok).toBe(true);
    expect(finding(result, "template_mismatch")).toMatchObject({
      level: "warning",
      values: {
        queryTemplate: "task: search result | query: {text}",
        documentTemplate: "title: none | text: {text}",
      },
    });
  });

  it("warns when the document template differs from the one in use", async () => {
    responder = embeds(8);

    const changed = await embeddingProbe(
      values({ documentTemplate: "passage: {text}" }),
      context(),
    );
    const unchanged = await embeddingProbe(values(), context());

    expect(finding(changed, "document_template_changed")?.level).toBe("warning");
    expect(codes(unchanged)).not.toContain("document_template_changed");
  });

  it("reports the status, and the provider's message only for an accepted error shape", async () => {
    const cases: Array<[label: string, body: unknown, expected: string]> = [
      [
        "provider shape",
        { error: { message: "model not loaded" } },
        "(HTTP 500: model not loaded)",
      ],
      [
        "vLLM flat shape",
        { object: "error", message: "model not loaded", code: 500 },
        "(HTTP 500: model not loaded)",
      ],
      ["other JSON", { message: "internal page text" }, "(HTTP 500)"],
      ["other body", "<html>internal page text</html>", "(HTTP 500)"],
    ];
    for (const [label, body, expected] of cases) {
      responder = (_request, res) => json(res, 500, body);

      const result = await embeddingProbe(values(), context());

      expect.soft(result.ok, label).toBe(false);
      expect.soft(finding(result, "request_failed")?.message, label).toContain(expected);
      expect.soft(JSON.stringify(result), label).not.toContain("internal page text");
    }
  });

  it("fails as unreachable when nothing listens at the address", async () => {
    const closed = http.createServer();
    await new Promise<void>((resolve) => closed.listen(0, "127.0.0.1", resolve));
    const port = (closed.address() as AddressInfo).port;
    await new Promise((resolve) => closed.close(resolve));

    const result = await embeddingProbe(
      values({ baseUrl: `http://127.0.0.1:${port}/v1` }),
      context(),
    );

    expect(result.ok).toBe(false);
    expect(codes(result)).toEqual(["unreachable"]);
  });

  it("keeps a marker key out of every result and log line", async () => {
    const marker = "marker-key-7b2e04";
    const logged = captureLogs();
    const echo = (request: Received) => `invalid key ${request.authorization ?? ""}`;
    const responders: Responder[] = [
      embeds(8),
      (request, res) => json(res, 401, { error: { message: echo(request) } }),
      (request, res) => json(res, 500, { object: "error", message: echo(request) }),
      rejectsLong(400, { error: { message: `input is too large for key ${marker}` } }),
    ];
    const results: unknown[] = [];
    for (const next of responders) {
      responder = next;
      results.push(await embeddingProbe(values({ apiKey: marker }), context()));
    }

    expect(received.some((request) => request.authorization?.includes(marker))).toBe(
      true,
    );
    expect(JSON.stringify(results)).not.toContain(marker);
    expect(logged.join("\n")).not.toContain(marker);
  });

  it("fails without a request when the key is empty", async () => {
    const result = await embeddingProbe(values({ apiKey: "" }), context());

    expect(result.ok).toBe(false);
    expect(codes(result)).toEqual(["key_missing"]);
    expect(received).toHaveLength(0);
  });
});

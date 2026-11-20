/**
 * Tests for the query embedder with fake embeddings and fake timers: the
 * deadline, the failure reasons, the pause, the listener and the record in
 * the retrieval scope.
 */

import type { Embeddings } from "@langchain/core/embeddings";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  type MockInstance,
  vi,
} from "vitest";
import { logger } from "../utils/logger";
import {
  QueryEmbedder,
  type QueryEmbeddingOutcome,
  type QueryEmbeddingSettings,
  setQueryEmbeddingListener,
} from "./QueryEmbedder";
import { withRetrievalScope } from "./retrievalScope";

const SETTINGS: QueryEmbeddingSettings = { timeoutMs: 10_000, retryAfterMs: 30_000 };
const VECTOR = [0.1, 0.2, 0.3];

/** Embeddings whose `embedQuery` runs `embed`. */
function fakeEmbeddings(embed: (text: string) => Promise<number[]>) {
  const embedQuery = vi.fn(embed);
  return { embeddings: { embedQuery } as unknown as Embeddings, embedQuery };
}

const working = () => fakeEmbeddings(async () => VECTOR);
const failing = (error: unknown = new Error("connect ECONNREFUSED 127.0.0.1:8080")) =>
  fakeEmbeddings(async () => {
    throw error;
  });

/** An HTTP error as OpenAI-compatible clients throw it. */
function httpError(status: number, nested = false): Error {
  const error = new Error("server said: secret details");
  Object.assign(error, nested ? { response: { status } } : { status });
  return error;
}

let outcomes: QueryEmbeddingOutcome[];
let warn: MockInstance<typeof logger.warn>;

beforeEach(() => {
  outcomes = [];
  setQueryEmbeddingListener((outcome) => outcomes.push(outcome));
  warn = vi.spyOn(logger, "warn").mockImplementation(() => undefined);
  warn.mockClear();
  vi.spyOn(logger, "debug").mockImplementation(() => undefined);
});

afterEach(() => {
  setQueryEmbeddingListener(null);
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("QueryEmbedder", () => {
  it("returns the vector and reports a working embedding", async () => {
    const { embeddings, embedQuery } = working();

    const result = await new QueryEmbedder(SETTINGS).embed(embeddings, "query: hooks");

    expect(result).toEqual({ ok: true, vector: VECTOR });
    expect(embedQuery).toHaveBeenCalledExactlyOnceWith("query: hooks");
    expect(outcomes).toEqual([{ ok: true }]);
  });

  it("clears the deadline timer when the embedding answers first", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });

    await new QueryEmbedder(SETTINGS).embed(working().embeddings, "hooks");

    expect(vi.getTimerCount()).toBe(0);
  });

  it("names the failure with the fork's own text and never rejects", async () => {
    const cases: Array<[label: string, error: unknown, reason: string]> = [
      [
        "refused",
        new Error("connect ECONNREFUSED"),
        "the embedding model could not be reached",
      ],
      ["status", httpError(503), "the embedding model's server answered with HTTP 503"],
      [
        "response.status",
        httpError(401, true),
        "the embedding model's server answered with HTTP 401",
      ],
      ["not an error", "boom", "the embedding model could not be reached"],
    ];

    for (const [label, error, reason] of cases) {
      const result = await new QueryEmbedder(SETTINGS).embed(
        failing(error).embeddings,
        "hooks",
      );

      expect.soft(result, label).toEqual({ ok: false, reason });
    }
  });

  it("falls back when the embedding misses the deadline", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    const { embeddings } = fakeEmbeddings(() => new Promise<number[]>(() => undefined));

    const pending = new QueryEmbedder({ ...SETTINGS, timeoutMs: 2500 }).embed(
      embeddings,
      "hooks",
    );
    await vi.advanceTimersByTimeAsync(2500);

    expect(await pending).toEqual({
      ok: false,
      reason: "the embedding model did not answer within 2500 ms",
    });
  });

  it("causes no unhandled rejection when an abandoned request fails late", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    const unhandled = vi.fn();
    process.on("unhandledRejection", unhandled);
    try {
      const { embeddings } = fakeEmbeddings(
        () =>
          new Promise<number[]>((_, reject) => {
            setTimeout(() => reject(new Error("late failure")), 20_000);
          }),
      );

      const pending = new QueryEmbedder(SETTINGS).embed(embeddings, "hooks");
      await vi.advanceTimersByTimeAsync(10_000);
      await pending;
      await vi.advanceTimersByTimeAsync(10_000);
      await new Promise((resolve) => setImmediate(resolve));

      expect(unhandled).not.toHaveBeenCalled();
    } finally {
      process.off("unhandledRejection", unhandled);
    }
  });

  it("sends no request during the pause and one after it", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-01-01T00:00:00Z"));
    const { embeddings, embedQuery } = failing();
    const embedder = new QueryEmbedder(SETTINGS);
    await embedder.embed(embeddings, "hooks");

    vi.setSystemTime(new Date("2026-01-01T00:00:20Z"));
    const paused = await embedder.embed(embeddings, "hooks");

    expect(embedQuery).toHaveBeenCalledOnce();
    expect(paused).toEqual({
      ok: false,
      reason: "the embedding model could not be reached",
    });

    embedQuery.mockResolvedValueOnce(VECTOR);
    vi.setSystemTime(new Date("2026-01-01T00:00:31Z"));
    const retried = await embedder.embed(embeddings, "hooks");

    expect(embedQuery).toHaveBeenCalledTimes(2);
    expect(retried).toEqual({ ok: true, vector: VECTOR });
  });

  it("does not pause with a retryAfterMs of 0", async () => {
    const { embeddings, embedQuery } = failing();
    const embedder = new QueryEmbedder({ ...SETTINGS, retryAfterMs: 0 });

    await embedder.embed(embeddings, "hooks");
    await embedder.embed(embeddings, "hooks");

    expect(embedQuery).toHaveBeenCalledTimes(2);
  });

  it("starts a new embeddings object without the previous one's pause", async () => {
    const embedder = new QueryEmbedder(SETTINGS);
    await embedder.embed(failing().embeddings, "hooks");
    const replacement = working();

    const result = await embedder.embed(replacement.embeddings, "hooks");

    expect(replacement.embedQuery).toHaveBeenCalledOnce();
    expect(result.ok).toBe(true);
  });

  it("tells the listener and warns once per real attempt, not during the pause", async () => {
    const embedder = new QueryEmbedder(SETTINGS);
    const { embeddings } = failing(httpError(503));

    await embedder.embed(embeddings, "hooks");
    await embedder.embed(embeddings, "hooks");

    expect(outcomes).toEqual([
      { ok: false, reason: "the embedding model's server answered with HTTP 503" },
    ]);
    expect(warn).toHaveBeenCalledExactlyOnceWith(
      "⚠️  Query embedding failed, returning keyword results: the embedding model's server answered with HTTP 503. Not tried again for 30 s",
    );
  });

  it("keeps the server's text out of the warning", async () => {
    await new QueryEmbedder(SETTINGS).embed(failing(httpError(500)).embeddings, "hooks");

    expect(warn.mock.calls[0][0]).not.toContain("secret details");
  });

  it("returns the vector when the listener throws", async () => {
    setQueryEmbeddingListener(() => {
      throw new Error("listener broke");
    });

    const result = await new QueryEmbedder(SETTINGS).embed(working().embeddings, "hooks");

    expect(result.ok).toBe(true);
  });

  it("records the reason in the retrieval scope after a failure and during the pause", async () => {
    const embedder = new QueryEmbedder(SETTINGS);
    const { embeddings } = failing();

    const first = await withRetrievalScope(() => embedder.embed(embeddings, "hooks"));
    const paused = await withRetrievalScope(() => embedder.embed(embeddings, "hooks"));

    expect(first.keywordFallback).toBe("the embedding model could not be reached");
    expect(paused.keywordFallback).toBe("the embedding model could not be reached");
  });

  it("records nothing in the retrieval scope after a working embedding", async () => {
    const embedder = new QueryEmbedder(SETTINGS);

    const result = await withRetrievalScope(() =>
      embedder.embed(working().embeddings, "hooks"),
    );

    expect(result.keywordFallback).toBeNull();
  });
});

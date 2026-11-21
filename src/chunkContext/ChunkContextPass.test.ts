/**
 * Tests for the pass over a library version with a fake store and a fake
 * answer model.
 */
import type { BaseChatModel } from "@langchain/core/language_models/chat_models";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ModelGate } from "../librarian/ModelGate";
import { logger } from "../utils/logger";
import {
  ChunkContextPass,
  type ContextLine,
  type ContextPage,
  type ContextStore,
  contextModelSettings,
} from "./ChunkContextPass";
import { CHUNK_CONTEXT_DEFAULT_CONFIG, type ChunkContextConfig } from "./config";

/** Answers every numbered chunk of a prompt with `line <n> of <url>`. */
function fullReply(prompt: string): string {
  const count = Number(/Chunks \((\d+)\):/.exec(prompt)?.[1] ?? 0);
  const url = /Page URL: (\S+)/.exec(prompt)?.[1] ?? "";
  return Array.from(
    { length: count },
    (_, i) => `${i + 1}: line ${i + 1} of ${url}`,
  ).join("\n");
}

/** A model whose replies come from `reply`; records each prompt. */
function fakeModel(reply: (prompt: string, signal: AbortSignal) => Promise<string>) {
  const prompts: string[] = [];
  const invoke = vi.fn(
    async (messages: Array<{ content: unknown }>, options: { signal: AbortSignal }) => {
      const prompt = String(messages[1].content);
      prompts.push(prompt);
      return { content: await reply(prompt, options.signal) };
    },
  );
  return { model: { invoke } as unknown as BaseChatModel, invoke, prompts };
}

/** A store holding `pages`, recording each write. */
function fakeStore(pages: ContextPage[]) {
  const writes: Array<{ url: string; lines: ContextLine[] }> = [];
  const store: ContextStore = {
    pagesWithoutContext: vi.fn(async () => pages),
    writeContexts: vi.fn<ContextStore["writeContexts"]>(
      async (_library, _version, page, lines) => {
        writes.push({ url: page.url, lines });
        return lines.filter((line) => line.context !== "").length;
      },
    ),
  };
  return { store, writes };
}

/** A page of `count` short chunks with ids from `firstId`. */
function page(url: string, count: number, firstId = 1): ContextPage {
  return {
    title: url,
    url,
    chunks: Array.from({ length: count }, (_, i) => ({
      id: firstId + i,
      content: `chunk ${firstId + i}`,
      path: [],
    })),
  };
}

function settings(overrides: Partial<ChunkContextConfig> = {}): ChunkContextConfig {
  return { ...CHUNK_CONTEXT_DEFAULT_CONFIG, ...overrides };
}

/** Lets pending promise callbacks run. */
async function flush(): Promise<void> {
  for (let i = 0; i < 20; i++) await Promise.resolve();
}

/** A promise with its resolve function. */
function deferred<T>() {
  let resolve: (value: T) => void = () => {};
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

beforeEach(() => {
  vi.clearAllMocks();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("ChunkContextPass", () => {
  it("sends one request per window and writes every line", async () => {
    const long: ContextPage = {
      title: "Long",
      url: "https://x.dev/long",
      chunks: [1, 2, 3].map((id) => ({ id, content: "x".repeat(20_000), path: [] })),
    };
    const { store, writes } = fakeStore([page("https://x.dev/a", 2, 10), long]);
    const { model, invoke } = fakeModel(async (prompt) => fullReply(prompt));
    const pass = new ChunkContextPass({
      store,
      model: async () => model,
      settings: settings(),
    });

    const result = await pass.run("lib", "1.0", new AbortController().signal);

    expect(invoke).toHaveBeenCalledTimes(4);
    expect(result).toEqual({ windows: 4, written: 5, tried: 0, failed: 0 });
    const ids = writes.flatMap((write) => write.lines.map((line) => line.id));
    expect(ids.sort((a, b) => a - b)).toEqual([1, 2, 3, 10, 11]);
    expect(writes.find((write) => write.url === "https://x.dev/a")?.lines).toEqual([
      { id: 10, content: "chunk 10", path: [], context: "line 1 of https://x.dev/a" },
      { id: 11, content: "chunk 11", path: [], context: "line 2 of https://x.dev/a" },
    ]);
  });

  it("keeps no more than maxConcurrency requests in flight", async () => {
    const pages = Array.from({ length: 6 }, (_, i) => page(`https://x.dev/${i}`, 1, i));
    const { store } = fakeStore(pages);
    let inFlight = 0;
    let most = 0;
    const { model } = fakeModel(async (prompt) => {
      inFlight++;
      most = Math.max(most, inFlight);
      await flush();
      inFlight--;
      return fullReply(prompt);
    });
    const pass = new ChunkContextPass({
      store,
      model: async () => model,
      settings: settings({ maxConcurrency: 2 }),
    });

    await pass.run("lib", "", new AbortController().signal);

    expect(most).toBe(2);
  });

  it("writes a window's lines as soon as its reply arrives", async () => {
    const { store, writes } = fakeStore([
      page("https://x.dev/a", 1),
      page("https://x.dev/b", 1, 2),
    ]);
    const replies = new Map([
      ["https://x.dev/a", deferred<string>()],
      ["https://x.dev/b", deferred<string>()],
    ]);
    const { model } = fakeModel(
      (prompt) =>
        replies.get(/Page URL: (\S+)/.exec(prompt)?.[1] ?? "")?.promise ??
        Promise.resolve(""),
    );
    const pass = new ChunkContextPass({
      store,
      model: async () => model,
      settings: settings(),
    });

    const running = pass.run("lib", "1.0", new AbortController().signal);
    await flush();
    replies.get("https://x.dev/a")?.resolve("1: about a");
    await flush();

    expect(writes.map((write) => write.url)).toEqual(["https://x.dev/a"]);
    replies.get("https://x.dev/b")?.resolve("1: about b");
    await running;
    expect(writes.map((write) => write.url)).toEqual([
      "https://x.dev/a",
      "https://x.dev/b",
    ]);
  });

  it("sends a window once more when the reply misses lines and uses the better reply", async () => {
    const { store, writes } = fakeStore([page("https://x.dev/a", 4)]);
    const replies = ["1: a\n2: b\n4: d", "1: A\n2: B\n3: C\n4: D"];
    const { invoke, model } = fakeModel(async () => replies.shift() ?? "");
    const pass = new ChunkContextPass({
      store,
      model: async () => model,
      settings: settings(),
    });

    const result = await pass.run("lib", "1.0", new AbortController().signal);

    expect(invoke).toHaveBeenCalledTimes(2);
    expect(writes[0].lines.map((line) => line.context)).toEqual(["A", "B", "C", "D"]);
    expect(result).toMatchObject({ written: 4, tried: 0 });
  });

  it("marks the chunks still without a line after two replies as tried", async () => {
    const { store, writes } = fakeStore([page("https://x.dev/a", 4)]);
    const replies = ["1: a\n2: b\n4: d", "Sorry, no lines."];
    const { model } = fakeModel(async () => replies.shift() ?? "");
    const pass = new ChunkContextPass({
      store,
      model: async () => model,
      settings: settings(),
    });

    const result = await pass.run("lib", "1.0", new AbortController().signal);

    expect(writes[0].lines.map((line) => line.context)).toEqual(["a", "b", "", "d"]);
    expect(result).toEqual({ windows: 1, written: 3, tried: 1, failed: 0 });
  });

  it("pauses after a failed request, writes nothing for its window and continues", async () => {
    const { store, writes } = fakeStore([
      page("https://x.dev/a", 2),
      page("https://x.dev/b", 1, 3),
    ]);
    const { model } = fakeModel(async (prompt) => {
      if (prompt.includes("https://x.dev/a")) throw new Error("server error");
      return fullReply(prompt);
    });
    const sleep = vi.fn(async () => {});
    const pass = new ChunkContextPass({
      store,
      model: async () => model,
      settings: settings({ maxConcurrency: 1, retryAfterMs: 60_000 }),
      sleep,
    });

    const result = await pass.run("lib", "1.0", new AbortController().signal);

    expect(sleep).toHaveBeenCalledExactlyOnceWith(60_000);
    expect(writes.map((write) => write.url)).toEqual(["https://x.dev/b"]);
    expect(result).toEqual({ windows: 2, written: 1, tried: 0, failed: 1 });
  });

  it("stops after three failed windows in a row and resets the count on a success", async () => {
    const pages = Array.from({ length: 8 }, (_, i) => page(`https://x.dev/${i}`, 1, i));
    const { store, writes } = fakeStore(pages);
    // Pages 0 and 2, 3, 4 fail: one success between keeps the first failure from counting.
    const failing = new Set([
      "https://x.dev/0",
      "https://x.dev/2",
      "https://x.dev/3",
      "https://x.dev/4",
    ]);
    const { model, invoke } = fakeModel(async (prompt) => {
      if (failing.has(/Page URL: (\S+)/.exec(prompt)?.[1] ?? ""))
        throw new Error("Connection error.");
      return fullReply(prompt);
    });
    const pass = new ChunkContextPass({
      store,
      model: async () => model,
      settings: settings({ maxConcurrency: 1 }),
      sleep: async () => {},
    });

    const result = await pass.run("lib", "", new AbortController().signal);

    expect(invoke).toHaveBeenCalledTimes(5);
    expect(writes.map((write) => write.url)).toEqual(["https://x.dev/1"]);
    expect(result).toEqual({ windows: 5, written: 1, tried: 0, failed: 4 });
  });

  it("gives up a request after timeoutMs, pauses and continues", async () => {
    vi.useFakeTimers();
    const { store, writes } = fakeStore([
      page("https://x.dev/a", 1),
      page("https://x.dev/b", 1, 2),
    ]);
    const { model } = fakeModel((prompt) =>
      prompt.includes("https://x.dev/a")
        ? new Promise<string>(() => {})
        : Promise.resolve(fullReply(prompt)),
    );
    const sleep = vi.fn(async () => {});
    const pass = new ChunkContextPass({
      store,
      model: async () => model,
      settings: settings({ maxConcurrency: 1, timeoutMs: 5000 }),
      sleep,
    });

    const running = pass.run("lib", "1.0", new AbortController().signal);
    await vi.advanceTimersByTimeAsync(5000);
    const result = await running;

    expect(sleep).toHaveBeenCalledOnce();
    expect(writes.map((write) => write.url)).toEqual(["https://x.dev/b"]);
    expect(result.failed).toBe(1);
  });

  it("ends without a request or a read when no answer model is configured", async () => {
    const { store } = fakeStore([page("https://x.dev/a", 1)]);

    const result = await new ChunkContextPass({
      store,
      model: async () => null,
      settings: settings(),
    }).run("lib", "1.0", new AbortController().signal);

    expect(result).toEqual({ windows: 0, written: 0, tried: 0, failed: 0 });
    expect(store.pagesWithoutContext).not.toHaveBeenCalled();
  });

  it("stops between windows when the signal is aborted", async () => {
    const pages = [1, 2, 3].map((i) => page(`https://x.dev/${i}`, 1, i));
    const { store } = fakeStore(pages);
    const controller = new AbortController();
    vi.mocked(store.writeContexts).mockImplementation(async () => {
      controller.abort();
      return 1;
    });
    const { invoke, model } = fakeModel(async (prompt) => fullReply(prompt));
    const pass = new ChunkContextPass({
      store,
      model: async () => model,
      settings: settings({ maxConcurrency: 1 }),
    });

    const result = await pass.run("lib", "1.0", controller.signal);

    expect(invoke).toHaveBeenCalledOnce();
    expect(result.windows).toBe(1);
  });

  it("logs a failure without the model's address", async () => {
    const { store } = fakeStore([page("https://x.dev/a", 1)]);
    const failure = Object.assign(
      new Error("Connection error: http://10.1.2.3:8080/v1/chat/completions refused"),
      { status: 503 },
    );
    const { model } = fakeModel(async () => {
      throw failure;
    });
    const pass = new ChunkContextPass({
      store,
      model: async () => model,
      settings: settings(),
      sleep: async () => {},
    });

    await pass.run("lib", "1.0", new AbortController().signal);

    const logged = (["debug", "info", "warn", "error"] as const)
      .flatMap((level) => vi.mocked(logger[level]).mock.calls)
      .map(([message]) => String(message));
    expect(logged.join("\n")).not.toContain("10.1.2.3");
    expect(
      logged.some((message) =>
        message.includes("Error 503: Connection error: <address> refused"),
      ),
    ).toBe(true);
  });
});

// The tests above build the pass without a gate: its requests do not wait in a line.
describe("ChunkContextPass with the answer model's line", () => {
  it("keeps one request in flight with a gate of capacity 1 and maxConcurrency 2", async () => {
    const pages = Array.from({ length: 4 }, (_, i) => page(`https://x.dev/${i}`, 1, i));
    const { store } = fakeStore(pages);
    let inFlight = 0;
    let most = 0;
    const { model } = fakeModel(async (prompt) => {
      inFlight++;
      most = Math.max(most, inFlight);
      await flush();
      inFlight--;
      return fullReply(prompt);
    });
    const pass = new ChunkContextPass({
      store,
      model: async () => model,
      settings: settings({ maxConcurrency: 2 }),
      gate: new ModelGate(),
      capacity: () => 1,
    });

    const result = await pass.run("lib", "", new AbortController().signal);

    expect(most).toBe(1);
    expect(result.written).toBe(4);
  });

  it("gives the place to a waiting answer before the pass's next request", async () => {
    const { store } = fakeStore([
      page("https://x.dev/a", 1),
      page("https://x.dev/b", 1, 2),
    ]);
    const replies = [deferred<string>(), deferred<string>()];
    const { model, invoke } = fakeModel(() => {
      const reply = replies[invoke.mock.calls.length - 1];
      return reply.promise;
    });
    const gate = new ModelGate();
    const pass = new ChunkContextPass({
      store,
      model: async () => model,
      settings: settings({ maxConcurrency: 2 }),
      gate,
      capacity: () => 1,
    });
    const running = pass.run("lib", "1.0", new AbortController().signal);
    await flush();
    const answer = gate.acquire({ priority: "answer", capacity: 1 });

    replies[0].resolve("1: about a");
    const ticket = await answer;
    await flush();

    expect(invoke).toHaveBeenCalledOnce();
    ticket.release();
    await flush();
    expect(invoke).toHaveBeenCalledTimes(2);
    replies[1].resolve("1: about b");
    expect(await running).toMatchObject({ written: 2, failed: 0 });
  });

  it("starts a request's deadline when it gets its place", async () => {
    vi.useFakeTimers();
    const { store } = fakeStore([page("https://x.dev/a", 1)]);
    const { model, invoke } = fakeModel(
      (prompt) =>
        new Promise((resolve) => {
          setTimeout(() => resolve(fullReply(prompt)), 1000);
        }),
    );
    const gate = new ModelGate();
    const held = await gate.acquire({ priority: "answer", capacity: 1 });
    const pass = new ChunkContextPass({
      store,
      model: async () => model,
      settings: settings({ timeoutMs: 5000 }),
      gate,
      capacity: () => 1,
      sleep: async () => {},
    });

    const running = pass.run("lib", "1.0", new AbortController().signal);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(invoke).not.toHaveBeenCalled();
    held.release();
    await vi.advanceTimersByTimeAsync(1000);

    expect(await running).toEqual({ windows: 1, written: 1, tried: 0, failed: 0 });
  });

  it("leaves the line when the pass is aborted", async () => {
    const { store } = fakeStore([page("https://x.dev/a", 1)]);
    const { model, invoke } = fakeModel(async (prompt) => fullReply(prompt));
    const gate = new ModelGate();
    const held = await gate.acquire({ priority: "answer", capacity: 1 });
    const controller = new AbortController();
    const pass = new ChunkContextPass({
      store,
      model: async () => model,
      settings: settings(),
      gate,
      capacity: () => 1,
    });

    const running = pass.run("lib", "1.0", controller.signal);
    await flush();
    controller.abort();
    const result = await running;
    held.release();

    expect(invoke).not.toHaveBeenCalled();
    expect(result.failed).toBe(0);
    expect(gate.hasFreePlace(1)).toBe(true);
  });

  it("frees its place after a failed request", async () => {
    const { store } = fakeStore([page("https://x.dev/a", 1)]);
    const { model } = fakeModel(async () => {
      throw new Error("server error");
    });
    const gate = new ModelGate();
    const pass = new ChunkContextPass({
      store,
      model: async () => model,
      settings: settings(),
      gate,
      capacity: () => 1,
      sleep: async () => {},
    });

    const result = await pass.run("lib", "1.0", new AbortController().signal);

    expect(result.failed).toBe(1);
    expect(gate.hasFreePlace(1)).toBe(true);
  });
});

describe("contextModelSettings", () => {
  const answer = {
    model: "openai:qwen3",
    baseUrl: "http://127.0.0.1:8080/v1",
    apiKey: "",
    temperature: 0.3,
    maxOutputTokens: 1500,
    requestOptions: '{"chat_template_kwargs":{"enable_thinking":false}}',
  };

  it("keeps the answer connection's settings with the pass's output limit", () => {
    expect(contextModelSettings(answer, 4000)).toEqual({
      ...answer,
      maxOutputTokens: 4000,
    });
  });

  it("passes the answer's request options through unchanged for any provider", () => {
    for (const model of ["anthropic:claude-opus-5-5", "openai:qwen3"]) {
      const settings = contextModelSettings(
        { ...answer, model, requestOptions: '{"top_k":5}' },
        4000,
      );

      expect(settings.requestOptions).toBe('{"top_k":5}');
      expect(settings.maxOutputTokens).toBe(4000);
    }
  });
});

/**
 * Tests for the answer-stage wrapper with a fake ranked search and a fake answerer.
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FakeChatModel, fakeDecision } from "../../test/librarian-fakes";
import type { DecisionRanker } from "../decision/DecisionRanker";
import {
  type DecisionStage,
  type RankedSearchOptions,
  type RankedSearchResult,
  RankedSearchTool,
} from "../decision/RankedSearchTool";
import type { DecisionClient } from "../decision/types";
import type { SearchTool } from "../tools/SearchTool";
import { type AnswerInput, LibrarianAnswerer } from "./LibrarianAnswerer";
import {
  type AnswerStage,
  type LibrarianSearchOptions,
  type LibrarianSearchResult,
  type LibrarianSearchSettings,
  LibrarianSearchTool,
} from "./LibrarianSearchTool";
import { ModelGate } from "./ModelGate";
import type { LibrarianTraceRecord } from "./trace";
import {
  type LibrarianAnswer,
  LibrarianFormatError,
  LibrarianUnavailableError,
  LibrarianUnsupportedError,
} from "./types";

const SETTINGS: LibrarianSearchSettings = {
  sourceLimit: 3,
  timeoutMs: 1000,
  retryAfterMs: 30_000,
  maxConcurrency: 2,
  maxWaitMs: 30_000,
};

const ANSWER: LibrarianAnswer = {
  status: "answered",
  kind: "howto",
  answer: "Do it [1].",
  code: [],
  caveats: [],
  sources: [{ n: 1, url: "https://docs.example.com/r1" }],
  readMore: [],
};

const OPTIONS = { library: "neon", query: "create a branch", limit: 2 };

/** `count` results r1..rN with content "c1".."cN". */
function results(count: number): RankedSearchResult["results"] {
  return Array.from({ length: count }, (_, i) => ({
    url: `https://docs.example.com/r${i + 1}`,
    content: `c${i + 1}`,
    score: 1 - i / 100,
  }));
}

/** A ranked search returning `result`, or `count` results cut to the requested limit. */
function fakeRanked(result: Partial<RankedSearchResult> & { count?: number } = {}) {
  const execute = vi.fn(async (options: RankedSearchOptions) => ({
    results: result.results ?? results(result.count ?? 10).slice(0, options.limit ?? 5),
    ...(result.report ? { report: result.report } : {}),
    ...(result.retrievalNote ? { retrievalNote: result.retrievalNote } : {}),
    ...(result.pickProbabilities ? { pickProbabilities: result.pickProbabilities } : {}),
  }));
  return { ranked: { execute } as unknown as RankedSearchTool, execute };
}

/** A stage whose answerer runs `answer`. */
function fakeStage(
  answer: (input: AnswerInput, signal?: AbortSignal) => Promise<LibrarianAnswer>,
  settings: LibrarianSearchSettings = SETTINGS,
) {
  const answerFn = vi.fn(answer);
  const stage: AnswerStage = {
    answerer: { answer: answerFn } as unknown as LibrarianAnswerer,
    settings,
  };
  return { stage, answer: answerFn };
}

describe("LibrarianSearchTool", () => {
  it("passes a search through unchanged without an answer stage", async () => {
    const { ranked, execute } = fakeRanked();

    const result = await new LibrarianSearchTool(ranked, () => null).execute({
      ...OPTIONS,
      ranking: "off",
      format: "auto",
    });

    expect(execute).toHaveBeenCalledWith({ ...OPTIONS, ranking: "off" });
    expect(result).toEqual({ results: results(2) });
  });

  it("passes a search through unchanged with format excerpts, without asking the model", async () => {
    const { ranked, execute } = fakeRanked();
    const { stage, answer } = fakeStage(async () => ANSWER);

    const result = await new LibrarianSearchTool(ranked, () => stage).execute({
      ...OPTIONS,
      format: "excerpts",
    });

    expect(execute).toHaveBeenCalledWith(OPTIONS);
    expect(result).toEqual({ results: results(2) });
    expect(answer).not.toHaveBeenCalled();
  });

  it("answers from the first sourceLimit results, numbered from 1, and keeps the report", async () => {
    const report = {
      mode: "ranked" as const,
      verdict: "yes" as const,
      answerProbability: 0.9,
    };
    const { ranked, execute } = fakeRanked({ report });
    const { stage, answer } = fakeStage(async () => ANSWER);

    const result = await new LibrarianSearchTool(ranked, () => stage).execute(OPTIONS);

    expect(execute).toHaveBeenCalledWith({ ...OPTIONS, limit: 3 });
    expect(answer.mock.calls[0][0]).toEqual({
      question: "create a branch",
      library: "neon",
      version: undefined,
      sources: [
        { n: 1, url: "https://docs.example.com/r1", text: "c1" },
        { n: 2, url: "https://docs.example.com/r2", text: "c2" },
        { n: 3, url: "https://docs.example.com/r3", text: "c3" },
      ],
    });
    expect(result).toEqual({ results: results(2), report, answer: ANSWER });
  });

  it("keeps agentText on the results it returns when the answer stage falls back", async () => {
    const marked = results(2).map((result, i) =>
      i === 1 ? { ...result, agentText: true } : result,
    );
    const { ranked } = fakeRanked({ results: marked });
    const { stage } = fakeStage(async () => {
      throw new LibrarianUnavailableError("down");
    });

    const result = await new LibrarianSearchTool(ranked, () => stage).execute(OPTIONS);

    expect(result.answer).toBeUndefined();
    expect(result.results.map((r) => r.agentText)).toEqual([undefined, true]);
  });

  it("does not ask the model after a no verdict", async () => {
    const report = {
      mode: "ranked" as const,
      verdict: "no" as const,
      answerProbability: 0.1,
    };
    const { ranked } = fakeRanked({ report });
    const { stage, answer } = fakeStage(async () => ANSWER);

    const result = await new LibrarianSearchTool(ranked, () => stage).execute(OPTIONS);

    expect(answer).not.toHaveBeenCalled();
    expect(result).toEqual({ results: results(2), report });
  });

  it("does not ask the model when the search finds nothing", async () => {
    const { ranked } = fakeRanked({ results: [] });
    const { stage, answer } = fakeStage(async () => ANSWER);

    const result = await new LibrarianSearchTool(ranked, () => stage).execute(OPTIONS);

    expect(answer).not.toHaveBeenCalled();
    expect(result).toEqual({ results: [] });
  });

  it("falls back to the results with a note for each kind of failure", async () => {
    const cases: Array<[label: string, error: Error, note: string]> = [
      [
        "unavailable",
        new LibrarianUnavailableError("the answer model call failed (HTTP 503)"),
        "A written answer was unavailable: the answer model call failed (HTTP 503).",
      ],
      [
        "format",
        new LibrarianFormatError("the reply has no KIND section"),
        "A written answer was unavailable: the answer model's reply did not have the required structure.",
      ],
      [
        "unsupported",
        new LibrarianUnsupportedError("none supported"),
        "A written answer was unavailable: none of the answer's statements were supported by the sources.",
      ],
    ];

    for (const [label, error, note] of cases) {
      const { ranked } = fakeRanked();
      const { stage } = fakeStage(async () => {
        throw error;
      });

      const result = await new LibrarianSearchTool(ranked, () => stage).execute(OPTIONS);

      expect.soft(result, label).toEqual({ results: results(2), answerNote: note });
    }
  });

  it("falls back to the results with a note when the model misses the deadline", async () => {
    const { ranked } = fakeRanked();
    const { stage } = fakeStage(
      (_input, signal) =>
        new Promise((_resolve, reject) => {
          signal?.addEventListener("abort", () =>
            reject(new LibrarianUnavailableError("aborted")),
          );
        }),
      { ...SETTINGS, timeoutMs: 20 },
    );

    const result = await new LibrarianSearchTool(ranked, () => stage).execute(OPTIONS);

    expect(result.answerNote).toBe(
      "A written answer was unavailable: the answer model did not finish within 20 ms.",
    );
  });

  it("pauses the stage after an unavailable model and says so", async () => {
    const { ranked } = fakeRanked();
    const { stage, answer } = fakeStage(async () => {
      throw new LibrarianUnavailableError("the answer model call failed");
    });
    const tool = new LibrarianSearchTool(ranked, () => stage);

    await tool.execute(OPTIONS);
    const second = await tool.execute(OPTIONS);

    expect(answer).toHaveBeenCalledTimes(1);
    expect(second.results).toEqual(results(2));
    expect(second.answerNote).toBe(
      "A written answer was unavailable: the answer stage is paused after a failure (the answer model call failed); it is tried again in 30 s.",
    );
  });

  it("does not pause the stage after a malformed reply", async () => {
    const { ranked } = fakeRanked();
    const { stage, answer } = fakeStage(async () => {
      throw new LibrarianFormatError("the reply has no KIND section");
    });
    const tool = new LibrarianSearchTool(ranked, () => stage);

    await tool.execute(OPTIONS);
    await tool.execute(OPTIONS);

    expect(answer).toHaveBeenCalledTimes(2);
  });

  it("rethrows what the search throws", async () => {
    const execute = vi.fn(async () => {
      throw new Error("library not found");
    });
    const ranked = { execute } as unknown as RankedSearchTool;
    const { stage } = fakeStage(async () => ANSWER);

    await expect(
      new LibrarianSearchTool(ranked, () => stage).execute(OPTIONS),
    ).rejects.toThrow("library not found");
  });
  it("uses a replaced stage on the next call, without the previous stage's pause", async () => {
    const down = fakeStage(async () => {
      throw new LibrarianUnavailableError("down");
    });
    const working = fakeStage(async () => ANSWER);
    let current = down.stage;
    const tool = new LibrarianSearchTool(fakeRanked().ranked, () => current);
    await tool.execute(OPTIONS);

    current = working.stage;
    const result = await tool.execute(OPTIONS);

    expect(working.answer).toHaveBeenCalledOnce();
    expect(result.answer).toEqual(ANSWER);
  });

  it("reports an answer as working and any failure as failing, with the stage used", async () => {
    const outcomes: unknown[] = [];
    const stages: unknown[] = [];
    const good = fakeStage(async () => ANSWER).stage;
    const unsupported = fakeStage(async () => {
      throw new LibrarianUnsupportedError("no statement supported");
    }).stage;
    const down = fakeStage(async () => {
      throw new LibrarianUnavailableError("the answer model could not be reached");
    }).stage;
    let current = good;
    const tool = new LibrarianSearchTool(
      fakeRanked().ranked,
      () => current,
      (outcome, stage) => {
        outcomes.push(outcome);
        stages.push(stage);
      },
    );

    for (const stage of [good, unsupported, down]) {
      current = stage;
      await tool.execute(OPTIONS);
    }

    expect(outcomes).toEqual([
      { ok: true },
      {
        ok: false,
        reason: "none of the answer's statements were supported by the sources",
      },
      { ok: false, reason: "the answer model could not be reached" },
    ]);
    expect(stages).toEqual([good, unsupported, down]);
    expect(stages[0]).toBe(good);
  });

  it("reports nothing when the stage does not run", async () => {
    const onOutcome = vi.fn();
    const failing = fakeStage(async () => {
      throw new LibrarianUnavailableError("down");
    }).stage;
    const cases: Array<[label: string, run: () => Promise<unknown>]> = [
      [
        "no stage",
        () =>
          new LibrarianSearchTool(fakeRanked().ranked, () => null, onOutcome).execute(
            OPTIONS,
          ),
      ],
      [
        "excerpts",
        () =>
          new LibrarianSearchTool(fakeRanked().ranked, () => failing, onOutcome).execute({
            ...OPTIONS,
            format: "excerpts",
          }),
      ],
      [
        "no results",
        () =>
          new LibrarianSearchTool(
            fakeRanked({ count: 0 }).ranked,
            () => failing,
            onOutcome,
          ).execute(OPTIONS),
      ],
      [
        "verdict no",
        () =>
          new LibrarianSearchTool(
            fakeRanked({
              report: { mode: "ranked", verdict: "no", answerProbability: 0.1 },
            }).ranked,
            () => failing,
            onOutcome,
          ).execute(OPTIONS),
      ],
    ];
    for (const [label, run] of cases) {
      await run();
      expect.soft(onOutcome, label).not.toHaveBeenCalled();
    }

    const tool = new LibrarianSearchTool(fakeRanked().ranked, () => failing, onOutcome);
    await tool.execute(OPTIONS);
    onOutcome.mockClear();
    await tool.execute(OPTIONS);

    expect(onOutcome, "while paused").not.toHaveBeenCalled();
  });

  it("keeps the retrieval note of the search on every path", async () => {
    const retrievalNote =
      "Keyword search only: the embedding model could not be reached.";
    const ranked = () => fakeRanked({ retrievalNote }).ranked;
    const down = fakeStage(async () => {
      throw new LibrarianUnavailableError("down");
    }).stage;
    const pausedTool = new LibrarianSearchTool(ranked(), () => down);
    await pausedTool.execute(OPTIONS);
    const cases: Array<[label: string, run: () => Promise<LibrarianSearchResult>]> = [
      [
        "pass-through",
        () => new LibrarianSearchTool(ranked(), () => null).execute(OPTIONS),
      ],
      ["paused", () => pausedTool.execute(OPTIONS)],
      [
        "answered",
        () =>
          new LibrarianSearchTool(
            ranked(),
            () => fakeStage(async () => ANSWER).stage,
          ).execute(OPTIONS),
      ],
      ["failed", () => new LibrarianSearchTool(ranked(), () => down).execute(OPTIONS)],
    ];

    for (const [label, run] of cases) {
      const result = await run();

      expect.soft(result.retrievalNote, label).toBe(retrievalNote);
    }
  });

  it("passes alsoSearch to the ranked search and returns alsoSearched on every path", async () => {
    const alsoSearch = ["supabase-js"];
    const ranked = () => {
      const fake = fakeRanked();
      fake.execute.mockImplementation(async (options: RankedSearchOptions) => ({
        results: results(10).slice(0, options.limit ?? 5),
        alsoSearched: options.alsoSearch ?? [],
      }));
      return fake;
    };
    const down = fakeStage(async () => {
      throw new LibrarianUnavailableError("down");
    }).stage;
    const pausedRanked = ranked();
    const pausedTool = new LibrarianSearchTool(pausedRanked.ranked, () => down);
    await pausedTool.execute(OPTIONS);
    type Case = [
      label: string,
      fake: ReturnType<typeof ranked>,
      tool: LibrarianSearchTool,
      format: "auto" | "excerpts",
    ];
    const withStage = (
      label: string,
      stage: AnswerStage | null,
      format: "auto" | "excerpts",
    ): Case => {
      const fake = ranked();
      return [label, fake, new LibrarianSearchTool(fake.ranked, () => stage), format];
    };
    const cases: Case[] = [
      withStage("no stage", null, "auto"),
      withStage("excerpts", fakeStage(async () => ANSWER).stage, "excerpts"),
      withStage("answered", fakeStage(async () => ANSWER).stage, "auto"),
      withStage("failed", down, "auto"),
      ["paused", pausedRanked, pausedTool, "auto"],
    ];

    for (const [label, fake, tool, format] of cases) {
      fake.execute.mockClear();

      const result = await tool.execute({ ...OPTIONS, alsoSearch, format });

      expect.soft(fake.execute.mock.calls[0][0].alsoSearch, label).toEqual(alsoSearch);
      expect.soft(result.alsoSearched, label).toEqual(alsoSearch);
    }
  });

  it("returns the answer when the outcome listener throws", async () => {
    const { stage } = fakeStage(async () => ANSWER);
    const tool = new LibrarianSearchTool(
      fakeRanked().ranked,
      () => stage,
      () => {
        throw new Error("listener broke");
      },
    );

    const result = await tool.execute(OPTIONS);

    expect(result.answer).toEqual(ANSWER);
  });
});

/** A pending answer the test settles. */
interface PendingAnswer {
  input: AnswerInput;
  resolve: (answer: LibrarianAnswer) => void;
  reject: (error: Error) => void;
}

/** A stage whose answers stay pending until the test settles them, in call order. */
function controlledStage(settings: LibrarianSearchSettings) {
  const pending: PendingAnswer[] = [];
  const fake = fakeStage(
    (input) =>
      new Promise<LibrarianAnswer>((resolve, reject) => {
        pending.push({ input, resolve, reject });
      }),
    settings,
  );
  return { ...fake, pending };
}

/** Lets pending promise callbacks run under fake timers. */
async function flush(): Promise<void> {
  await vi.advanceTimersByTimeAsync(0);
}

const ONE_AT_A_TIME: LibrarianSearchSettings = {
  ...SETTINGS,
  timeoutMs: 60_000,
  maxConcurrency: 1,
  maxWaitMs: 30_000,
};

describe("LibrarianSearchTool line", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("answers lookups one at a time, in arrival order, with capacity 1", async () => {
    const { stage, answer, pending } = controlledStage(ONE_AT_A_TIME);
    const tool = new LibrarianSearchTool(
      fakeRanked().ranked,
      () => stage,
      undefined,
      new ModelGate(),
    );
    const finished: string[] = [];
    const lookups = ["q1", "q2", "q3"].map((query) =>
      tool.execute({ ...OPTIONS, query }).then((result) => {
        finished.push(query);
        return result;
      }),
    );

    for (let i = 0; i < 3; i++) {
      await flush();
      expect(answer).toHaveBeenCalledTimes(i + 1);
      pending[i].resolve(ANSWER);
    }
    const settled = await Promise.all(lookups);

    expect(answer.mock.calls.map(([input]) => input.question)).toEqual([
      "q1",
      "q2",
      "q3",
    ]);
    expect(finished).toEqual(["q1", "q2", "q3"]);
    expect(settled.map((result) => result.answer)).toEqual([ANSWER, ANSWER, ANSWER]);
  });

  it("starts the deadline when writing starts, not while waiting", async () => {
    const { stage } = fakeStage(
      (input) =>
        new Promise((resolve) => {
          setTimeout(() => resolve(ANSWER), input.question === "first" ? 20_000 : 50_000);
        }),
      ONE_AT_A_TIME,
    );
    const tool = new LibrarianSearchTool(
      fakeRanked().ranked,
      () => stage,
      undefined,
      new ModelGate(),
    );

    const first = tool.execute({ ...OPTIONS, query: "first" });
    const second = tool.execute({ ...OPTIONS, query: "second" });
    await vi.advanceTimersByTimeAsync(70_000);

    expect((await first).answer).toEqual(ANSWER);
    expect((await second).answer).toEqual(ANSWER);
  });

  it("returns the results with a busy note after maxWaitMs, without pause, outcome or model call", async () => {
    const onOutcome = vi.fn();
    const { stage, answer, pending } = controlledStage({
      ...ONE_AT_A_TIME,
      maxWaitMs: 1000,
    });
    const tool = new LibrarianSearchTool(
      fakeRanked().ranked,
      () => stage,
      onOutcome,
      new ModelGate(),
    );
    const first = tool.execute({ ...OPTIONS, query: "first" });
    const second = tool.execute({ ...OPTIONS, query: "second" });

    await vi.advanceTimersByTimeAsync(1000);

    expect(await second).toEqual({
      results: results(2),
      answerNote:
        "A written answer was unavailable: the answer model is busy with 1 other lookup; ask again for a written answer.",
    });
    expect(answer).toHaveBeenCalledTimes(1);
    expect(onOutcome).not.toHaveBeenCalled();
    pending[0].resolve(ANSWER);
    await first;
    expect(onOutcome).toHaveBeenCalledExactlyOnceWith({ ok: true }, stage);
  });

  it("answers a lookup that arrives after a busy one when a place is free", async () => {
    const { stage, pending } = controlledStage({ ...ONE_AT_A_TIME, maxWaitMs: 0 });
    const tool = new LibrarianSearchTool(
      fakeRanked().ranked,
      () => stage,
      undefined,
      new ModelGate(),
    );
    const first = tool.execute({ ...OPTIONS, query: "first" });
    await flush();
    const busy = await tool.execute({ ...OPTIONS, query: "second" });
    pending[0].resolve(ANSWER);
    await first;

    const later = tool.execute({ ...OPTIONS, query: "third" });
    await flush();
    pending[1].resolve(ANSWER);

    expect(busy.answerNote).toMatch(/busy/);
    expect((await later).answer).toEqual(ANSWER);
  });

  it("returns busy at once when the estimated wait is longer than maxWaitMs", async () => {
    const gate = new ModelGate();
    gate.recordAnswerDuration(13_000);
    const { stage, answer } = controlledStage(ONE_AT_A_TIME);
    const tool = new LibrarianSearchTool(
      fakeRanked().ranked,
      () => stage,
      undefined,
      gate,
    );
    for (const query of ["one", "two", "three"]) {
      void tool.execute({ ...OPTIONS, query });
    }
    await flush();

    // One answer written and two waiting: ceil(3 / 1) × 13 s = 39 s > 30 s.
    const fourth = await tool.execute({ ...OPTIONS, query: "four" });

    expect(fourth.answerNote).toBe(
      "A written answer was unavailable: the answer model is busy with 3 other lookups; ask again for a written answer.",
    );
    expect(answer).toHaveBeenCalledTimes(1);
  });

  it("frees the place after a failed or a late answer", async () => {
    const cases: Array<[label: string, settle: (first: PendingAnswer) => Promise<void>]> =
      [
        [
          "failed",
          async (first) => {
            first.reject(new LibrarianFormatError("no KIND section"));
          },
        ],
        [
          "late",
          async () => {
            await vi.advanceTimersByTimeAsync(ONE_AT_A_TIME.timeoutMs);
          },
        ],
      ];

    for (const [label, settle] of cases) {
      const { stage, pending } = controlledStage({
        ...ONE_AT_A_TIME,
        // Longer than the deadline, so the second lookup outlasts a late first one.
        maxWaitMs: 120_000,
      });
      const tool = new LibrarianSearchTool(
        fakeRanked().ranked,
        () => stage,
        undefined,
        new ModelGate(),
      );
      const first = tool.execute({ ...OPTIONS, query: "first" });
      const second = tool.execute({ ...OPTIONS, query: "second" });
      await flush();

      await settle(pending[0]);
      await first;
      await flush();
      pending[1]?.resolve(ANSWER);

      expect.soft((await second).answer, label).toEqual(ANSWER);
    }
  });

  it("leaves the count out of the busy note when no answer is ahead", async () => {
    const gate = new ModelGate();
    await gate.acquire({ priority: "background", capacity: 1 });
    const { stage, answer } = controlledStage({ ...ONE_AT_A_TIME, maxWaitMs: 0 });

    const busy = await new LibrarianSearchTool(
      fakeRanked().ranked,
      () => stage,
      undefined,
      gate,
    ).execute(OPTIONS);

    expect(busy.answerNote).toBe(
      "A written answer was unavailable: the answer model is busy; ask again for a written answer.",
    );
    expect(answer).not.toHaveBeenCalled();
  });

  it("names the lookups ahead in the busy note, with the singular for one", async () => {
    const cases: Array<[capacity: number, note: string]> = [
      [1, "busy with 1 other lookup;"],
      [2, "busy with 2 other lookups;"],
    ];

    for (const [capacity, note] of cases) {
      const { stage } = controlledStage({
        ...ONE_AT_A_TIME,
        maxConcurrency: capacity,
        maxWaitMs: 0,
      });
      const tool = new LibrarianSearchTool(
        fakeRanked().ranked,
        () => stage,
        undefined,
        new ModelGate(),
      );
      for (let i = 0; i < capacity; i++)
        void tool.execute({ ...OPTIONS, query: `q${i}` });
      await flush();

      const busy = await tool.execute({ ...OPTIONS, query: "last" });

      expect.soft(busy.answerNote, String(capacity)).toContain(note);
    }
  });
});

describe("LibrarianSearchTool shared responses", () => {
  it("makes one search and one answer for two equal lookups and returns the same response", async () => {
    const { ranked, execute } = fakeRanked();
    const { stage, answer } = fakeStage(async () => ANSWER);
    const tool = new LibrarianSearchTool(ranked, () => stage, undefined, new ModelGate());

    const [first, second] = await Promise.all([
      tool.execute(OPTIONS),
      tool.execute({ ...OPTIONS }),
    ]);

    expect(execute).toHaveBeenCalledOnce();
    expect(answer).toHaveBeenCalledOnce();
    expect(second).toBe(first);
  });

  it("runs a lookup that differs in limit, ranking, library or version on its own", async () => {
    const variants: Array<[label: string, options: LibrarianSearchOptions]> = [
      ["limit", { ...OPTIONS, limit: 3 }],
      ["ranking", { ...OPTIONS, ranking: "off" }],
      ["library", { ...OPTIONS, library: "supabase" }],
      ["version", { ...OPTIONS, version: "1.0" }],
    ];

    for (const [label, variant] of variants) {
      const { ranked, execute } = fakeRanked();
      const { stage, answer } = fakeStage(async () => ANSWER);
      const tool = new LibrarianSearchTool(
        ranked,
        () => stage,
        undefined,
        new ModelGate(),
      );

      await Promise.all([tool.execute(OPTIONS), tool.execute(variant)]);

      expect.soft(execute, label).toHaveBeenCalledTimes(2);
      expect.soft(answer, label).toHaveBeenCalledTimes(2);
    }
  });

  it("runs an equal lookup on its own once the first has returned", async () => {
    const { ranked, execute } = fakeRanked();
    const { stage } = fakeStage(async () => ANSWER);
    const tool = new LibrarianSearchTool(ranked, () => stage, undefined, new ModelGate());

    await tool.execute(OPTIONS);
    await tool.execute(OPTIONS);

    expect(execute).toHaveBeenCalledTimes(2);
  });

  it("rejects both equal lookups when the first rejects, and then forgets it", async () => {
    const { ranked, execute } = fakeRanked();
    execute.mockRejectedValueOnce(new Error("library not found"));
    const { stage } = fakeStage(async () => ANSWER);
    const tool = new LibrarianSearchTool(ranked, () => stage, undefined, new ModelGate());

    const first = tool.execute(OPTIONS);
    const second = tool.execute(OPTIONS);

    await expect(first).rejects.toThrow("library not found");
    await expect(second).rejects.toThrow("library not found");
    expect((await tool.execute(OPTIONS)).answer).toEqual(ANSWER);
    expect(execute).toHaveBeenCalledTimes(2);
  });
});

describe("LibrarianSearchTool status", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("tells a waiting lookup, a writing lookup and an identical lookup what they wait for", async () => {
    const { stage, pending } = controlledStage(ONE_AT_A_TIME);
    const tool = new LibrarianSearchTool(
      fakeRanked().ranked,
      () => stage,
      undefined,
      new ModelGate(),
    );
    const first = tool.execute({ ...OPTIONS, query: "first" });
    await flush();
    const waiting: string[] = [];
    const identical: string[] = [];
    const second = tool.execute({
      ...OPTIONS,
      query: "second",
      onStatus: (text) => waiting.push(text),
    });
    const same = tool.execute({
      ...OPTIONS,
      query: "first",
      onStatus: (text) => identical.push(text),
    });
    await flush();

    pending[0].resolve(ANSWER);
    await flush();
    pending[1].resolve(ANSWER);
    await Promise.all([first, second, same]);

    expect(waiting).toEqual([
      "waiting for the answer model, 1 lookup ahead",
      "writing the answer",
    ]);
    expect(identical).toEqual(["waiting for an identical lookup in progress"]);
  });

  it("leaves the count out of the waiting status when no answer is ahead", async () => {
    const gate = new ModelGate();
    const context = await gate.acquire({ priority: "background", capacity: 1 });
    const { stage, pending } = controlledStage(ONE_AT_A_TIME);
    const statuses: string[] = [];
    const lookup = new LibrarianSearchTool(
      fakeRanked().ranked,
      () => stage,
      undefined,
      gate,
    ).execute({ ...OPTIONS, onStatus: (text) => statuses.push(text) });
    await flush();

    context.release();
    await flush();
    pending[0].resolve(ANSWER);
    await lookup;

    expect(statuses).toEqual(["waiting for the answer model", "writing the answer"]);
  });

  it("tells a lookup with a free place only that the answer is being written", async () => {
    const { stage } = fakeStage(async () => ANSWER);
    const statuses: string[] = [];

    await new LibrarianSearchTool(
      fakeRanked().ranked,
      () => stage,
      undefined,
      new ModelGate(),
    ).execute({ ...OPTIONS, onStatus: (text) => statuses.push(text) });

    expect(statuses).toEqual(["writing the answer"]);
  });

  it("shares the response of lookups that differ only in onStatus", async () => {
    const { stage, answer } = fakeStage(async () => ANSWER);
    const tool = new LibrarianSearchTool(
      fakeRanked().ranked,
      () => stage,
      undefined,
      new ModelGate(),
    );

    await Promise.all([
      tool.execute({ ...OPTIONS, onStatus: () => {} }),
      tool.execute({ ...OPTIONS, onStatus: () => {} }),
    ]);

    expect(answer).toHaveBeenCalledOnce();
  });

  it("returns the answer when onStatus throws", async () => {
    const { stage } = fakeStage(async () => ANSWER);

    const result = await new LibrarianSearchTool(
      fakeRanked().ranked,
      () => stage,
      undefined,
      new ModelGate(),
    ).execute({
      ...OPTIONS,
      onStatus: () => {
        throw new Error("client gone");
      },
    });

    expect(result.answer).toEqual(ANSWER);
  });
});

describe("LibrarianSearchTool without the line", () => {
  it("returns the ranked tool's own object without using the gate", async () => {
    const gate = new ModelGate();
    const acquire = vi.spyOn(gate, "acquire");
    const estimate = vi.spyOn(gate, "estimateWaitMs");
    const { stage } = fakeStage(async () => ANSWER);
    const cases: Array<
      [label: string, getStage: () => AnswerStage | null, options: LibrarianSearchOptions]
    > = [
      ["no stage", () => null, OPTIONS],
      ["excerpts", () => stage, { ...OPTIONS, format: "excerpts" }],
      ["invalid limit", () => stage, { ...OPTIONS, limit: 0 }],
    ];

    for (const [label, getStage, options] of cases) {
      const own: RankedSearchResult = { results: results(2) };
      const { ranked, execute } = fakeRanked();
      execute.mockResolvedValueOnce(own);

      const result = await new LibrarianSearchTool(
        ranked,
        getStage,
        undefined,
        gate,
      ).execute(options);

      expect.soft(result, label).toBe(own);
    }
    expect(acquire).not.toHaveBeenCalled();
    expect(estimate).not.toHaveBeenCalled();
  });
});

describe("LibrarianSearchTool and the best source", () => {
  it("makes the same answer attempt for rankings that differ only in the best probability", async () => {
    const run = async (bestProbability: number) => {
      const search = {
        execute: vi.fn(async (options: { limit?: number }) => ({
          results: results(options.limit ?? 5),
        })),
      } as unknown as SearchTool;
      const ranker = {
        rank: vi.fn(
          async (_query: string, candidates: RankedSearchResult["results"]) => ({
            ordered: [...candidates].reverse(),
            answerProbability: 0.9,
            bestProbability,
          }),
        ),
      } as unknown as DecisionRanker;
      const decision: DecisionStage = {
        client: { decide: vi.fn() } as unknown as DecisionClient,
        ranker,
        settings: {
          poolSize: 10,
          answerThreshold: 0.5,
          timeoutMs: 1000,
          retryAfterMs: 0,
        },
      };
      const { stage, answer } = fakeStage(async () => ANSWER);
      const result = await new LibrarianSearchTool(
        new RankedSearchTool(search, () => decision),
        () => stage,
        undefined,
        new ModelGate(),
      ).execute(OPTIONS);
      return { results: result.results, answer: result.answer, input: answer.mock.calls };
    };

    expect(await run(0.05)).toEqual(await run(0.99));
  });
});

describe("LibrarianSearchTool and every part of the question", () => {
  it("makes the same answer attempt for rankings that differ only in the every-part probability", async () => {
    const run = async (completeProbability: number) => {
      const search = {
        execute: vi.fn(async (options: { limit?: number }) => ({
          results: results(options.limit ?? 5),
        })),
      } as unknown as SearchTool;
      const ranker = {
        rank: vi.fn(
          async (_query: string, candidates: RankedSearchResult["results"]) => ({
            ordered: [...candidates].reverse(),
            answerProbability: 0.9,
            bestProbability: 0.84,
            completeProbability,
          }),
        ),
      } as unknown as DecisionRanker;
      const decision: DecisionStage = {
        client: { decide: vi.fn() } as unknown as DecisionClient,
        ranker,
        settings: {
          poolSize: 10,
          answerThreshold: 0.5,
          timeoutMs: 1000,
          retryAfterMs: 0,
        },
      };
      const { stage, answer } = fakeStage(async () => ANSWER);
      const result = await new LibrarianSearchTool(
        new RankedSearchTool(search, () => decision),
        () => stage,
        undefined,
        new ModelGate(),
      ).execute(OPTIONS);
      return {
        results: result.results,
        verdict: result.report?.verdict,
        answer: result.answer,
        input: answer.mock.calls,
      };
    };

    const partial = await run(0.05);

    expect(partial).toEqual(await run(0.99));
    expect(partial.answer).toEqual(ANSWER);
  });
});

const RANKED_YES = {
  mode: "ranked" as const,
  verdict: "yes" as const,
  answerProbability: 0.9,
};

describe("LibrarianSearchTool trace file", () => {
  let dir: string;
  let file: string;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "librarian-trace-"));
    file = path.join(dir, "trace.jsonl");
  });

  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  /** The records written to `file`, once it has `count` lines. */
  async function records(count = 1): Promise<LibrarianTraceRecord[]> {
    return vi.waitFor(() => {
      const lines = fs.readFileSync(file, "utf8").trim().split("\n");
      expect(lines).toHaveLength(count);
      return lines.map((line) => JSON.parse(line) as LibrarianTraceRecord);
    });
  }

  const REPLY = [
    "STATUS: answered",
    "KIND: howto",
    "",
    "ANSWER:",
    "Run c1 [1]. Then run c2 [2].",
    "",
    "CODE:",
    "none",
    "",
    "CAVEATS:",
    "none",
    "",
    "SOURCES:",
    "[1] https://docs.example.com/r1",
    "",
    "READ_MORE:",
    "none",
  ].join("\n");

  /**
   * One lookup through a real answerer on the fake models, with the trace file
   * `traceFile` and the ranked search `ranked`.
   */
  async function lookup(
    traceFile: string,
    replies: Array<string | Error>,
    ranked: Partial<RankedSearchResult> = {
      report: RANKED_YES,
      pickProbabilities: [0.6, 0.1, 0.5],
    },
  ) {
    const model = new FakeChatModel(replies);
    const decision = fakeDecision({ kind: "howto", support: [0.9, 0.8] });
    const stage: AnswerStage = {
      answerer: new LibrarianAnswerer(async () => model, decision.client, {
        sourceChars: 8000,
        totalChars: 40_000,
        supportThreshold: 0.5,
      }),
      settings: { ...SETTINGS, traceFile },
    };
    const result = await new LibrarianSearchTool(
      fakeRanked(ranked).ranked,
      () => stage,
      undefined,
      new ModelGate(),
    ).execute(OPTIONS);
    return { result, model, decision };
  }

  it("writes a line with every part for an answered lookup", async () => {
    await lookup(file, [REPLY]);

    const [record] = await records();
    expect(record).toMatchObject({
      query: "create a branch",
      library: "neon",
      version: null,
      outcome: "answered",
      verdict: "yes",
      answerProbability: 0.9,
      kind: { fromDecision: "howto", final: "howto" },
      sources: [
        {
          n: 1,
          url: "https://docs.example.com/r1",
          chars: 2,
          text: "c1",
          pickProbability: 0.6,
        },
        {
          n: 2,
          url: "https://docs.example.com/r2",
          chars: 2,
          text: "c2",
          pickProbability: 0.1,
        },
        {
          n: 3,
          url: "https://docs.example.com/r3",
          chars: 2,
          text: "c3",
          pickProbability: 0.5,
        },
      ],
      rawAnswer: REPLY,
      modelCalls: 1,
      statements: [
        { text: "Run c1 [1].", cited: [1], probability: 0.9, removed: false },
        { text: "Then run c2 [2].", cited: [2], probability: 0.8, removed: false },
      ],
      checkedAgainst: [1, 2],
      final: {
        status: "answered",
        answer: "Run c1 [1]. Then run c2 [2].",
        caveats: [],
        sources: [1, 2],
      },
      settings: {
        sourceLimit: 3,
        sourceChars: 8000,
        totalChars: 40_000,
        supportThreshold: 0.5,
      },
    });
    expect(record.ms.answerModel).toHaveLength(1);
    expect(record.ms.waiting).toBeGreaterThanOrEqual(0);
    expect(record.ms.classify).toBeGreaterThanOrEqual(0);
    expect(record.ms.check).toBeGreaterThanOrEqual(0);
    expect(record.ms.total).toBeGreaterThanOrEqual(record.ms.search);
    expect(Number.isNaN(Date.parse(record.ts))).toBe(false);
    expect(record).not.toHaveProperty("error");
  });

  it("writes a line with the failure reason for a failed lookup", async () => {
    await lookup(file, [new Error("connect ECONNREFUSED 10.0.0.5")]);

    const [record] = await records();
    expect(record).toMatchObject({
      outcome: "failed",
      error: "the answer model call failed",
      modelCalls: 1,
      kind: { fromDecision: "howto" },
    });
    expect(record.ms.answerModel).toHaveLength(1);
    expect(record).not.toHaveProperty("final");
    expect(record).not.toHaveProperty("rawAnswer");
  });

  it("writes a line without a model call for a no verdict", async () => {
    const { model } = await lookup(file, [REPLY], {
      report: { mode: "ranked", verdict: "no", answerProbability: 0.1 },
      pickProbabilities: [0.6, 0.1, 0.5],
    });

    const [record] = await records();
    expect(record).toMatchObject({
      outcome: "skipped-verdict-no",
      verdict: "no",
      answerProbability: 0.1,
      modelCalls: 0,
      ms: { waiting: null, classify: null, answerModel: [], check: null },
      kind: {},
    });
    expect(record.sources.map((source) => source.n)).toEqual([1, 2, 3]);
    expect(record).not.toHaveProperty("final");
    expect(model.requests).toEqual([]);
  });

  it("writes nothing when the setting is empty", async () => {
    await lookup("", [REPLY]);
    await new Promise((resolve) => setTimeout(resolve, 20));

    expect(fs.readdirSync(dir)).toEqual([]);
  });

  it("makes the same requests and returns the same response with the setting on and off", async () => {
    const strip = (run: Awaited<ReturnType<typeof lookup>>) => ({
      result: run.result,
      requests: run.model.requests,
      calls: run.decision.calls,
    });

    const on = strip(await lookup(file, [REPLY]));
    const off = strip(await lookup("", [REPLY]));

    expect(on).toEqual(off);
  });

  it("records the window at the matched text and the anchor setting", async () => {
    const long = `${"x".repeat(300)}c1 match${"y".repeat(300)}`;
    const ranked = {
      report: RANKED_YES,
      results: [
        {
          url: "https://docs.example.com/r1",
          content: long,
          score: 1,
          matchedText: "c1 match",
        },
        { url: "https://docs.example.com/r2", content: "c2", score: 0.9 },
      ],
    };
    const run = async (sourceAnchor: "start" | "match") => {
      fs.rmSync(file, { force: true });
      const model = new FakeChatModel([REPLY]);
      const decision = fakeDecision({ kind: "howto", support: [0.9, 0.8] });
      const stage: AnswerStage = {
        answerer: new LibrarianAnswerer(async () => model, decision.client, {
          sourceChars: 200,
          totalChars: 40_000,
          supportThreshold: 0.5,
          sourceAnchor,
        }),
        settings: { ...SETTINGS, traceFile: file },
      };
      await new LibrarianSearchTool(
        fakeRanked(ranked).ranked,
        () => stage,
        undefined,
        new ModelGate(),
      ).execute(OPTIONS);
      const [record] = await records();
      return record;
    };

    const anchored = await run("match");
    const start = await run("start");

    expect(anchored.settings.sourceAnchor).toBe("match");
    expect(anchored.sources.map((s) => [s.anchored, s.text])).toEqual([
      [true, long.slice(300, 500)],
      [false, "c2"],
    ]);
    expect(start.settings.sourceAnchor).toBe("start");
    expect(start.sources.map((s) => [s.anchored, s.text])).toEqual([
      [false, long.slice(0, 200)],
      [false, "c2"],
    ]);
  });

  it("passes the matched text of each result on with its source", async () => {
    const { stage, answer } = fakeStage(async () => ANSWER);
    const ranked = {
      results: [
        {
          url: "https://docs.example.com/r1",
          content: "c1",
          score: 1,
          matchedText: "c1",
        },
        { url: "https://docs.example.com/r2", content: "c2", score: 0.9 },
      ],
    };

    await new LibrarianSearchTool(
      fakeRanked(ranked).ranked,
      () => stage,
      undefined,
      new ModelGate(),
    ).execute(OPTIONS);

    expect(answer.mock.calls[0][0].sources).toEqual([
      { n: 1, url: "https://docs.example.com/r1", text: "c1", matchedText: "c1" },
      { n: 2, url: "https://docs.example.com/r2", text: "c2" },
    ]);
  });

  it("calls the answerer without a trace when the setting is empty", async () => {
    const { stage, answer } = fakeStage(async () => ANSWER, {
      ...SETTINGS,
      traceFile: "",
    });

    await new LibrarianSearchTool(
      fakeRanked().ranked,
      () => stage,
      undefined,
      new ModelGate(),
    ).execute(OPTIONS);

    expect(answer.mock.calls[0]).toHaveLength(2);
  });
});

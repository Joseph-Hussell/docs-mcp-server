/**
 * Tests for the answer-stage wrapper with a fake ranked search and a fake answerer.
 */

import { describe, expect, it, vi } from "vitest";
import type {
  RankedSearchOptions,
  RankedSearchResult,
  RankedSearchTool,
} from "../decision/RankedSearchTool";
import type { AnswerInput, LibrarianAnswerer } from "./LibrarianAnswerer";
import {
  type AnswerStage,
  type LibrarianSearchResult,
  type LibrarianSearchSettings,
  LibrarianSearchTool,
} from "./LibrarianSearchTool";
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

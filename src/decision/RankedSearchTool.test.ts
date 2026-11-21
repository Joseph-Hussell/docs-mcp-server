/**
 * Tests for the wrapper around SearchTool: pass-through, wide retrieval,
 * fail-open and the pause after a failure.
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { keywordFallbackNote, recordKeywordFallback } from "../queryEmbedding";
import { LibraryNotFoundInStoreError } from "../store/errors";
import type { StoreSearchResult } from "../store/types";
import type { SearchTool, SearchToolOptions } from "../tools/SearchTool";
import type { DecisionRanker, RankOutcome } from "./DecisionRanker";
import {
  ALL_PARTS_THRESHOLD,
  type DecisionStage,
  type RankedSearchResult,
  type RankedSearchSettings,
  RankedSearchTool,
} from "./RankedSearchTool";
import type { DecisionTraceRecord } from "./trace";
import {
  type DecisionClient,
  DecisionResponseError,
  DecisionUnavailableError,
} from "./types";

/** Results r1..rN in search order. */
function results(count: number): StoreSearchResult[] {
  return Array.from({ length: count }, (_, i) => ({
    url: `https://docs.example.com/r${i + 1}`,
    content: `r${i + 1}`,
    score: 1 - i / 100,
  }));
}

/** A search tool returning as many results as asked for, up to `available`. */
function fakeSearch(available = 100) {
  const execute = vi.fn(async (options: SearchToolOptions) => ({
    results: results(Math.min(options.limit ?? 5, available)),
  }));
  return { tool: { execute } as unknown as SearchTool, execute };
}

/**
 * A ranker that reverses the candidates and reports `probability`,
 * `bestProbability` and, when given, `completeProbability`.
 */
function fakeRanker(
  probability = 0.93,
  bestProbability = 0.84,
  completeProbability?: number,
) {
  const rank = vi.fn(
    async (_query: string, candidates: StoreSearchResult[]): Promise<RankOutcome> => ({
      ordered: [...candidates].reverse(),
      answerProbability: probability,
      bestProbability,
      ...(completeProbability === undefined ? {} : { completeProbability }),
    }),
  );
  return { ranker: { rank } as unknown as DecisionRanker, rank };
}

/** A ranker whose every call fails with `error`. */
function failingRanker(error: unknown) {
  const rank = vi.fn(async (): Promise<RankOutcome> => {
    throw error;
  });
  return { ranker: { rank } as unknown as DecisionRanker, rank };
}

const settings: RankedSearchSettings = {
  poolSize: 50,
  answerThreshold: 0.5,
  timeoutMs: 20_000,
  retryAfterMs: 30_000,
};

/** A stage around `ranker`; the wrapper never calls the client directly. */
function stageOf(
  ranker: DecisionRanker,
  overrides: Partial<RankedSearchSettings> = {},
): DecisionStage {
  return {
    client: { decide: vi.fn() } as unknown as DecisionClient,
    ranker,
    settings: { ...settings, ...overrides },
  };
}

const request = { library: "neon", query: "how do branches work", limit: 5 };
const urls = (list: StoreSearchResult[]) => list.map((r) => r.content);

afterEach(() => {
  vi.useRealTimers();
});

describe("RankedSearchTool", () => {
  it("passes through with the caller's limit and no report when no stage is configured", async () => {
    const search = fakeSearch();
    const getStage = vi.fn(() => null);
    const tool = new RankedSearchTool(search.tool, getStage);

    const result = await tool.execute({ ...request, limit: 3 });

    expect(search.execute).toHaveBeenCalledExactlyOnceWith({ ...request, limit: 3 });
    expect(result).toEqual({ results: results(3) });
    expect(getStage).toHaveBeenCalledOnce();
  });

  it("passes through with no report and no model call when ranking is off", async () => {
    const search = fakeSearch();
    const { ranker, rank } = fakeRanker();
    const stage = stageOf(ranker);
    const tool = new RankedSearchTool(search.tool, () => stage);

    const result = await tool.execute({ ...request, ranking: "off" });

    expect(search.execute).toHaveBeenCalledExactlyOnceWith(request);
    expect(result).toEqual({ results: results(5) });
    expect(rank).not.toHaveBeenCalled();
  });

  it("retrieves the pool, or the caller's limit when that is larger", async () => {
    const cases: Array<[limit: number | undefined, pool: number]> = [
      [5, 50],
      [undefined, 50],
      [70, 70],
    ];

    for (const [limit, pool] of cases) {
      const search = fakeSearch();
      const stage = stageOf(fakeRanker().ranker);
      const tool = new RankedSearchTool(search.tool, () => stage);

      await tool.execute({ ...request, limit });

      expect.soft(search.execute.mock.calls[0][0].limit, `limit ${limit}`).toBe(pool);
    }
  });

  it("returns the caller's limit in the ranker's order with the verdict", async () => {
    const cases: Array<[probability: number, verdict: "yes" | "no"]> = [
      [0.93, "yes"],
      [0.5, "yes"],
      [0.07, "no"],
    ];

    for (const [probability, verdict] of cases) {
      const stage = stageOf(fakeRanker(probability).ranker);
      const tool = new RankedSearchTool(fakeSearch(12).tool, () => stage);

      const result = await tool.execute(request);

      expect.soft(urls(result.results)).toEqual(["r12", "r11", "r10", "r9", "r8"]);
      expect.soft(result.report, `probability ${probability}`).toEqual({
        mode: "ranked",
        verdict,
        answerProbability: probability,
        bestSource: { url: "https://docs.example.com/r12", probability: 0.84 },
      });
    }
  });

  it("keeps agentText on the results it ranks and on those it returns in search order", async () => {
    const marked = (options: SearchToolOptions) => ({
      results: results(Math.min(options.limit ?? 5, 3)).map((result, i) =>
        i === 0 ? { ...result, agentText: true } : result,
      ),
    });
    const cases: Array<[label: string, stage: DecisionStage | null]> = [
      ["ranked", stageOf(fakeRanker().ranker)],
      ["fall-back", stageOf(failingRanker(new DecisionUnavailableError("down")).ranker)],
      ["no stage", null],
    ];

    for (const [label, stage] of cases) {
      const search = {
        execute: vi.fn(async (options: SearchToolOptions) => marked(options)),
      };
      const tool = new RankedSearchTool(search as unknown as SearchTool, () => stage);

      const result = await tool.execute(request);

      expect
        .soft(
          result.results.filter((r) => r.agentText === true).map((r) => r.content),
          label,
        )
        .toEqual(["r1"]);
    }
  });

  it("rethrows the search tool's errors without asking the model", async () => {
    const error = new LibraryNotFoundInStoreError("nope", []);
    const execute = vi.fn(async () => {
      throw error;
    });
    const { ranker, rank } = fakeRanker();
    const stage = stageOf(ranker);
    const tool = new RankedSearchTool({ execute } as unknown as SearchTool, () => stage);

    await expect(tool.execute(request)).rejects.toBe(error);
    expect(rank).not.toHaveBeenCalled();
  });

  it("passes an invalid limit to the search tool as given", async () => {
    const search = fakeSearch();
    const { ranker, rank } = fakeRanker();
    const stage = stageOf(ranker);
    const tool = new RankedSearchTool(search.tool, () => stage);

    await tool.execute({ ...request, limit: 0 });

    expect(search.execute).toHaveBeenCalledExactlyOnceWith({ ...request, limit: 0 });
    expect(rank).not.toHaveBeenCalled();
  });

  it("returns no report and asks no model when the search finds nothing", async () => {
    const { ranker, rank } = fakeRanker();
    const stage = stageOf(ranker);
    const tool = new RankedSearchTool(fakeSearch(0).tool, () => stage);

    const result = await tool.execute(request);

    expect(result).toEqual({ results: [] });
    expect(rank).not.toHaveBeenCalled();
  });

  it("falls back to search order with a note for each kind of failure", async () => {
    const neverAnswers = vi.fn(
      (_query: string, _candidates: StoreSearchResult[], signal?: AbortSignal) =>
        new Promise<RankOutcome>((_, reject) => {
          signal?.addEventListener("abort", () => reject(signal.reason));
        }),
    );
    const cases: Array<[label: string, ranker: DecisionRanker, note: RegExp]> = [
      [
        "unreachable",
        failingRanker(new DecisionUnavailableError("could not reach the decision model"))
          .ranker,
        /^Results are in search order: could not reach the decision model\.$/,
      ],
      [
        "unusable answer",
        failingRanker(new DecisionResponseError("no answer to the question")).ranker,
        /answer was unusable \(no answer to the question\)/,
      ],
      [
        "deadline",
        { rank: neverAnswers } as unknown as DecisionRanker,
        /did not finish within 20 ms/,
      ],
      ["unexpected", failingRanker(new TypeError("bug")).ranker, /failed unexpectedly/],
    ];

    for (const [label, ranker, note] of cases) {
      const stage = stageOf(ranker, { timeoutMs: 20 });
      const tool = new RankedSearchTool(fakeSearch().tool, () => stage);

      const result = await tool.execute(request);

      expect.soft(urls(result.results), label).toEqual(["r1", "r2", "r3", "r4", "r5"]);
      expect.soft(result.report?.mode, label).toBe("search-order");
      expect.soft(result.report?.note, label).toMatch(note);
    }
  });

  it("skips the stage while paused after a failure and tries again afterwards", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-01-01T00:00:00Z"));
    const search = fakeSearch();
    const { ranker, rank } = failingRanker(new DecisionUnavailableError("down"));
    const stage = stageOf(ranker);
    const tool = new RankedSearchTool(search.tool, () => stage);
    await tool.execute(request);

    vi.setSystemTime(new Date("2026-01-01T00:00:20Z"));
    const paused = await tool.execute(request);

    expect(rank).toHaveBeenCalledOnce();
    expect(search.execute).toHaveBeenLastCalledWith(request);
    expect(urls(paused.results)).toEqual(["r1", "r2", "r3", "r4", "r5"]);
    expect(paused.report?.mode).toBe("search-order");
    expect(paused.report?.note).toMatch(/paused after a failure \(down\).* 10 s/);

    rank.mockResolvedValueOnce({
      ordered: results(50).reverse(),
      answerProbability: 0.8,
      bestProbability: 0.6,
    });
    vi.setSystemTime(new Date("2026-01-01T00:00:31Z"));
    const retried = await tool.execute(request);

    expect(rank).toHaveBeenCalledTimes(2);
    expect(retried.report).toEqual({
      mode: "ranked",
      verdict: "yes",
      answerProbability: 0.8,
      bestSource: { url: "https://docs.example.com/r50", probability: 0.6 },
    });
  });

  it("uses a replaced stage's ranker and pool size on the next call, without the previous stage's pause", async () => {
    const search = fakeSearch();
    const stageA = stageOf(failingRanker(new DecisionUnavailableError("down")).ranker);
    const working = fakeRanker(0.9);
    const stageB = stageOf(working.ranker, { poolSize: 20 });
    let current = stageA;
    const tool = new RankedSearchTool(search.tool, () => current);
    await tool.execute(request);

    current = stageB;
    const result = await tool.execute(request);

    expect(working.rank).toHaveBeenCalledOnce();
    expect(search.execute).toHaveBeenLastCalledWith({ ...request, limit: 20 });
    expect(result.report?.mode).toBe("ranked");
  });
  it("reports a ranked result as working and a fall-back as failing, with the stage used", async () => {
    const outcomes: unknown[] = [];
    const stages: unknown[] = [];
    const good = stageOf(fakeRanker().ranker);
    const bad = stageOf(failingRanker(new DecisionUnavailableError("down")).ranker);
    let current = good;
    const tool = new RankedSearchTool(
      fakeSearch().tool,
      () => current,
      (outcome, stage) => {
        outcomes.push(outcome);
        stages.push(stage);
      },
    );

    await tool.execute(request);
    current = bad;
    await tool.execute(request);

    expect(outcomes).toEqual([{ ok: true }, { ok: false, reason: "down" }]);
    expect(stages[0]).toBe(good);
    expect(stages[1]).toBe(bad);
  });

  it("reports nothing when the stage does not run", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const onOutcome = vi.fn();
    const failing = stageOf(failingRanker(new DecisionUnavailableError("down")).ranker);
    const cases: Array<[label: string, run: () => Promise<unknown>]> = [
      [
        "no stage",
        () =>
          new RankedSearchTool(fakeSearch().tool, () => null, onOutcome).execute(request),
      ],
      [
        "ranking off",
        () =>
          new RankedSearchTool(fakeSearch().tool, () => failing, onOutcome).execute({
            ...request,
            ranking: "off",
          }),
      ],
      [
        "no results",
        () =>
          new RankedSearchTool(fakeSearch(0).tool, () => failing, onOutcome).execute(
            request,
          ),
      ],
    ];
    for (const [label, run] of cases) {
      await run();
      expect.soft(onOutcome, label).not.toHaveBeenCalled();
    }

    const tool = new RankedSearchTool(fakeSearch().tool, () => failing, onOutcome);
    await tool.execute(request);
    onOutcome.mockClear();
    await tool.execute(request);

    expect(onOutcome, "while paused").not.toHaveBeenCalled();
  });

  it("sets the retrieval note when the search fell back, on every path", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const reason = "the embedding model could not be reached";
    const note = keywordFallbackNote(reason);
    /** A search that records a keyword fallback, as the store does. */
    const fallingBack = () => {
      const search = fakeSearch();
      search.execute.mockImplementation(async (options: SearchToolOptions) => {
        recordKeywordFallback(reason);
        return { results: results(Math.min(options.limit ?? 5, 100)) };
      });
      return search.tool;
    };
    const failing = stageOf(failingRanker(new DecisionUnavailableError("down")).ranker);
    const pausedTool = new RankedSearchTool(fallingBack(), () => failing);
    await pausedTool.execute(request);
    const cases: Array<[label: string, run: () => Promise<RankedSearchResult>]> = [
      [
        "no stage",
        () => new RankedSearchTool(fallingBack(), () => null).execute(request),
      ],
      ["paused stage", () => pausedTool.execute(request)],
      [
        "ranked",
        () =>
          new RankedSearchTool(fallingBack(), () => stageOf(fakeRanker().ranker)).execute(
            request,
          ),
      ],
      [
        "failed stage",
        () => new RankedSearchTool(fallingBack(), () => failing).execute(request),
      ],
    ];

    for (const [label, run] of cases) {
      const result = await run();

      expect.soft(result.retrievalNote, label).toBe(note);
      expect.soft(result.results, label).toHaveLength(5);
    }
  });

  it("sets no retrieval note when the search did not fall back", async () => {
    const stage = stageOf(fakeRanker().ranker);

    const result = await new RankedSearchTool(fakeSearch().tool, () => stage).execute(
      request,
    );

    expect(result).not.toHaveProperty("retrievalNote");
  });

  describe("alsoSearch", () => {
    /** A search whose results name their library: `<library>-1`, `<library>-2`, … */
    function librarySearch(available: Record<string, number>, failing: string[] = []) {
      const execute = vi.fn(async (options: SearchToolOptions) => {
        if (failing.includes(options.library)) {
          throw new LibraryNotFoundInStoreError(options.library, []);
        }
        const count = Math.min(options.limit ?? 5, available[options.library] ?? 0);
        return {
          results: Array.from({ length: count }, (_, i) => ({
            url: `https://docs.example.com/${options.library}/${i + 1}`,
            content: `${options.library}-${i + 1}`,
            score: 1 - i / 100,
          })),
        };
      });
      return { tool: { execute } as unknown as SearchTool, execute };
    }

    it("ranks the sibling results with the primary ones and can return them first", async () => {
      const search = librarySearch({ supabase: 2, "supabase-js": 2 });
      const { ranker, rank } = fakeRanker();
      const tool = new RankedSearchTool(search.tool, () => stageOf(ranker));

      const result = await tool.execute({
        library: "supabase",
        query: "sign in",
        limit: 3,
        alsoSearch: ["supabase-js"],
      });

      expect(urls(rank.mock.calls[0][1])).toEqual([
        "supabase-1",
        "supabase-2",
        "supabase-js-1",
        "supabase-js-2",
      ]);
      expect(urls(result.results)).toEqual([
        "supabase-js-2",
        "supabase-js-1",
        "supabase-2",
      ]);
      expect(result.alsoSearched).toEqual(["supabase-js"]);
    });

    it("never passes alsoSearch or the version to SearchTool", async () => {
      const search = librarySearch({ supabase: 2, "supabase-js": 2 });
      const tool = new RankedSearchTool(search.tool, () => stageOf(fakeRanker().ranker));

      await tool.execute({
        library: "supabase",
        version: "2.x",
        query: "sign in",
        exactMatch: false,
        alsoSearch: ["supabase-js"],
      });

      expect(search.execute.mock.calls.map(([options]) => options)).toEqual([
        {
          library: "supabase",
          version: "2.x",
          query: "sign in",
          exactMatch: false,
          limit: 50,
        },
        { library: "supabase-js", query: "sign in", limit: 50 },
      ]);
    });

    it("searches only the named library with no stage, ranking off, or while paused", async () => {
      vi.useFakeTimers({ toFake: ["Date"] });
      const options = {
        library: "supabase",
        query: "sign in",
        alsoSearch: ["supabase-js"],
      };
      const paused = stageOf(failingRanker(new DecisionUnavailableError("down")).ranker);
      const cases: Array<
        [label: string, stage: DecisionStage | null, ranking: "auto" | "off"]
      > = [
        ["no stage", null, "auto"],
        ["ranking off", stageOf(fakeRanker().ranker), "off"],
        ["paused", paused, "auto"],
      ];

      for (const [label, stage, ranking] of cases) {
        const search = librarySearch({ supabase: 2, "supabase-js": 2 });
        const tool = new RankedSearchTool(search.tool, () => stage);
        if (label === "paused") {
          // The first search fails and pauses the stage.
          await tool.execute({ library: "supabase", query: "sign in" });
          search.execute.mockClear();
        }

        const result = await tool.execute({ ...options, ranking });

        const searched = search.execute.mock.calls.map(([o]) => o.library);
        expect.soft(searched, label).toEqual(["supabase"]);
        expect.soft(result.alsoSearched, label).toBeUndefined();
      }
    });

    it("skips a sibling search that throws and does not list it", async () => {
      const search = librarySearch({ supabase: 2, "supabase-js": 2, "supabase-py": 2 }, [
        "supabase-py",
      ]);
      const tool = new RankedSearchTool(search.tool, () => stageOf(fakeRanker().ranker));

      const result = await tool.execute({
        library: "supabase",
        query: "sign in",
        alsoSearch: ["supabase-py", "supabase-js"],
      });

      expect(result.report?.mode).toBe("ranked");
      expect(result.alsoSearched).toEqual(["supabase-js"]);
      expect(urls(result.results)).not.toContain("supabase-py-1");
    });

    it("ranks the sibling results when the named library has none", async () => {
      const search = librarySearch({ supabase: 0, "supabase-js": 2 });
      const { ranker, rank } = fakeRanker();
      const tool = new RankedSearchTool(search.tool, () => stageOf(ranker));

      const result = await tool.execute({
        library: "supabase",
        query: "sign in",
        alsoSearch: ["supabase-js"],
      });

      expect(rank).toHaveBeenCalledOnce();
      expect(urls(result.results)).toEqual(["supabase-js-2", "supabase-js-1"]);
      expect(result.alsoSearched).toEqual(["supabase-js"]);
    });
  });

  it("returns the results when the outcome listener throws", async () => {
    const stage = stageOf(fakeRanker().ranker);
    const tool = new RankedSearchTool(
      fakeSearch().tool,
      () => stage,
      () => {
        throw new Error("listener broke");
      },
    );

    const result = await tool.execute(request);

    expect(result.report?.mode).toBe("ranked");
  });
});

describe("RankedSearchTool best source", () => {
  it("names the first ranked result and the probability of the pick", async () => {
    const stage = stageOf(fakeRanker(0.93, 0.84).ranker);
    const tool = new RankedSearchTool(fakeSearch(12).tool, () => stage);

    const result = await tool.execute(request);

    expect(result.report?.bestSource).toEqual({
      url: result.results[0].url,
      probability: 0.84,
    });
    expect(result.results[0].url).toBe("https://docs.example.com/r12");
  });

  it("names no best source in search order, after a fallback or without results", async () => {
    const cases: Array<[label: string, stage: DecisionStage | null, available: number]> =
      [
        ["no stage", null, 12],
        [
          "fall-back",
          stageOf(failingRanker(new DecisionUnavailableError("down")).ranker),
          12,
        ],
        ["no results", stageOf(fakeRanker().ranker), 0],
      ];

    for (const [label, stage, available] of cases) {
      const tool = new RankedSearchTool(fakeSearch(available).tool, () => stage);

      const result = await tool.execute(request);

      expect.soft(result.report?.bestSource, label).toBeUndefined();
    }
  });

  it("returns the same results and verdict for rankings that differ only in the best probability", async () => {
    const run = async (bestProbability: number) => {
      const stage = stageOf(fakeRanker(0.7, bestProbability).ranker);
      const result = await new RankedSearchTool(fakeSearch(12).tool, () => stage).execute(
        request,
      );
      return { results: result.results, verdict: result.report?.verdict };
    };

    expect(await run(0.05)).toEqual(await run(0.99));
  });
});

describe("RankedSearchTool every part of the question", () => {
  it("says yes at the threshold and over it, no under it, with the probability", async () => {
    const cases: Array<[probability: number, verdict: "yes" | "no"]> = [
      [0.61, "yes"],
      [ALL_PARTS_THRESHOLD, "yes"],
      [0.23, "no"],
    ];

    for (const [probability, verdict] of cases) {
      const stage = stageOf(fakeRanker(0.93, 0.84, probability).ranker);
      const tool = new RankedSearchTool(fakeSearch(12).tool, () => stage);

      const result = await tool.execute(request);

      expect
        .soft(result.report?.allParts, `probability ${probability}`)
        .toEqual({ verdict, probability });
    }
  });

  it("is absent in search order, after a fallback and without a probability from the ranker", async () => {
    const cases: Array<[label: string, stage: DecisionStage | null]> = [
      ["no stage", null],
      ["fall-back", stageOf(failingRanker(new DecisionUnavailableError("down")).ranker)],
      ["no probability", stageOf(fakeRanker(0.93, 0.84).ranker)],
    ];

    for (const [label, stage] of cases) {
      const tool = new RankedSearchTool(fakeSearch(12).tool, () => stage);

      const result = await tool.execute(request);

      expect.soft(result.report?.allParts, label).toBeUndefined();
    }
  });

  it("returns the same results and verdict for rankings that differ only in that probability", async () => {
    const run = async (completeProbability: number) => {
      const stage = stageOf(fakeRanker(0.7, 0.84, completeProbability).ranker);
      const result = await new RankedSearchTool(fakeSearch(12).tool, () => stage).execute(
        request,
      );
      return {
        results: result.results,
        verdict: result.report?.verdict,
        answerProbability: result.report?.answerProbability,
        bestSource: result.report?.bestSource,
      };
    };

    expect(await run(0.05)).toEqual(await run(0.99));
  });
});

describe("RankedSearchTool trace file", () => {
  let dir: string;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "ranked-trace-"));
  });

  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  /** The records written to `file`, once it has `count` lines. */
  async function records(file: string, count = 1): Promise<DecisionTraceRecord[]> {
    return vi.waitFor(() => {
      const lines = fs.readFileSync(file, "utf8").trim().split("\n");
      expect(lines).toHaveLength(count);
      return lines.map((line) => JSON.parse(line) as DecisionTraceRecord);
    });
  }

  /** The tuning settings the tracing ranker reports. */
  const traceSettings = {
    excerptAnchor: "match",
    includeHeadings: true,
    keepRule: "fused",
    firstCutAttention: "",
    pickAttention: "causal",
    verdictAttention: "",
  } as const;

  /**
   * A ranker that reverses three candidates after a first cut that keeps the
   * last two, reporting a trace of both steps.
   */
  function tracingRanker() {
    const rank = vi.fn(
      async (_query: string, candidates: StoreSearchResult[]): Promise<RankOutcome> => ({
        ordered: [...candidates].reverse(),
        answerProbability: 0.81,
        bestProbability: 0.7,
        trace: {
          settings: traceSettings,
          ms: { firstCut: 12, pick: 34 },
          firstCut: { requests: 3, inputTokens: 300, shortened: 0 },
          pick: {
            inputTokens: 900,
            processedTokens: 900,
            shortened: false,
            attentionMode: "bidirectional",
            noneProbability: 0.1,
            latencyMs: 40,
          },
          candidates: [
            {
              firstCutScore: 0.2,
              firstCutRank: 3,
              keepRank: 3,
              kept: false,
              anchored: false,
              contentChars: 2,
            },
            {
              firstCutScore: 1.5,
              firstCutRank: 2,
              keepRank: 1,
              kept: true,
              pickProbability: 0.2,
              anchored: true,
              contentChars: 2,
            },
            {
              firstCutScore: 2.5,
              firstCutRank: 1,
              keepRank: 2,
              kept: true,
              pickProbability: 0.7,
              anchored: true,
              contentChars: 2,
            },
          ],
        },
      }),
    );
    return { ranker: { rank } as unknown as DecisionRanker, rank };
  }

  it("returns the pick probability of each result beside the results", async () => {
    const stage = stageOf(tracingRanker().ranker);
    const tool = new RankedSearchTool(fakeSearch(3).tool, () => stage);

    const result = await tool.execute({ ...request, limit: 3 });

    expect(urls(result.results)).toEqual(["r3", "r2", "r1"]);
    expect(result.pickProbabilities).toEqual([0.7, 0.2, undefined]);
  });

  it("returns no pick probabilities in search order or without a ranker trace", async () => {
    const cases: Array<[label: string, stage: DecisionStage]> = [
      ["fall-back", stageOf(failingRanker(new DecisionUnavailableError("down")).ranker)],
      ["no trace", stageOf(fakeRanker().ranker)],
    ];

    for (const [label, stage] of cases) {
      const result = await new RankedSearchTool(fakeSearch(3).tool, () => stage).execute(
        request,
      );

      expect.soft(result, label).not.toHaveProperty("pickProbabilities");
    }
  });

  it("appends a record of the lookup when the setting is on", async () => {
    const file = path.join(dir, "trace.jsonl");
    const stage = stageOf(tracingRanker().ranker, { traceFile: file });
    const tool = new RankedSearchTool(fakeSearch(3).tool, () => stage);

    await tool.execute({ ...request, version: "1.2", limit: 2 });

    const [record] = await records(file);
    expect(record).toMatchObject({
      query: request.query,
      library: "neon",
      version: "1.2",
      poolSize: 3,
      firstCut: { requests: 3, inputTokens: 300, shortened: 0 },
      pick: {
        inputTokens: 900,
        attentionMode: "bidirectional",
        noneProbability: 0.1,
        latencyMs: 40,
      },
      settings: traceSettings,
      answerProbability: 0.81,
      bestProbability: 0.7,
      verdict: "yes",
      mode: "ranked",
    });
    expect(record.ms).toMatchObject({ firstCut: 12, pick: 34 });
    expect(record.ms.total).toBeGreaterThanOrEqual(record.ms.search);
    expect(Number.isNaN(Date.parse(record.ts))).toBe(false);
    expect(record.candidates).toEqual([
      {
        url: "https://docs.example.com/r1",
        searchRank: 1,
        firstCutScore: 0.2,
        firstCutRank: 3,
        keepRank: 3,
        kept: false,
        anchored: false,
        contentChars: 2,
        finalRank: null,
      },
      {
        url: "https://docs.example.com/r2",
        searchRank: 2,
        firstCutScore: 1.5,
        firstCutRank: 2,
        keepRank: 1,
        kept: true,
        pickProbability: 0.2,
        anchored: true,
        contentChars: 2,
        finalRank: 2,
      },
      {
        url: "https://docs.example.com/r3",
        searchRank: 3,
        firstCutScore: 2.5,
        firstCutRank: 1,
        keepRank: 2,
        kept: true,
        pickProbability: 0.7,
        anchored: true,
        contentChars: 2,
        finalRank: 1,
      },
    ]);
    expect(record).not.toHaveProperty("error");
  });

  it("appends a record with the error when the ranker fails", async () => {
    const file = path.join(dir, "trace.jsonl");
    const stage = stageOf(failingRanker(new DecisionUnavailableError("down")).ranker, {
      traceFile: file,
    });
    const tool = new RankedSearchTool(fakeSearch(3).tool, () => stage);

    await tool.execute({ ...request, limit: 2 });

    const [record] = await records(file);
    expect(record).toMatchObject({
      version: null,
      poolSize: 3,
      ms: { firstCut: null, pick: null },
      answerProbability: null,
      bestProbability: null,
      verdict: null,
      mode: "search-order",
      error: "down",
    });
    expect(record.candidates.map((c) => [c.searchRank, c.finalRank])).toEqual([
      [1, 1],
      [2, 2],
      [3, null],
    ]);
    expect(record.candidates.map((c) => c.contentChars)).toEqual([2, 2, 2]);
    expect(record).not.toHaveProperty("settings");
  });

  it("writes nothing when the setting is empty", async () => {
    const file = path.join(dir, "trace.jsonl");
    const stage = stageOf(tracingRanker().ranker, { traceFile: "" });
    const tool = new RankedSearchTool(fakeSearch(3).tool, () => stage);

    await tool.execute(request);
    await new Promise((resolve) => setTimeout(resolve, 20));

    expect(fs.readdirSync(dir)).toEqual([]);
    expect(fs.existsSync(file)).toBe(false);
  });
});

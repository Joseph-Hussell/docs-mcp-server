/**
 * Wraps {@link SearchTool} with the decision stage: retrieve a wider pool, have
 * the decision model order it, return the caller's `limit` in that order with a
 * verdict on whether the results contain the answer. The stage fails open: any
 * failure returns search order with a note and pauses the stage for a while.
 */

import { keywordFallbackNote, withRetrievalScope } from "../queryEmbedding";
import type {
  SearchTool,
  SearchToolOptions,
  SearchToolResult,
} from "../tools/SearchTool";
import { logger } from "../utils/logger";
import type { DecisionRanker, RankOutcome } from "./DecisionRanker";
import {
  appendDecisionTrace,
  type DecisionTraceCandidate,
  type DecisionTraceRecord,
} from "./trace";
import {
  type DecisionClient,
  DecisionResponseError,
  DecisionUnavailableError,
} from "./types";

/** `SearchTool`'s limit when the caller gives none. */
const DEFAULT_LIMIT = 5;

/**
 * Probability at or above which the report says the sources answer every part
 * of the question. A constant, not a setting: the result is reported only.
 */
export const ALL_PARTS_THRESHOLD = 0.5;

/** What the decision stage did for one search. */
export interface RankingReport {
  /** `ranked` when the model ordered the results, `search-order` when the stage fell back. */
  mode: "ranked" | "search-order";
  /** Whether the results contain the answer; present when mode is `ranked`. */
  verdict?: "yes" | "no";
  /** Probability that the results contain the answer; present when mode is `ranked`. */
  answerProbability?: number;
  /** Why the results are in search order; present when mode is `search-order`. */
  note?: string;
  /**
   * The first ranked result's URL and the probability the decision model gave
   * it of answering best; present when mode is `ranked` and there is a result.
   * Reported only; nothing decides on it.
   */
  bestSource?: { url: string; probability: number };
  /**
   * Whether the results answer every part of the question: `yes` when the
   * probability is at least {@link ALL_PARTS_THRESHOLD}. Present when mode is
   * `ranked` and the decision model answered the question. Reported only;
   * nothing decides on it.
   */
  allParts?: { verdict: "yes" | "no"; probability: number };
}

/** Options of a ranked search. */
export interface RankedSearchOptions extends SearchToolOptions {
  /** `auto` (default) ranks when a decision model is configured; `off` never does. */
  ranking?: "auto" | "off";
  /**
   * Other libraries to search for the pool when the decision model ranks, at
   * their newest versions. Ignored on every other path, so results in search
   * order never mix libraries. Never passed on to `SearchTool`.
   */
  alsoSearch?: string[];
}

/** Results of a ranked search. */
export interface RankedSearchResult extends SearchToolResult {
  /**
   * Absent when no decision model is configured, when `ranking` is `off`, and
   * when the search returned no results.
   */
  report?: RankingReport;
  /** Set when the search fell back to keyword results: the note text. */
  retrievalNote?: string;
  /**
   * The other libraries whose results were in the ranked pool: those of
   * `alsoSearch` searched without an error. Absent when there are none.
   */
  alsoSearched?: string[];
  /**
   * Parallel to `results`: the pick's choice probability for each result,
   * undefined for a result the pick did not read. Present when the report's
   * mode is `ranked` and the ranker traced its candidates. Never printed; the
   * answer stage chooses its sources by it.
   */
  pickProbabilities?: Array<number | undefined>;
}

/** Settings of the wrapper; see the `decision` configuration section. */
export interface RankedSearchSettings {
  /** Results retrieved for ranking, or the caller's limit when that is larger. */
  poolSize: number;
  /** Probability at or above which the verdict is yes. */
  answerThreshold: number;
  /** Deadline for the whole stage (ms). */
  timeoutMs: number;
  /** Pause after a failure (ms). */
  retryAfterMs: number;
  /**
   * File to append one trace line to per lookup that reaches the ranker;
   * empty or absent writes none.
   */
  traceFile?: string;
}

/**
 * Everything the decision stage needs for one search, built from one connection.
 * A replaced stage takes effect on the next search, settings included.
 */
export interface DecisionStage {
  /** The decision model's client; also used by later stages (answer checks). */
  client: DecisionClient;
  /** The ranker, built on `client`. */
  ranker: DecisionRanker;
  /** The wrapper's pool size, verdict threshold, deadline and pause. */
  settings: RankedSearchSettings;
}

/** Whether one attempt of a stage worked, and why not when it did not. */
export type StageOutcome = { ok: true } | { ok: false; reason: string };

/** Told the outcome of each attempt of a stage, with the stage that produced it. */
export type StageOutcomeListener<S> = (outcome: StageOutcome, stage: S) => void;

/** A pause of the stage after a failure. */
interface Pause {
  until: number;
  reason: string;
}

/** The stage did not finish within its deadline. */
class DeadlineExceededError extends Error {
  constructor(timeoutMs: number) {
    super(`the decision model did not finish within ${timeoutMs} ms`);
    this.name = "DeadlineExceededError";
  }
}

/**
 * Search with an optional decision stage. It never throws because of the stage;
 * whatever `SearchTool.execute` throws reaches the caller unchanged.
 */
export class RankedSearchTool {
  private readonly search: SearchTool;
  private readonly getStage: () => DecisionStage | null;
  private readonly onOutcome: StageOutcomeListener<DecisionStage> | undefined;
  /** Pause after a failure, per stage object, so a replaced stage starts without one. */
  private readonly pauses = new WeakMap<DecisionStage, Pause>();

  /**
   * @param search The search tool to wrap.
   * @param getStage Returns the current decision stage, or `null` when no
   *   decision model is configured. Called once per search; the stage it returns
   *   is used for the whole search.
   * @param onOutcome Told, with the stage used, `{ ok: true }` after a ranked result and
   *   `{ ok: false, reason }` when the stage fails and falls back to search
   *   order. Not called when the stage does not run: no stage, `ranking: "off"`,
   *   no results, or while paused. An error it throws is logged and ignored.
   */
  constructor(
    search: SearchTool,
    getStage: () => DecisionStage | null,
    onOutcome?: StageOutcomeListener<DecisionStage>,
  ) {
    this.search = search;
    this.getStage = getStage;
    this.onOutcome = onOutcome;
  }

  /**
   * Searches and, when a decision model is configured and `ranking` is not `off`,
   * re-orders the results with it, together with the results of the libraries
   * in `alsoSearch`.
   * @param options The search options, `ranking` and `alsoSearch`.
   * @returns At most `limit` results, the stage's report when it ran, the
   *   retrieval note when the search fell back to keyword results, and the
   *   other libraries searched for the pool.
   * @throws Whatever `SearchTool.execute` throws.
   */
  async execute(options: RankedSearchOptions): Promise<RankedSearchResult> {
    const { value, keywordFallback } = await withRetrievalScope(() =>
      this.searchAndRank(options),
    );
    return keywordFallback === null
      ? value
      : { ...value, retrievalNote: keywordFallbackNote(keywordFallback) };
  }

  /** The search and the decision stage, run inside the retrieval scope of `execute`. */
  private async searchAndRank(options: RankedSearchOptions): Promise<RankedSearchResult> {
    const { ranking = "auto", alsoSearch = [], ...searchOptions } = options;
    const stage = this.getStage();
    // An invalid limit goes to SearchTool as given, so the caller gets its error.
    if (stage === null || ranking === "off" || !isValidLimit(searchOptions.limit)) {
      return this.search.execute(searchOptions);
    }
    const { settings } = stage;

    const pause = this.pauses.get(stage);
    if (pause !== undefined && Date.now() < pause.until) {
      const result = await this.search.execute(searchOptions);
      if (result.results.length === 0) {
        return result;
      }
      const seconds = Math.ceil((pause.until - Date.now()) / 1000);
      return {
        ...result,
        report: searchOrder(
          `the decision stage is paused after a failure (${pause.reason}); it is tried again in ${seconds} s`,
        ),
      };
    }

    const limit = searchOptions.limit ?? DEFAULT_LIMIT;
    const poolLimit = Math.max(limit, settings.poolSize);
    const searchStarted = performance.now();
    const [primary, siblings] = await Promise.all([
      this.search.execute({ ...searchOptions, limit: poolLimit }),
      Promise.all(
        alsoSearch.map((library) =>
          this.searchSibling(library, searchOptions.query, poolLimit),
        ),
      ),
    ]);
    const searched = siblings.filter(
      (sibling): sibling is NonNullable<typeof sibling> => sibling !== null,
    );
    const pool = {
      ...primary,
      results: [...primary.results, ...searched.flatMap((sibling) => sibling.results)],
    };
    if (pool.results.length === 0) {
      return primary;
    }
    const alsoSearched =
      searched.length > 0 ? { alsoSearched: searched.map((s) => s.library) } : {};
    const searchMs = Math.round(performance.now() - searchStarted);
    const traceFile = settings.traceFile ?? "";
    const trace = (
      returned: SearchToolResult["results"],
      report: RankingReport,
      outcome: RankOutcome | null,
      error?: unknown,
    ): void => {
      if (traceFile === "") {
        return;
      }
      void appendDecisionTrace(
        traceFile,
        traceRecord({
          options: searchOptions,
          pool: pool.results,
          returned,
          report,
          outcome,
          error,
          searchMs,
          totalMs: Math.round(performance.now() - searchStarted),
        }),
      );
    };

    const started = Date.now();
    try {
      const outcome = await this.rankWithDeadline(
        stage,
        searchOptions.query,
        pool.results,
      );
      this.pauses.delete(stage);
      const verdict =
        outcome.answerProbability >= settings.answerThreshold ? "yes" : "no";
      logger.debug(
        `Decision stage ranked ${pool.results.length} results in ${Date.now() - started} ms (answer probability ${outcome.answerProbability.toFixed(2)})`,
      );
      this.report({ ok: true }, stage);
      const ranked = outcome.ordered.slice(0, limit);
      const best = ranked[0];
      const complete = outcome.completeProbability;
      const report: RankingReport = {
        mode: "ranked",
        verdict,
        answerProbability: outcome.answerProbability,
        ...(best === undefined
          ? {}
          : { bestSource: { url: best.url, probability: outcome.bestProbability } }),
        ...(complete === undefined
          ? {}
          : {
              allParts: {
                verdict: complete >= ALL_PARTS_THRESHOLD ? "yes" : "no",
                probability: complete,
              },
            }),
      };
      trace(ranked, report, outcome);
      const pickProbabilities = pickProbabilitiesOf(ranked, pool.results, outcome);
      return {
        ...pool,
        results: ranked,
        report,
        ...alsoSearched,
        ...(pickProbabilities === undefined ? {} : { pickProbabilities }),
      };
    } catch (error) {
      const reason = describeFailure(error);
      this.pauses.set(stage, {
        until: Date.now() + settings.retryAfterMs,
        reason,
      });
      logger.warn(`⚠️  Decision stage failed, returning search order: ${reason}`);
      logger.debug(`Decision stage error: ${String(error)}`);
      this.report({ ok: false, reason }, stage);
      const returned = pool.results.slice(0, limit);
      const report = searchOrder(reason);
      trace(returned, report, null, error);
      return {
        ...pool,
        results: returned,
        report,
        ...alsoSearched,
      };
    }
  }

  /**
   * Searches another library of the family at its newest version. A failure is
   * logged and gives `null`, so it never fails the search.
   */
  private async searchSibling(
    library: string,
    query: string,
    limit: number,
  ): Promise<{ library: string; results: SearchToolResult["results"] } | null> {
    try {
      const { results } = await this.search.execute({ library, query, limit });
      return { library, results };
    } catch (error) {
      logger.debug(`Search of the sibling library ${library} failed: ${String(error)}`);
      return null;
    }
  }

  /** Passes an outcome to the listener; a throwing listener never breaks the search. */
  private report(outcome: StageOutcome, stage: DecisionStage): void {
    try {
      this.onOutcome?.(outcome, stage);
    } catch (error) {
      logger.debug(`Decision stage outcome listener failed: ${String(error)}`);
    }
  }

  /** Runs the stage's ranker under one deadline, the stage's, that covers both steps. */
  private async rankWithDeadline(
    stage: DecisionStage,
    query: string,
    candidates: SearchToolResult["results"],
  ): Promise<RankOutcome> {
    const { timeoutMs } = stage.settings;
    const controller = new AbortController();
    let timer: NodeJS.Timeout | undefined;
    const deadline = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        const error = new DeadlineExceededError(timeoutMs);
        reject(error);
        controller.abort(error);
      }, timeoutMs);
    });
    try {
      return await Promise.race([
        stage.ranker.rank(query, candidates, controller.signal),
        deadline,
      ]);
    } finally {
      clearTimeout(timer);
      // Cancels requests still in flight after a failure; harmless after success.
      controller.abort();
    }
  }
}

/** What {@link traceRecord} builds one trace line from. */
interface TraceInput {
  options: SearchToolOptions;
  /** The candidates given to the ranker, in search order. */
  pool: SearchToolResult["results"];
  /** The results returned to the caller. */
  returned: SearchToolResult["results"];
  report: RankingReport;
  /** The ranker's outcome; null when it failed. */
  outcome: RankOutcome | null;
  /** The ranker's error, when it failed. */
  error?: unknown;
  searchMs: number;
  totalMs: number;
}

/** Builds the trace line of one lookup that reached the ranker. */
function traceRecord(input: TraceInput): DecisionTraceRecord {
  const { options, pool, returned, report, outcome, error } = input;
  const trace = outcome?.trace;
  const finalRanks = new Map<SearchToolResult["results"][number], number>();
  returned.forEach((result, index) => {
    if (!finalRanks.has(result)) {
      finalRanks.set(result, index + 1);
    }
  });
  const candidates: DecisionTraceCandidate[] = pool.map((result, index) => {
    const ranked = trace?.candidates[index];
    return {
      url: result.url,
      searchRank: index + 1,
      ...(ranked?.firstCutScore === undefined
        ? {}
        : { firstCutScore: ranked.firstCutScore }),
      ...(ranked === undefined
        ? {}
        : {
            firstCutRank: ranked.firstCutRank,
            keepRank: ranked.keepRank,
            kept: ranked.kept,
          }),
      ...(ranked?.pickProbability === undefined
        ? {}
        : { pickProbability: ranked.pickProbability }),
      ...(ranked === undefined ? {} : { anchored: ranked.anchored }),
      contentChars: result.content.length,
      finalRank: finalRanks.get(result) ?? null,
    };
  });
  return {
    ts: new Date().toISOString(),
    query: options.query,
    library: options.library,
    version: options.version ?? null,
    poolSize: pool.length,
    ...(trace === undefined ? {} : { settings: trace.settings }),
    ms: {
      search: input.searchMs,
      firstCut: trace?.ms.firstCut ?? null,
      pick: trace?.ms.pick ?? null,
      total: input.totalMs,
    },
    ...(trace === undefined ? {} : { firstCut: trace.firstCut }),
    ...(trace?.pick === undefined ? {} : { pick: trace.pick }),
    candidates,
    answerProbability: outcome?.answerProbability ?? null,
    bestProbability: outcome?.bestProbability ?? null,
    verdict: report.verdict ?? null,
    mode: report.mode,
    ...(outcome === null
      ? { error: error instanceof Error ? error.message : String(error) }
      : {}),
  };
}

/**
 * The pick's probability for each returned result, from the ranker's trace,
 * whose candidates are in pool order; undefined when the ranker traced nothing.
 */
function pickProbabilitiesOf(
  returned: SearchToolResult["results"],
  pool: SearchToolResult["results"],
  outcome: RankOutcome,
): Array<number | undefined> | undefined {
  const candidates = outcome.trace?.candidates;
  if (candidates === undefined) {
    return undefined;
  }
  const probabilities = new Map<
    SearchToolResult["results"][number],
    number | undefined
  >();
  pool.forEach((result, index) => {
    if (!probabilities.has(result)) {
      probabilities.set(result, candidates[index]?.pickProbability);
    }
  });
  return returned.map((result) => probabilities.get(result));
}

/** A report for results returned in search order. */
function searchOrder(reason: string): RankingReport {
  return { mode: "search-order", note: `Results are in search order: ${reason}.` };
}

/** The reason for a failure of the stage, without the query. */
function describeFailure(error: unknown): string {
  if (
    error instanceof DeadlineExceededError ||
    error instanceof DecisionUnavailableError
  ) {
    return error.message;
  }
  if (error instanceof DecisionResponseError) {
    return `the decision model's answer was unusable (${error.message})`;
  }
  return "the decision stage failed unexpectedly";
}

/** Whether `SearchTool` accepts the limit. */
function isValidLimit(limit: unknown): boolean {
  return limit === undefined || (typeof limit === "number" && limit >= 1 && limit <= 100);
}

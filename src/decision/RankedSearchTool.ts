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
      return {
        ...pool,
        results: ranked,
        report: {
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
        },
        ...alsoSearched,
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
      return {
        ...pool,
        results: pool.results.slice(0, limit),
        report: searchOrder(reason),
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

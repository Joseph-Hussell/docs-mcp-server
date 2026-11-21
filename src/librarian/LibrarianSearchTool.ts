/**
 * Wraps {@link RankedSearchTool} with the answer stage: retrieve the results (in
 * the decision model's order when there is one), have the answer model write an
 * answer from the top ones, and return it with the ranking report. The stage
 * fails open: any failure returns the results with a note, and after an
 * unreachable or too slow model the stage pauses for a while. Answers wait in
 * the answer model's line ({@link ModelGate}); a lookup that would wait too long
 * returns its results with a busy note, and a lookup equal to one in progress
 * shares its response.
 */
import type {
  RankedSearchOptions,
  RankedSearchResult,
  RankedSearchTool,
  StageOutcome,
  StageOutcomeListener,
} from "../decision/RankedSearchTool";
import { logger } from "../utils/logger";
import type { AnswerInput, LibrarianAnswerer } from "./LibrarianAnswerer";
import {
  answerModelGate,
  GateBusyError,
  type GateTicket,
  type ModelGate,
} from "./ModelGate";
import {
  type LibrarianAnswer,
  LibrarianFormatError,
  type LibrarianSource,
  LibrarianUnavailableError,
  LibrarianUnsupportedError,
} from "./types";

/** `SearchTool`'s limit when the caller gives none. */
const DEFAULT_LIMIT = 5;

/** Settings of the wrapper; see the `librarian` configuration section. */
export interface LibrarianSearchSettings {
  /** Results given to the answer model. */
  sourceLimit: number;
  /** Deadline for the whole stage (ms). */
  timeoutMs: number;
  /** Pause after the model was unreachable or too slow (ms). */
  retryAfterMs: number;
  /** Answers written at once; the others wait in line. */
  maxConcurrency: number;
  /** Longest wait in line before the lookup returns its results with a busy note (ms). */
  maxWaitMs: number;
}

/**
 * Everything the answer stage needs for one search, built from one connection.
 * A replaced stage takes effect on the next search, settings included.
 */
export interface AnswerStage {
  /** Writes and checks the answer. */
  answerer: LibrarianAnswerer;
  /** The wrapper's source limit, deadline and pause. */
  settings: LibrarianSearchSettings;
}

/** Options of a search with the answer stage. */
export interface LibrarianSearchOptions extends RankedSearchOptions {
  /** `auto` (default) writes an answer when an answer model is configured; `excerpts` never does. */
  format?: "auto" | "excerpts";
  /**
   * Told what the lookup is waiting for: `waiting for the answer model, N
   * lookups ahead` (`1 lookup` for one, and just `waiting for the answer model`
   * when no answer is ahead), `writing the answer`, or `waiting for an identical
   * lookup in progress`. It is not part of what makes two lookups equal. An
   * error it throws is ignored.
   */
  onStatus?: (text: string) => void;
}

/** Results of a search with the answer stage. */
export interface LibrarianSearchResult extends RankedSearchResult {
  /** The written answer, when the stage produced one. */
  answer?: LibrarianAnswer;
  /** Why there is no answer when one was attempted or the stage is paused. */
  answerNote?: string;
}

/** A pause of the stage after a failure. */
interface Pause {
  until: number;
  reason: string;
}

/** The stage did not finish within its deadline. */
class DeadlineExceededError extends Error {
  constructor(timeoutMs: number) {
    super(`the answer model did not finish within ${timeoutMs} ms`);
    this.name = "DeadlineExceededError";
  }
}

/**
 * Search with an optional answer stage. It never throws because of the stage;
 * whatever `RankedSearchTool.execute` throws reaches the caller unchanged.
 */
export class LibrarianSearchTool {
  private readonly ranked: RankedSearchTool;
  private readonly getStage: () => AnswerStage | null;
  private readonly onOutcome: StageOutcomeListener<AnswerStage> | undefined;
  /** Pause after a failure, per stage object, so a replaced stage starts without one. */
  private readonly pauses = new WeakMap<AnswerStage, Pause>();
  /** Lookups in progress by the key of their options, per stage object. */
  private readonly inProgress = new WeakMap<
    AnswerStage,
    Map<string, Promise<LibrarianSearchResult>>
  >();
  private readonly gate: ModelGate;

  /**
   * @param ranked The ranked search to wrap.
   * @param getStage Returns the current answer stage, or `null` when no answer
   *   model is configured. Called once per search; the stage it returns is used
   *   for the whole search.
   * @param onOutcome Told, with the stage used, `{ ok: true }` after an answer and `{ ok: false, reason }`
   *   after any failure of the stage. Not called when the stage does not run: no
   *   stage, `format: "excerpts"`, no results, a `no` verdict, or while paused.
   *   An error it throws is logged and ignored. Not called for a busy response either.
   * @param gate The answer model's line; the process's shared {@link answerModelGate} by default.
   */
  constructor(
    ranked: RankedSearchTool,
    getStage: () => AnswerStage | null,
    onOutcome?: StageOutcomeListener<AnswerStage>,
    gate: ModelGate = answerModelGate,
  ) {
    this.ranked = ranked;
    this.getStage = getStage;
    this.onOutcome = onOutcome;
    this.gate = gate;
  }

  /**
   * Searches and, when an answer model is configured and `format` is not
   * `excerpts`, writes an answer from the top results. A lookup equal to one in
   * progress on the same stage returns that lookup's response, the same object,
   * which callers therefore must not change.
   * @param options The search options, `ranking`, `format` and `onStatus`.
   * @returns At most `limit` results, the ranking report when there is one, and
   *   the answer or the note saying why there is none.
   * @throws Whatever `RankedSearchTool.execute` throws.
   */
  async execute(options: LibrarianSearchOptions): Promise<LibrarianSearchResult> {
    const { format = "auto", onStatus, ...rankedOptions } = options;
    const stage = this.getStage();
    // An invalid limit goes to the search as given, so the caller gets its error.
    if (stage === null || format === "excerpts" || !isValidLimit(rankedOptions.limit)) {
      return this.ranked.execute(rankedOptions);
    }

    const pause = this.pauses.get(stage);
    if (pause !== undefined && Date.now() < pause.until) {
      const result = await this.ranked.execute(rankedOptions);
      if (result.results.length === 0) {
        return result;
      }
      const seconds = Math.ceil((pause.until - Date.now()) / 1000);
      return {
        ...result,
        answerNote: unavailable(
          `the answer stage is paused after a failure (${pause.reason}); it is tried again in ${seconds} s`,
        ),
      };
    }

    const lookups =
      this.inProgress.get(stage) ?? new Map<string, Promise<LibrarianSearchResult>>();
    this.inProgress.set(stage, lookups);
    const key = lookupKey(rankedOptions);
    const running = lookups.get(key);
    if (running !== undefined) {
      tell(onStatus, "waiting for an identical lookup in progress");
      return running;
    }
    const lookup = this.answerLookup(stage, rankedOptions, onStatus);
    lookups.set(key, lookup);
    // Removed once settled, fulfilled or rejected; an equal lookup after that runs on its own.
    const forget = (): void => {
      if (lookups.get(key) === lookup) lookups.delete(key);
    };
    lookup.then(forget, forget);
    return lookup;
  }

  /** Searches, waits for a place in the line and writes the answer. */
  private async answerLookup(
    stage: AnswerStage,
    rankedOptions: RankedSearchOptions,
    onStatus: ((text: string) => void) | undefined,
  ): Promise<LibrarianSearchResult> {
    const { settings } = stage;
    const limit = rankedOptions.limit ?? DEFAULT_LIMIT;
    const result = await this.ranked.execute({
      ...rankedOptions,
      limit: Math.max(limit, settings.sourceLimit),
    });
    const limited = { ...result, results: result.results.slice(0, limit) };
    if (result.results.length === 0 || result.report?.verdict === "no") {
      return limited;
    }

    const sources: LibrarianSource[] = result.results
      .slice(0, settings.sourceLimit)
      .map((item, index) => ({ n: index + 1, url: item.url, text: item.content }));

    const capacity = settings.maxConcurrency;
    const estimate = this.gate.estimateWaitMs(capacity);
    if (estimate !== undefined && estimate > settings.maxWaitMs) {
      return this.busy(limited, this.gate.answersAhead());
    }
    if (settings.maxWaitMs > 0 && !this.gate.hasFreePlace(capacity)) {
      const ahead = this.gate.answersAhead();
      tell(
        onStatus,
        ahead === 0
          ? "waiting for the answer model"
          : `waiting for the answer model, ${countLookups(ahead)} ahead`,
      );
    }
    let ticket: GateTicket;
    try {
      ticket = await this.gate.acquire({
        priority: "answer",
        capacity,
        maxWaitMs: settings.maxWaitMs,
      });
    } catch (error) {
      if (error instanceof GateBusyError) {
        return this.busy(limited, error.ahead);
      }
      throw error;
    }

    tell(onStatus, "writing the answer");
    const started = Date.now();
    try {
      const answer = await this.answerWithDeadline(stage, {
        question: rankedOptions.query,
        library: rankedOptions.library,
        version: rankedOptions.version,
        sources,
      });
      this.pauses.delete(stage);
      this.gate.recordAnswerDuration(Date.now() - started);
      logger.debug(
        `Answer stage wrote a ${answer.status} answer from ${sources.length} sources in ${Date.now() - started} ms`,
      );
      this.report({ ok: true }, stage);
      return { ...limited, answer };
    } catch (error) {
      const reason = describeFailure(error);
      if (
        error instanceof LibrarianUnavailableError ||
        error instanceof DeadlineExceededError
      ) {
        this.pauses.set(stage, { until: Date.now() + settings.retryAfterMs, reason });
      }
      logger.warn(`⚠️  Answer stage failed, returning results: ${reason}`);
      logger.debug(`Answer stage gave up after ${Date.now() - started} ms`);
      this.report({ ok: false, reason }, stage);
      return { ...limited, answerNote: unavailable(reason) };
    } finally {
      ticket.release();
    }
  }

  /** The results with the busy note; it sets no pause and reports no outcome. */
  private busy(result: LibrarianSearchResult, ahead: number): LibrarianSearchResult {
    logger.debug(`Answer stage busy with ${ahead} other lookups, returning results`);
    return {
      ...result,
      answerNote: unavailable(
        ahead === 0
          ? "the answer model is busy; ask again for a written answer"
          : `the answer model is busy with ${countLookups(ahead, "other ")}; ask again for a written answer`,
      ),
    };
  }

  /** Passes an outcome to the listener; a throwing listener never breaks the search. */
  private report(outcome: StageOutcome, stage: AnswerStage): void {
    try {
      this.onOutcome?.(outcome, stage);
    } catch (error) {
      logger.debug(`Answer stage outcome listener failed: ${String(error)}`);
    }
  }

  /** Runs the stage's answerer under one deadline, the stage's. */
  private async answerWithDeadline(
    stage: AnswerStage,
    input: AnswerInput,
  ): Promise<LibrarianAnswer> {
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
        stage.answerer.answer(input, controller.signal),
        deadline,
      ]);
    } finally {
      clearTimeout(timer);
      // Cancels requests still in flight after a failure; harmless after success.
      controller.abort();
    }
  }
}

/** The note for a search without an answer. */
function unavailable(reason: string): string {
  return `A written answer was unavailable: ${reason}.`;
}

/** The reason for a failure of the stage, without the question or the sources. */
function describeFailure(error: unknown): string {
  if (
    error instanceof DeadlineExceededError ||
    error instanceof LibrarianUnavailableError
  ) {
    return error.message;
  }
  if (error instanceof LibrarianFormatError) {
    return "the answer model's reply did not have the required structure";
  }
  if (error instanceof LibrarianUnsupportedError) {
    return "none of the answer's statements were supported by the sources";
  }
  return "the answer stage failed unexpectedly";
}

/** `N lookups` (or `N other lookups` with `other `), with the singular for one. */
function countLookups(count: number, other = ""): string {
  return `${count} ${other}${count === 1 ? "lookup" : "lookups"}`;
}

/** Passes a status to the callback; an error it throws is ignored. */
function tell(onStatus: ((text: string) => void) | undefined, text: string): void {
  try {
    onStatus?.(text);
  } catch (error) {
    logger.debug(`Search status callback failed: ${String(error)}`);
  }
}

/**
 * The key of a lookup: the JSON of its options with the keys sorted at every
 * level. Functions and `undefined` values are left out, as JSON leaves them out.
 */
function lookupKey(options: RankedSearchOptions): string {
  return JSON.stringify(options, (_key, value: unknown) => {
    if (value === null || typeof value !== "object" || Array.isArray(value)) {
      return value;
    }
    return Object.fromEntries(
      Object.entries(value).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
    );
  });
}

/** Whether `SearchTool` accepts the limit. */
function isValidLimit(limit: unknown): boolean {
  return limit === undefined || (typeof limit === "number" && limit >= 1 && limit <= 100);
}

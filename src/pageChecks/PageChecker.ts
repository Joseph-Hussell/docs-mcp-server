/**
 * Asks the decision model about pages and chunks while a library is indexed:
 * what kind of page it is and whether it is worth indexing, and whether a chunk
 * addresses AI agents. Requests share one limit of requests in flight, each has
 * a deadline, and a failure pauses the checks for a while. The checker never
 * throws: a page or chunk it cannot check gets no answer and is stored as it is.
 */
import type { ConnectionOutcome } from "../connections/ConnectionRegistry";
import {
  type DecisionAnswer,
  type DecisionClient,
  type DecisionQuestion,
  DecisionResponseError,
  DecisionUnavailableError,
} from "../decision/types";
import { logger } from "../utils/logger";
import type { PageCheckSettings } from "./config";
import {
  AGENT_TEXT_QUESTION,
  isPageKind,
  KIND_QUESTION,
  NO_CONTENT_KINDS,
  type PageKind,
  WORTH_QUESTION,
} from "./questions";

export type { PageKind } from "./questions";

/** Answers kept in a chunk cache at most. */
const CHUNK_CACHE_LIMIT = 5_000;

/** The decision model's verdict on one page. */
export interface PageVerdict {
  /** The most probable kind. */
  kind: PageKind;
  /** The probability of that kind. */
  kindProbability: number;
  /** The probability that the page holds documentation worth indexing. */
  worth: number;
  /** Whether the page is left out: a no-content kind below `skipThreshold`. */
  skip: boolean;
}

/** Told the outcome of each request, with the client that made it. */
export type PageCheckOutcomeListener = (
  outcome: ConnectionOutcome,
  client: DecisionClient,
) => void;

/** The request did not finish within its deadline. */
class DeadlineExceededError extends Error {
  constructor(timeoutMs: number) {
    super(`the decision model did not answer within ${timeoutMs} ms`);
    this.name = "DeadlineExceededError";
  }
}

/** Limits the requests in flight; waiting requests start in arrival order. */
class Limiter {
  private active = 0;
  private readonly waiting: Array<() => void> = [];

  constructor(private readonly limit: number) {}

  /** Runs `task` once a place is free. */
  async run<T>(task: () => Promise<T>): Promise<T> {
    if (this.active >= this.limit) {
      await new Promise<void>((resolve) => this.waiting.push(resolve));
    } else {
      this.active++;
    }
    try {
      return await task();
    } finally {
      const next = this.waiting.shift();
      if (next === undefined) {
        this.active--;
      } else {
        // The place passes to the next request without being freed.
        next();
      }
    }
  }
}

/**
 * Checks pages and chunks with the current decision client. One checker serves
 * every run of a process, so its limit of requests in flight is the process's.
 */
export class PageChecker {
  private readonly getClient: () => DecisionClient | null;
  private readonly settings: PageCheckSettings;
  private readonly onOutcome: PageCheckOutcomeListener | undefined;
  private readonly limiter: Limiter;
  /** End of the pause after a failure, per client, so a replaced client starts without one. */
  private readonly pauses = new WeakMap<DecisionClient, number>();

  /**
   * @param getClient Returns the current decision client, or `null` when no
   *   decision model is configured; called once per request.
   * @param settings The `pageChecks` section: thresholds, page length, limit,
   *   deadline and pause.
   * @param onOutcome Told `{ ok: true }` after each answered request and
   *   `{ ok: false, reason }` after each failed one, with the client used. Not
   *   called without a client or during a pause. An error it throws is logged
   *   and ignored.
   */
  constructor(
    getClient: () => DecisionClient | null,
    settings: PageCheckSettings,
    onOutcome?: PageCheckOutcomeListener,
  ) {
    this.getClient = getClient;
    this.settings = settings;
    this.onOutcome = onOutcome;
    this.limiter = new Limiter(settings.maxConcurrency);
  }

  /** Whether a decision client exists now. */
  get configured(): boolean {
    return this.currentClient() !== null;
  }

  /**
   * Asks what kind of page `text` is and whether it is worth indexing.
   * @param text The page's processed text; the first `pageChars` characters are sent.
   * @returns The verdict, or `null` when no client exists, the checks are
   *   paused or the request failed.
   */
  async checkPage(text: string): Promise<PageVerdict | null> {
    const answers = await this.ask(
      { page: text.slice(0, this.settings.pageChars) },
      { kind: KIND_QUESTION, worth: WORTH_QUESTION },
      (raw) => {
        const kind = raw.kind;
        const worth = raw.worth;
        if (kind?.type !== "choice" || !isPageKind(kind.choice)) {
          throw new DecisionResponseError("the kind is not one of the page kinds");
        }
        if (worth?.type !== "yesno") {
          throw new DecisionResponseError("the worth answer is not a yes/no answer");
        }
        return {
          kind: kind.choice,
          kindProbability: kind.probabilities[kind.choice] ?? 0,
          worth: worth.probability,
        };
      },
    );
    if (answers === null) {
      return null;
    }
    return {
      ...answers,
      skip:
        NO_CONTENT_KINDS.has(answers.kind) && answers.worth < this.settings.skipThreshold,
    };
  }

  /**
   * Asks of each chunk whether it addresses AI agents. Texts answered before
   * are taken from `cache`; equal texts are asked once.
   * @param texts The chunks' contents.
   * @param cache Answers by chunk text, shared by the calls of one run; new
   *   answers are added while it holds fewer than 5,000.
   * @returns One entry per text, in order: the probability, or `null` when
   *   the chunk was not checked.
   */
  async checkChunks(
    texts: string[],
    cache?: Map<string, number>,
  ): Promise<(number | null)[]> {
    const pending = new Map<string, Promise<number | null>>();
    const answerFor = (text: string): Promise<number | null> => {
      const cached = cache?.get(text);
      if (cached !== undefined) {
        return Promise.resolve(cached);
      }
      const inFlight = pending.get(text);
      if (inFlight !== undefined) {
        return inFlight;
      }
      const request = this.checkChunk(text).then((probability) => {
        if (
          probability !== null &&
          cache !== undefined &&
          cache.size < CHUNK_CACHE_LIMIT
        ) {
          cache.set(text, probability);
        }
        return probability;
      });
      pending.set(text, request);
      return request;
    };
    return Promise.all(texts.map(answerFor));
  }

  /** The probability that one chunk addresses AI agents, or `null`. */
  private checkChunk(text: string): Promise<number | null> {
    return this.ask({ text }, { agentText: AGENT_TEXT_QUESTION }, (raw) => {
      const answer = raw.agentText;
      if (answer?.type !== "yesno") {
        throw new DecisionResponseError("the agent-text answer is not a yes/no answer");
      }
      return answer.probability;
    });
  }

  /**
   * Sends one request through the limiter, under the deadline, unless there is
   * no client or the checks are paused. Never throws.
   */
  private async ask<K extends string, T>(
    state: unknown,
    questions: Record<K, DecisionQuestion>,
    read: (answers: Partial<Record<K, DecisionAnswer>>) => T,
  ): Promise<T | null> {
    return this.limiter.run(async () => {
      const client = this.currentClient();
      if (client === null || this.isPaused(client)) {
        return null;
      }
      try {
        const answers = await this.decideWithDeadline(client, state, questions);
        const value = read(answers);
        this.notify({ ok: true }, client);
        return value;
      } catch (error) {
        this.fail(client, error);
        return null;
      }
    });
  }

  /** The current client; a throwing getter counts as no client. */
  private currentClient(): DecisionClient | null {
    try {
      return this.getClient();
    } catch (error) {
      logger.debug(`Page check could not get the decision client: ${String(error)}`);
      return null;
    }
  }

  /** Whether the checks with `client` are paused after a failure. */
  private isPaused(client: DecisionClient): boolean {
    const until = this.pauses.get(client);
    return until !== undefined && Date.now() < until;
  }

  /** Starts the pause, logs one warning and tells the listener. */
  private fail(client: DecisionClient, error: unknown): void {
    const reason = describeFailure(error, this.settings.timeoutMs);
    const { retryAfterMs } = this.settings;
    if (retryAfterMs > 0) {
      this.pauses.set(client, Date.now() + retryAfterMs);
    }
    logger.warn(
      `âš ï¸  Page check failed, storing pages unchecked: ${reason}. Not tried again for ${Math.ceil(retryAfterMs / 1000)} s`,
    );
    logger.debug(
      `Page check error: ${error instanceof Error ? error.name : typeof error}`,
    );
    this.notify({ ok: false, reason }, client);
  }

  /** Passes an outcome to the listener; a throwing listener never breaks a check. */
  private notify(outcome: ConnectionOutcome, client: DecisionClient): void {
    try {
      this.onOutcome?.(outcome, client);
    } catch (error) {
      logger.debug(`Page check outcome listener failed: ${String(error)}`);
    }
  }

  /** Races the request against the deadline and aborts it when the deadline passes. */
  private async decideWithDeadline<K extends string>(
    client: DecisionClient,
    state: unknown,
    questions: Record<K, DecisionQuestion>,
  ): Promise<Partial<Record<K, DecisionAnswer>>> {
    const { timeoutMs } = this.settings;
    const controller = new AbortController();
    let timer: NodeJS.Timeout | undefined;
    const deadline = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        const error = new DeadlineExceededError(timeoutMs);
        reject(error);
        controller.abort(error);
      }, timeoutMs);
    });
    const request = client.decide(state, questions, controller.signal);
    try {
      return await Promise.race([request, deadline]);
    } finally {
      clearTimeout(timer);
      // A late rejection of an abandoned request is not an unhandled rejection.
      request.catch(() => undefined);
    }
  }
}

/** The reason for a failure, written here and never copied from the server. */
function describeFailure(error: unknown, timeoutMs: number): string {
  if (error instanceof DeadlineExceededError) {
    return `the decision model did not answer within ${timeoutMs} ms`;
  }
  if (error instanceof DecisionUnavailableError) {
    if (error.reason === "http" && error.status !== undefined) {
      return `the decision model's server answered with HTTP ${error.status}`;
    }
    return "the decision model could not be reached";
  }
  if (error instanceof DecisionResponseError) {
    return "the decision model's answer was unusable";
  }
  return "the page check failed unexpectedly";
}

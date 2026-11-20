/**
 * Embeds search queries under a deadline of their own and pauses after a
 * failure, so a search can fall back to keyword results instead of failing or
 * waiting for the embedding client's retries.
 */
import type { Embeddings } from "@langchain/core/embeddings";
import { logger } from "../utils/logger";
import { recordKeywordFallback } from "./retrievalScope";

/** Settings of the query embedding; see the `queryEmbedding` configuration section. */
export interface QueryEmbeddingSettings {
  /** Deadline for embedding a search query (ms). */
  timeoutMs: number;
  /** Time without embedding requests after a failure (ms); 0 means no pause. */
  retryAfterMs: number;
}

/** The query's vector, or why there is none. */
export type QueryEmbedding =
  | { ok: true; vector: number[] }
  | { ok: false; reason: string };

/** Whether one embedding request worked, and why not when it did not. */
export type QueryEmbeddingOutcome = { ok: true } | { ok: false; reason: string };

/** Told the outcome of each embedding request. */
export type QueryEmbeddingListener = (outcome: QueryEmbeddingOutcome) => void;

/** A pause after a failure. */
interface Pause {
  until: number;
  reason: string;
}

/** The embedding model did not answer within the deadline. */
class DeadlineExceededError extends Error {
  constructor(timeoutMs: number) {
    super(`the embedding model did not answer within ${timeoutMs} ms`);
    this.name = "DeadlineExceededError";
  }
}

let listener: QueryEmbeddingListener | null = null;

/**
 * Sets or clears the process's listener. A throwing listener is logged at
 * debug and ignored.
 * @param next The listener, or `null` to clear it.
 */
export function setQueryEmbeddingListener(next: QueryEmbeddingListener | null): void {
  listener = next;
}

/** Passes an outcome to the listener; a throwing listener never breaks the search. */
function notify(outcome: QueryEmbeddingOutcome): void {
  try {
    listener?.(outcome);
  } catch (error) {
    logger.debug(`Query embedding outcome listener failed: ${String(error)}`);
  }
}

/**
 * Embeds search queries with a deadline and a pause after a failure. The pause
 * is kept per embeddings object, so a store re-initialized with a new client
 * starts without one.
 */
export class QueryEmbedder {
  private readonly settings: QueryEmbeddingSettings;
  private readonly pauses = new WeakMap<Embeddings, Pause>();

  /**
   * @param settings The deadline and the pause.
   */
  constructor(settings: QueryEmbeddingSettings) {
    this.settings = settings;
  }

  /**
   * Embeds a search query. Never rejects. On failure it starts the pause, logs
   * one warning, tells the listener and records the reason in the current
   * retrieval scope. During a pause it sends no request, logs no warning and
   * does not tell the listener; it records the reason in the scope.
   * @param embeddings The embedding client.
   * @param text The query text as sent to the model, template applied.
   * @returns The vector, or the reason there is none.
   */
  async embed(embeddings: Embeddings, text: string): Promise<QueryEmbedding> {
    const pause = this.pauses.get(embeddings);
    if (pause !== undefined && Date.now() < pause.until) {
      recordKeywordFallback(pause.reason);
      return { ok: false, reason: pause.reason };
    }

    try {
      const vector = await this.embedWithDeadline(embeddings, text);
      this.pauses.delete(embeddings);
      notify({ ok: true });
      return { ok: true, vector };
    } catch (error) {
      const reason = describeFailure(error, this.settings.timeoutMs);
      const { retryAfterMs } = this.settings;
      if (retryAfterMs > 0) {
        this.pauses.set(embeddings, { until: Date.now() + retryAfterMs, reason });
      } else {
        this.pauses.delete(embeddings);
      }
      logger.warn(
        `⚠️  Query embedding failed, returning keyword results: ${reason}. Not tried again for ${Math.ceil(retryAfterMs / 1000)} s`,
      );
      logger.debug(`Query embedding error: ${String(error)}`);
      notify({ ok: false, reason });
      recordKeywordFallback(reason);
      return { ok: false, reason };
    }
  }

  /**
   * Races the embedding request against the deadline. A request that loses the
   * race keeps running, since `embedQuery` takes no abort signal; its result is
   * discarded.
   */
  private async embedWithDeadline(
    embeddings: Embeddings,
    text: string,
  ): Promise<number[]> {
    const { timeoutMs } = this.settings;
    const request = embeddings.embedQuery(text);
    let timer: NodeJS.Timeout | undefined;
    const deadline = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new DeadlineExceededError(timeoutMs)), timeoutMs);
    });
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
    return `the embedding model did not answer within ${timeoutMs} ms`;
  }
  const status = httpStatusOf(error);
  if (status !== undefined) {
    return `the embedding model's server answered with HTTP ${status}`;
  }
  return "the embedding model could not be reached";
}

/** The HTTP status of an error, from `status` or `response.status`, if it has one. */
function httpStatusOf(error: unknown): number | undefined {
  if (typeof error !== "object" || error === null) {
    return undefined;
  }
  const { status, response } = error as { status?: unknown; response?: unknown };
  if (typeof status === "number") {
    return status;
  }
  if (typeof response === "object" && response !== null) {
    const nested = (response as { status?: unknown }).status;
    if (typeof nested === "number") {
      return nested;
    }
  }
  return undefined;
}

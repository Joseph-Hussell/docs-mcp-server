/**
 * The typed-question interface of the decision stage. A decision model reads a
 * state and answers named questions of three types with a probability for every
 * option. The pipeline depends on this interface only, so another decision model
 * needs another adapter and no change to the pipeline.
 */

/** A question put to a decision model. */
export type DecisionQuestion =
  /** Pick one option; `options` maps each option key to its description. */
  | { type: "choice"; instructions: string; options: Record<string, string> }
  /** Yes or no; `yes` and `no` describe the two answers. */
  | { type: "yesno"; instructions: string; yes: string; no: string }
  /** A graded score; `levels` lists the levels, lowest first. */
  | { type: "score"; instructions: string; levels: string[] };

/** A decision model's answer to one {@link DecisionQuestion}, of the same type. */
export type DecisionAnswer =
  /** The most probable option and the probability of every option. */
  | { type: "choice"; choice: string; probabilities: Record<string, number> }
  /** The probability of yes. */
  | { type: "yesno"; probability: number }
  /** The expected level (0-based) and the probability of every level, lowest first. */
  | { type: "score"; score: number; probabilities: number[] };

/** Optional per-request settings of {@link DecisionClient.decide}. */
export interface DecisionRequestOptions {
  /** Reading mode to ask the server for; omitted = server default. */
  attentionMode?: "bidirectional" | "causal";
  /** Called once per successful request with what the server reported about it. */
  onMeta?: (meta: DecisionReadMeta) => void;
}

/** What the server reported about one request, beside the answers. */
export interface DecisionReadMeta {
  /** Tokens of the input as sent; undefined when the server did not report them. */
  inputTokens?: number;
  /** Tokens the model actually read; smaller than `inputTokens` when shortened. */
  processedTokens?: number;
  /** True when the server shortened the input (effort_used.state_selection present, or processed < input). */
  shortened: boolean;
  /** The reading mode the server used, as it named it. */
  attentionMode?: string;
  /** Wall time of the HTTP request, measured in the client. */
  latencyMs: number;
}

/** A client of a decision model. */
export interface DecisionClient {
  /**
   * Asks the model every question about one state, in one request.
   * @param state The record the questions are about; sent as JSON.
   * @param questions The questions, by name.
   * @param signal Aborts the request.
   * @param options The reading mode to ask for and a listener for what the
   *   server reported about the request.
   * @returns An answer for every question, by name.
   * @throws {DecisionUnavailableError} When the model cannot be reached, the
   *   request is aborted, or the server answers with a non-2xx status.
   * @throws {DecisionResponseError} When the response is not usable: a question
   *   without an answer, an answer of the wrong type, a choice outside the options.
   *   A partial record is never returned.
   */
  decide<K extends string>(
    state: unknown,
    questions: Record<K, DecisionQuestion>,
    signal?: AbortSignal,
    options?: DecisionRequestOptions,
  ): Promise<Record<K, DecisionAnswer>>;
}

/**
 * The decision model could not be asked: the connection failed, the request was
 * aborted, or the server answered with a non-2xx status.
 */
export class DecisionUnavailableError extends Error {
  /**
   * What failed: the connection, an abort, or the server's status.
   */
  readonly reason: DecisionUnavailableReason;
  /** The HTTP status; set when `reason` is `"http"`. */
  readonly status?: number;

  /**
   * @param message What failed, without the request's content.
   * @param options Why it failed (default `"unreachable"`), the HTTP status for
   *   `"http"`, and the underlying error, if any.
   */
  constructor(
    message: string,
    options: {
      reason?: DecisionUnavailableReason;
      status?: number;
      cause?: unknown;
    } = {},
  ) {
    super(message, options.cause === undefined ? undefined : { cause: options.cause });
    this.name = "DecisionUnavailableError";
    this.reason = options.reason ?? "unreachable";
    if (options.status !== undefined) {
      this.status = options.status;
    }
  }
}

/**
 * Why a decision model could not be asked: the connection failed, the request
 * was aborted, or the server answered with a non-2xx status.
 */
export type DecisionUnavailableReason = "unreachable" | "aborted" | "http";

/**
 * The decision model answered, but the answer cannot be used: a question is
 * missing from it, an answer has the wrong type, or a choice is not one of the
 * options.
 */
export class DecisionResponseError extends Error {
  /**
   * @param message What is wrong with the response.
   */
  constructor(message: string) {
    super(message);
    this.name = "DecisionResponseError";
  }
}

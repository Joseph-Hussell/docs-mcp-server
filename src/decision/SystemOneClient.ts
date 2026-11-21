/**
 * A {@link DecisionClient} over `POST {baseUrl}/v1/systemone`, the route served by
 * H2O-Lightning's shim in front of vLLM and by llama.cpp from build 11773.
 */
import { logger } from "../utils/logger";
import {
  type DecisionAnswer,
  type DecisionClient,
  type DecisionQuestion,
  type DecisionReadMeta,
  type DecisionRequestOptions,
  DecisionResponseError,
  DecisionUnavailableError,
} from "./types";

/** Where the decision model is served and how to authenticate. */
export interface SystemOneClientSettings {
  /** Server address without the route, e.g. `http://127.0.0.1:8741`. */
  baseUrl: string;
  /** Sent as a bearer token when not empty. */
  apiKey: string;
  /** The `fetch` to send requests with; defaults to the platform `fetch`. */
  fetch?: typeof fetch;
}

/** A question as the `/v1/systemone` route takes it. */
interface SystemOneQuestion {
  type: "choice" | "noul" | "score";
  instructions: string;
  criteria: Record<string, string> | string[];
}

type JsonObject = Record<string, unknown>;

/**
 * Decision client for the `/v1/systemone` route. It uses the platform `fetch`
 * unless the settings name another, and keeps no state between requests.
 */
export class SystemOneClient implements DecisionClient {
  private readonly endpoint: string;
  private readonly apiKey: string;
  private readonly fetch: typeof fetch;

  /**
   * @param settings The server address, the optional bearer key and `fetch`.
   */
  constructor(settings: SystemOneClientSettings) {
    this.endpoint = `${settings.baseUrl.trim().replace(/\/+$/, "")}/v1/systemone`;
    this.apiKey = settings.apiKey.trim();
    this.fetch = settings.fetch ?? ((input, init) => fetch(input, init));
  }

  /**
   * Asks every question about `state` in one request.
   * @param state The record the questions are about.
   * @param questions The questions, by name.
   * @param signal Aborts the request.
   * @param options `attention_mode` to send, sent only when given, and a listener
   *   told after a successful request what the server reported about it.
   * @returns An answer for every question, by name.
   * @throws {DecisionUnavailableError} On a connection failure, an abort or a non-2xx status.
   * @throws {DecisionResponseError} When the response is not JSON or an answer is
   *   missing or malformed.
   */
  async decide<K extends string>(
    state: unknown,
    questions: Record<K, DecisionQuestion>,
    signal?: AbortSignal,
    options?: DecisionRequestOptions,
  ): Promise<Record<K, DecisionAnswer>> {
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
      Accept: "application/json",
    };
    if (this.apiKey !== "") {
      headers.Authorization = `Bearer ${this.apiKey}`;
    }
    const body = JSON.stringify({
      state,
      questions: toSystemOneQuestions(questions),
      ...(options?.attentionMode === undefined
        ? {}
        : { attention_mode: options.attentionMode }),
    });

    const started = performance.now();
    let response: Response;
    try {
      response = await this.fetch(this.endpoint, {
        method: "POST",
        headers,
        body,
        signal,
      });
    } catch (error) {
      throw unavailable(error, signal);
    }

    if (!response.ok) {
      // Release the connection without waiting for the error body.
      void response.body?.cancel().catch(() => undefined);
      throw new DecisionUnavailableError(
        `the decision model server answered with HTTP ${response.status}`,
        { reason: "http", status: response.status },
      );
    }

    let payload: unknown;
    try {
      payload = await response.json();
    } catch (error) {
      if (error instanceof SyntaxError && !signal?.aborted) {
        throw new DecisionResponseError("the decision model's response is not JSON");
      }
      throw unavailable(error, signal);
    }
    const latencyMs = Math.round(performance.now() - started);
    const answers = parseAnswers(questions, payload);
    const onMeta = options?.onMeta;
    if (onMeta !== undefined) {
      try {
        onMeta(parseMeta(payload, latencyMs));
      } catch (error) {
        logger.debug(`Decision request listener failed: ${String(error)}`);
      }
    }
    return answers;
  }
}

/**
 * Reads what the server reported about the request beside the answers. A
 * missing or wrongly typed field stays undefined; nothing here throws.
 */
function parseMeta(payload: unknown, latencyMs: number): DecisionReadMeta {
  const root = isObject(payload) ? payload : {};
  const usage = isObject(root.usage) ? root.usage : {};
  const effort = isObject(root.effort_used) ? root.effort_used : {};
  const inputTokens = tokenCount(usage.input_tokens);
  const processedTokens = tokenCount(usage.processed_input_tokens);
  const attentionMode =
    typeof root.attention_mode === "string"
      ? root.attention_mode
      : typeof effort.attention_mode === "string"
        ? effort.attention_mode
        : undefined;
  const selected =
    effort.state_selection !== undefined && effort.state_selection !== null;
  const truncated =
    inputTokens !== undefined &&
    processedTokens !== undefined &&
    processedTokens < inputTokens;
  return {
    ...(inputTokens === undefined ? {} : { inputTokens }),
    ...(processedTokens === undefined ? {} : { processedTokens }),
    shortened: selected || truncated,
    ...(attentionMode === undefined ? {} : { attentionMode }),
    latencyMs,
  };
}

/** A token count from the response, or undefined when it is not a count. */
function tokenCount(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value >= 0
    ? value
    : undefined;
}

/** Maps the typed questions onto the route's question format. */
function toSystemOneQuestions<K extends string>(
  questions: Record<K, DecisionQuestion>,
): Record<string, SystemOneQuestion> {
  const mapped: Record<string, SystemOneQuestion> = {};
  for (const [name, question] of Object.entries<DecisionQuestion>(questions)) {
    switch (question.type) {
      case "choice":
        mapped[name] = {
          type: "choice",
          instructions: question.instructions,
          criteria: question.options,
        };
        break;
      case "yesno":
        mapped[name] = {
          type: "noul",
          instructions: question.instructions,
          criteria: { true: question.yes, false: question.no },
        };
        break;
      case "score":
        mapped[name] = {
          type: "score",
          instructions: question.instructions,
          criteria: question.levels,
        };
        break;
    }
  }
  return mapped;
}

/** Builds the error for a request that did not complete. */
function unavailable(error: unknown, signal?: AbortSignal): DecisionUnavailableError {
  if (signal?.aborted) {
    return new DecisionUnavailableError("the request to the decision model was aborted", {
      reason: "aborted",
      cause: error,
    });
  }
  const code = errorCode(error);
  return new DecisionUnavailableError(
    `could not reach the decision model${code ? ` (${code})` : ""}`,
    { reason: "unreachable", cause: error },
  );
}

/** The system error code behind a failed `fetch`, such as `ECONNREFUSED`. */
function errorCode(error: unknown): string | undefined {
  const cause = error instanceof Error ? error.cause : undefined;
  if (isObject(cause) && typeof cause.code === "string") {
    return cause.code;
  }
  return undefined;
}

/** Reads the answer to every question from the route's response. */
function parseAnswers<K extends string>(
  questions: Record<K, DecisionQuestion>,
  payload: unknown,
): Record<K, DecisionAnswer> {
  const answers = isObject(payload) ? payload.answers : undefined;
  if (!isObject(answers)) {
    throw new DecisionResponseError("the decision model's response has no answers");
  }
  const parsed: Partial<Record<K, DecisionAnswer>> = {};
  for (const name of Object.keys(questions) as K[]) {
    parsed[name] = parseAnswer(name, questions[name], answers[name]);
  }
  return parsed as Record<K, DecisionAnswer>;
}

/** Reads one answer, checking it against its question. */
function parseAnswer(
  name: string,
  question: DecisionQuestion,
  raw: unknown,
): DecisionAnswer {
  if (!isObject(raw)) {
    throw new DecisionResponseError(`no answer to the question "${name}"`);
  }
  switch (question.type) {
    case "choice": {
      const choice = raw.choice;
      if (typeof choice !== "string" || !Object.hasOwn(question.options, choice)) {
        throw new DecisionResponseError(
          `the answer to "${name}" is not one of the options`,
        );
      }
      const probabilities: Record<string, number> = {};
      for (const option of Object.keys(question.options)) {
        probabilities[option] = probabilityAt(name, raw.probabilities, option);
      }
      return { type: "choice", choice, probabilities };
    }
    case "yesno": {
      const probability = raw.noul;
      if (!isProbability(probability)) {
        throw new DecisionResponseError(`the answer to "${name}" is not a yes/no answer`);
      }
      return { type: "yesno", probability };
    }
    case "score": {
      const score = raw.score;
      if (typeof score !== "number" || !Number.isFinite(score)) {
        throw new DecisionResponseError(`the answer to "${name}" is not a score`);
      }
      const probabilities = question.levels.map((_, level) =>
        probabilityAt(name, raw.probabilities, String(level)),
      );
      return { type: "score", score, probabilities };
    }
  }
}

/** One probability from an answer's `probabilities`, an object or an array. */
function probabilityAt(name: string, probabilities: unknown, key: string): number {
  const value = Array.isArray(probabilities)
    ? probabilities[Number(key)]
    : isObject(probabilities)
      ? probabilities[key]
      : undefined;
  if (!isProbability(value)) {
    throw new DecisionResponseError(
      `the answer to "${name}" has no probability for "${key}"`,
    );
  }
  return value;
}

function isProbability(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 1;
}

function isObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

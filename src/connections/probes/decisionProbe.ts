/**
 * The decision connection test. It asks one yes/no question with an obvious
 * answer, then times a batch of first-cut-sized requests in parallel and one
 * pick-sized request, with the ranking stage's own questions and sizes, and
 * estimates the time the stage adds to a lookup. When the server reports its
 * context length, it checks that the pick fits.
 */
import {
  COMPLETE_QUESTION,
  ENOUGH_QUESTION,
  FIRST_CUT_QUESTION,
  NONE_DESCRIPTION,
  NONE_OPTION,
  PICK_INSTRUCTIONS,
  type RankerSettings,
} from "../../decision/DecisionRanker";
import { SystemOneClient } from "../../decision/SystemOneClient";
import {
  type DecisionAnswer,
  type DecisionQuestion,
  DecisionResponseError,
  DecisionUnavailableError,
} from "../../decision/types";
import type { ProbeFinding, ProbeResult } from "../types";
import {
  createFailureCapture,
  describeHttpFailure,
  type HttpFailure,
  isObject,
  sampleText,
  startProbe,
  systemErrorCode,
} from "./probeSupport";

/** First-cut requests timed together; the estimate counts rounds of this many. */
const BATCH_SIZE = 8;

/** Per-request time limit when the context sets none. */
const DEFAULT_REQUEST_TIMEOUT_MS = 60_000;

/** Time limit of the context-length lookups. */
const INFO_TIMEOUT_MS = 5_000;

/**
 * Characters per token assumed when comparing the pick with the context length.
 * Lower than English prose averages (about 4), so code and markup do not slip through.
 */
const CHARS_PER_TOKEN = 3;

/** The yes/no check: a one-sentence state that plainly contains the answer. */
const CHECK_STATE = {
  question: "What colour is the sky on a clear day?",
  sources: { s1: "On a clear day the sky is blue." },
};

/** The query of the timed requests. */
const SAMPLE_QUERY = "How do I configure the request timeout?";

/** The decision connection values under test. */
export interface DecisionProbeValues {
  /** Server address without the route. */
  baseUrl: string;
  /** Bearer key; empty sends none. */
  apiKey: string;
  /** Results retrieved for ranking (`decision.poolSize`). */
  poolSize: number;
}

/** The ranking stage's settings the decision test measures against. */
export interface DecisionProbeContext extends RankerSettings {
  /** The stage's deadline for a whole lookup (`decision.timeoutMs`). */
  timeoutMs: number;
  /** Time limit of each test request; defaults to 60 s. */
  requestTimeoutMs?: number;
}

/**
 * Tests a decision connection with the given values. Never throws for a
 * connection problem; it returns `ok: false` with findings.
 * @param values The values to test.
 * @param context The ranking stage's settings.
 * @returns Pass or fail, the time taken, and the findings.
 */
export async function decisionProbe(
  values: DecisionProbeValues,
  context: DecisionProbeContext,
): Promise<ProbeResult> {
  const { findings, finish } = startProbe();
  const baseUrl = values.baseUrl.trim().replace(/\/+$/, "");
  if (baseUrl === "") {
    findings.push({
      level: "error",
      code: "base_url_missing",
      message: "No server address is set.",
    });
    return finish();
  }
  const capture = createFailureCapture([values.apiKey.trim()]);
  const client = new SystemOneClient({
    baseUrl,
    apiKey: values.apiKey,
    fetch: capture.fetch,
  });
  const requestTimeoutMs = context.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;
  const ask = <K extends string>(
    state: unknown,
    questions: Record<K, DecisionQuestion>,
  ) => client.decide(state, questions, AbortSignal.timeout(requestTimeoutMs));

  // A typed question with an obvious answer.
  let check: Record<"enough", DecisionAnswer>;
  try {
    check = await ask(CHECK_STATE, { enough: ENOUGH_QUESTION });
  } catch (error) {
    findings.push(
      requestFailure(error, capture.lastFailure(), "the yes/no check", baseUrl),
    );
    return finish();
  }
  if (check.enough.type !== "yesno" || check.enough.probability < 0.5) {
    findings.push({
      level: "error",
      code: "wrong_answer",
      message:
        "The model answered no to a yes/no question whose answer is plainly yes. The server may be serving the wrong model or a broken template.",
    });
    return finish();
  }

  // A batch of first-cut requests in parallel, then one pick.
  const batch = Math.max(1, Math.min(BATCH_SIZE, context.maxConcurrency));
  const firstCutChars =
    context.firstCutChars > 0 ? context.firstCutChars : context.excerptChars;
  let batchMs: number;
  try {
    const started = performance.now();
    await Promise.all(
      Array.from({ length: batch }, () =>
        ask(
          { question: SAMPLE_QUERY, excerpt: sampleText(firstCutChars) },
          { fit: FIRST_CUT_QUESTION },
        ),
      ),
    );
    batchMs = performance.now() - started;
  } catch (error) {
    findings.push(
      requestFailure(
        error,
        capture.lastFailure(),
        `${batch} first-cut requests in parallel`,
        baseUrl,
      ),
    );
    return finish();
  }

  let pickMs: number;
  try {
    const started = performance.now();
    await ask(pickState(context), pickQuestions(context.keep));
    pickMs = performance.now() - started;
  } catch (error) {
    findings.push(
      requestFailure(error, capture.lastFailure(), "the pick-sized request", baseUrl),
    );
    return finish();
  }

  findings.push(...estimateFindings(values.poolSize, context, batch, batchMs, pickMs));
  findings.push(...(await contextFindings(baseUrl, values.apiKey, context)));
  return finish();
}

/** The pick's state: `keep` sources of `excerptChars` characters. */
function pickState(context: DecisionProbeContext): unknown {
  const sources: Record<string, string> = {};
  for (let index = 1; index <= context.keep; index++) {
    sources[`s${index}`] = sampleText(context.excerptChars);
  }
  return { question: SAMPLE_QUERY, sources };
}

/** The pick's questions for `keep` sources, worded as the ranking stage words them. */
function pickQuestions(
  keep: number,
): Record<"best" | "enough" | "complete", DecisionQuestion> {
  const options: Record<string, string> = {};
  for (let index = 1; index <= keep; index++) {
    options[`s${index}`] =
      `Source s${index} (https://docs.example.com/guide/page-${index})`;
  }
  options[NONE_OPTION] = NONE_DESCRIPTION;
  return {
    best: { type: "choice", instructions: PICK_INSTRUCTIONS, options },
    enough: ENOUGH_QUESTION,
    complete: COMPLETE_QUESTION,
  };
}

/** The estimate per lookup, and the warning when it exceeds the stage's deadline. */
function estimateFindings(
  poolSize: number,
  context: DecisionProbeContext,
  batch: number,
  batchMs: number,
  pickMs: number,
): ProbeFinding[] {
  // The ranking stage skips the first cut when the pool fits in the pick.
  const rounds = poolSize > context.keep ? Math.ceil(poolSize / batch) : 0;
  const estimateMs = rounds * batchMs + pickMs;
  const findings: ProbeFinding[] = [
    {
      level: "info",
      code: "estimate",
      message: `A lookup with a pool of ${poolSize} adds about ${seconds(estimateMs)} s: ${rounds} rounds of ${batch} first-cut requests at ${Math.round(batchMs)} ms each, plus ${Math.round(pickMs)} ms for the pick. Measured on an idle server.`,
    },
  ];
  if (estimateMs > context.timeoutMs) {
    findings.push({
      level: "warning",
      code: "estimate_exceeds_timeout",
      message: `The estimate exceeds the stage's time limit of ${seconds(context.timeoutMs)} s (decision.timeoutMs), so lookups would fall back to search order. Lower decision.poolSize, raise decision.timeoutMs, or use a faster server.`,
    });
  }
  return findings;
}

/** Compares the pick's size with the context length the server reports, if any. */
async function contextFindings(
  baseUrl: string,
  apiKey: string,
  context: DecisionProbeContext,
): Promise<ProbeFinding[]> {
  const contextLength = await reportedContextLength(baseUrl, apiKey);
  if (contextLength === undefined) {
    return [
      {
        level: "info",
        code: "context_unknown",
        message:
          "The server reports no context length (neither /v1/models max_model_len nor llama.cpp's /props), so whether the pick fits was not checked.",
      },
    ];
  }
  const pickChars = context.keep * context.excerptChars;
  const neededTokens = Math.ceil(pickChars / CHARS_PER_TOKEN);
  if (neededTokens > contextLength) {
    return [
      {
        level: "warning",
        code: "context_too_small",
        message: `The pick reads ${context.keep} sources of ${context.excerptChars} characters (about ${neededTokens} tokens), more than the server's context of ${contextLength} tokens. Raise the server's context size or lower decision.keep or decision.excerptChars.`,
      },
    ];
  }
  return [
    {
      level: "info",
      code: "context_length",
      message: `The server's context of ${contextLength} tokens holds the pick (about ${neededTokens} tokens).`,
    },
  ];
}

/** The context length from vLLM's `/v1/models` or llama.cpp's `/props`. */
async function reportedContextLength(
  baseUrl: string,
  apiKey: string,
): Promise<number | undefined> {
  const models = await getJson(`${baseUrl}/v1/models`, apiKey);
  if (isObject(models) && Array.isArray(models.data)) {
    for (const model of models.data) {
      if (isObject(model) && isPositiveNumber(model.max_model_len)) {
        return model.max_model_len;
      }
    }
  }
  const props = await getJson(`${baseUrl}/props`, apiKey);
  if (isObject(props)) {
    const settings = props.default_generation_settings;
    if (isObject(settings) && isPositiveNumber(settings.n_ctx)) {
      return settings.n_ctx;
    }
    if (isPositiveNumber(props.n_ctx)) {
      return props.n_ctx;
    }
  }
  return undefined;
}

/** GETs a JSON document; undefined on any failure. */
async function getJson(url: string, apiKey: string): Promise<unknown> {
  const headers: Record<string, string> = { Accept: "application/json" };
  if (apiKey.trim() !== "") {
    headers.Authorization = `Bearer ${apiKey.trim()}`;
  }
  try {
    const response = await fetch(url, {
      headers,
      signal: AbortSignal.timeout(INFO_TIMEOUT_MS),
    });
    if (!response.ok) {
      void response.body?.cancel().catch(() => undefined);
      return undefined;
    }
    return await response.json();
  } catch {
    return undefined;
  }
}

/**
 * The finding for a failed request: the status, and the provider's message when
 * the captured body has an accepted error shape; never anything else of a body.
 */
function requestFailure(
  error: unknown,
  failure: HttpFailure | undefined,
  during: string,
  baseUrl: string,
): ProbeFinding {
  if (error instanceof DecisionResponseError) {
    return {
      level: "error",
      code: "malformed_answer",
      message: `The server answered ${during}, but not in the /v1/systemone format: ${error.message}.`,
    };
  }
  if (!(error instanceof DecisionUnavailableError)) {
    return {
      level: "error",
      code: "request_failed",
      message: `The request failed during ${during}.`,
    };
  }
  switch (error.reason) {
    case "http": {
      const status = error.status ?? failure?.status ?? 0;
      const detail =
        failure && failure.status === status
          ? describeHttpFailure(failure)
          : `HTTP ${status}`;
      if (status === 404) {
        return {
          level: "error",
          code: "route_missing",
          message: `The server has no /v1/systemone route (${detail}). It is served by llama.cpp from build 11773 and by the H2O-Lightning shim in front of vLLM.`,
        };
      }
      if (status === 401 || status === 403) {
        return {
          level: "error",
          code: "key_rejected",
          message: `The server refused the key (${detail}).`,
        };
      }
      return {
        level: "error",
        code: "request_failed",
        message: `The server failed ${during} (${detail}).`,
      };
    }
    case "aborted":
      return {
        level: "error",
        code: "timeout",
        message: `The server did not answer ${during} in time.`,
      };
    case "unreachable": {
      const code = systemErrorCode(error);
      return {
        level: "error",
        code: "unreachable",
        message: `Could not reach the server at ${baseUrl}${code ? ` (${code})` : ""}.`,
      };
    }
  }
}

function isPositiveNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value > 0;
}

function seconds(ms: number): string {
  return (ms / 1000).toFixed(1);
}

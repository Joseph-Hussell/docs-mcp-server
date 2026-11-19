/**
 * The answer connection test: one short prompt asking for a one-word reply,
 * sent through the same model factory the answer stage uses. It passes on a
 * non-empty text reply and reports the time.
 *
 * The model's client sends its requests through a `fetch` that keeps the status
 * of a failed response and, for the two accepted error shapes, the provider's
 * message; the status reported is the one on the thrown error. Providers other
 * than `openai` and `anthropic` do not take that `fetch`, so only the status is
 * reported for them.
 */
import type { BaseChatModel } from "@langchain/core/language_models/chat_models";
import { HumanMessage, SystemMessage } from "@langchain/core/messages";
import {
  createLibrarianModel,
  type LibrarianModelOptions,
  type LibrarianModelSettings,
} from "../../librarian/createLibrarianModel";
import { LibrarianConfigurationError } from "../../librarian/types";
import { providerOf } from "../fields";
import type { ProbeFinding, ProbeResult } from "../types";
import {
  createFailureCapture,
  type HttpFailure,
  isObject,
  redactSecrets,
  startProbe,
  systemErrorCode,
} from "./probeSupport";

/** Per-request time limit when the context sets none. */
const DEFAULT_REQUEST_TIMEOUT_MS = 60_000;

/** Sampling of the test request. */
const TEST_TEMPERATURE = 0.3;
/** Output limit of the test request: a one-word reply. */
const TEST_MAX_OUTPUT_TOKENS = 64;

const SYSTEM_PROMPT = "Reply with the single word: ready";
const USER_PROMPT = "Are you ready?";

/** The `requestOptions` that turns thinking off on llama.cpp. */
const LLAMA_CPP_NO_THINKING = '{"chat_template_kwargs":{"enable_thinking":false}}';

/** The answer connection values under test. */
export interface AnswerProbeValues {
  /** `provider:model`, e.g. `anthropic:claude-haiku-5-5`. */
  model: string;
  /** Server address; empty for the provider's default. */
  baseUrl: string;
  apiKey: string;
  /** A JSON object merged into the request body; empty for none. */
  requestOptions: string;
}

/** Creates the chat model from the settings, as the answer stage does. */
export type AnswerModelFactory = (
  settings: LibrarianModelSettings,
  env: NodeJS.ProcessEnv,
  options: LibrarianModelOptions,
) => Promise<BaseChatModel>;

/** What the answer test needs besides the values. */
export interface AnswerProbeContext {
  /**
   * The environment, passed to the factory only so that an `anthropic` model can
   * fall back to `ANTHROPIC_API_KEY`; the test reads nothing else from it.
   */
  env: NodeJS.ProcessEnv;
  /** Time limit of the request; defaults to 60 s. */
  requestTimeoutMs?: number;
  /** The model factory; defaults to `createLibrarianModel`. */
  createModel?: AnswerModelFactory;
}

/**
 * Tests an answer connection with the given values. Never throws for a
 * connection problem; it returns `ok: false` with findings.
 * @param values The values to test.
 * @param context The environment, the time limit and the model factory.
 * @returns Pass or fail, the time taken, and the findings.
 */
export async function answerProbe(
  values: AnswerProbeValues,
  context: AnswerProbeContext,
): Promise<ProbeResult> {
  const { findings, finish } = startProbe();
  const provider = providerOf(values.model);
  const secrets = [values.apiKey.trim()];
  if (provider === "anthropic") {
    secrets.push((context.env.ANTHROPIC_API_KEY ?? "").trim());
  }
  const createModel = context.createModel ?? createLibrarianModel;
  const capture = createFailureCapture(secrets);

  let model: BaseChatModel;
  try {
    model = await createModel(
      {
        model: values.model,
        baseUrl: values.baseUrl,
        apiKey: values.apiKey,
        temperature: TEST_TEMPERATURE,
        maxOutputTokens: TEST_MAX_OUTPUT_TOKENS,
        requestOptions: values.requestOptions,
      },
      context.env,
      { fetch: capture.fetch },
    );
  } catch (error) {
    findings.push(
      error instanceof LibrarianConfigurationError
        ? {
            level: "error",
            code: "configuration_invalid",
            message: redactSecrets(error.message, secrets),
          }
        : {
            level: "error",
            code: "configuration_invalid",
            message: "The answer model could not be created from these settings.",
          },
    );
    return finish();
  }

  const signal = AbortSignal.timeout(
    context.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS,
  );
  const started = performance.now();
  let reply: string;
  try {
    const message = await model.invoke(
      [new SystemMessage(SYSTEM_PROMPT), new HumanMessage(USER_PROMPT)],
      { signal },
    );
    reply = textOf(message.content);
  } catch (error) {
    findings.push(callFailure(error, signal.aborted, capture.lastFailure()));
    return finish();
  }
  const elapsedMs = Math.round(performance.now() - started);

  if (reply.trim() === "") {
    findings.push({
      level: "error",
      code: "empty_reply",
      message:
        provider === "openai"
          ? `The model returned an empty reply. A reasoning model may be spending its whole output on thinking; for llama.cpp, set requestOptions to ${LLAMA_CPP_NO_THINKING}.`
          : "The model returned an empty reply.",
    });
    return finish();
  }
  findings.push({
    level: "info",
    code: "replied",
    message: `The model replied in ${elapsedMs} ms.`,
  });
  return finish();
}

/** The text of a reply: a string, or the text blocks of a content array. */
function textOf(content: unknown): string {
  if (typeof content === "string") {
    return content;
  }
  if (!Array.isArray(content)) {
    return "";
  }
  return content
    .map((block) =>
      isObject(block) && block.type === "text" && typeof block.text === "string"
        ? block.text
        : "",
    )
    .join("");
}

/**
 * The finding for a failed call: the status on the thrown error (or of the last
 * failed response), and the captured provider message when its status matches.
 */
function callFailure(
  error: unknown,
  timedOut: boolean,
  failure: HttpFailure | undefined,
): ProbeFinding {
  const status = statusOf(error) ?? failure?.status;
  if (status !== undefined) {
    const detail =
      failure?.providerMessage && failure.status === status
        ? `HTTP ${status}: ${failure.providerMessage}`
        : `HTTP ${status}`;
    if (status === 401 || status === 403) {
      return {
        level: "error",
        code: "key_rejected",
        message: `The server refused the key (${detail}).`,
      };
    }
    if (status === 404) {
      return {
        level: "error",
        code: "not_found",
        message: `The server has no such model or no chat route at this address (${detail}).`,
      };
    }
    return {
      level: "error",
      code: "request_failed",
      message: `The model failed to reply (${detail}).`,
    };
  }
  if (timedOut || hasErrorNamed(error, ["TimeoutError", "APIConnectionTimeoutError"])) {
    return {
      level: "error",
      code: "timeout",
      message: "The model did not reply in time.",
    };
  }
  const code = systemErrorCode(error);
  if (code || hasErrorNamed(error, ["APIConnectionError"])) {
    return {
      level: "error",
      code: "unreachable",
      message: `Could not reach the model's server${code ? ` (${code})` : ""}.`,
    };
  }
  return {
    level: "error",
    code: "request_failed",
    message: "The request to the model failed.",
  };
}

/** The first numeric HTTP `status` in the error's cause chain. */
function statusOf(error: unknown): number | undefined {
  let current: unknown = error;
  for (let depth = 0; depth < 5 && isObject(current); depth++) {
    if (typeof current.status === "number") {
      return current.status;
    }
    current = current.cause;
  }
  return undefined;
}

/** Whether an error in the cause chain has one of the names, by name or class. */
function hasErrorNamed(error: unknown, names: readonly string[]): boolean {
  let current: unknown = error;
  for (let depth = 0; depth < 5 && isObject(current); depth++) {
    if (
      (typeof current.name === "string" && names.includes(current.name)) ||
      (current instanceof Error && names.includes(current.constructor.name))
    ) {
      return true;
    }
    current = current.cause;
  }
  return false;
}

/**
 * Helpers shared by the connection probes: reading a provider's error message
 * without exposing anything else of a response, sample texts of a given size,
 * and the system error code behind a failed connection.
 */
import type { ProbeFinding, ProbeResult } from "../types";

/** The longest provider error message a finding repeats. */
export const PROVIDER_MESSAGE_LIMIT = 300;

/** A failed HTTP response as a probe may report it. */
export interface HttpFailure {
  status: number;
  /** The provider's message, only when the body has an accepted error shape. */
  providerMessage?: string;
}

/**
 * Reads the provider's error message from a response body, only when the body
 * has one of the two accepted shapes: `{ error: { message: string } }` (OpenAI,
 * llama.cpp, Anthropic) or vLLM's flat `{ object: "error", message: string }`.
 * Nothing else of a body is ever read. A server that echoes the key in its
 * message gets it replaced by `[key]`.
 * @param body The parsed body.
 * @param secrets The keys of the request; each is removed from the message.
 * @returns The message cut to {@link PROVIDER_MESSAGE_LIMIT} characters, or undefined.
 */
export function providerErrorMessage(
  body: unknown,
  secrets: readonly string[] = [],
): string | undefined {
  if (!isObject(body)) {
    return undefined;
  }
  let message: unknown;
  if (isObject(body.error)) {
    message = body.error.message;
  } else if (body.object === "error") {
    message = body.message;
  }
  return typeof message === "string"
    ? redactSecrets(message, secrets).slice(0, PROVIDER_MESSAGE_LIMIT)
    : undefined;
}

/**
 * Replaces every occurrence of each non-empty secret with `[key]`.
 * @param text The text.
 * @param secrets The secrets to remove.
 * @returns The text without the secrets.
 */
export function redactSecrets(text: string, secrets: readonly string[]): string {
  let result = text;
  for (const secret of secrets) {
    if (secret !== "") {
      result = result.split(secret).join("[key]");
    }
  }
  return result;
}

/**
 * Wraps the platform `fetch` so that the status of the last failed response, and
 * the provider's message when the body has an accepted error shape (see
 * {@link providerErrorMessage}), can be read back. Nothing else of the body is kept.
 * @param secrets The keys of the requests; removed from any message kept.
 * @returns The wrapping `fetch`, the last failure, and a reset.
 */
export function createFailureCapture(secrets: readonly string[] = []): {
  fetch: typeof fetch;
  lastFailure: () => HttpFailure | undefined;
  reset: () => void;
} {
  let failure: HttpFailure | undefined;
  const capturing: typeof fetch = async (input, init) => {
    const response = await fetch(input, init);
    if (!response.ok) {
      failure = { status: response.status };
      try {
        const message = providerErrorMessage(
          JSON.parse(await response.clone().text()),
          secrets,
        );
        if (message !== undefined) {
          failure.providerMessage = message;
        }
      } catch {
        // Not JSON: only the status is reported.
      }
    }
    return response;
  };
  return {
    fetch: capturing,
    lastFailure: () => failure,
    reset: () => {
      failure = undefined;
    },
  };
}

/**
 * Describes a failed response for a finding: the status, and the provider's
 * message when there is one.
 * @param failure The failed response.
 * @returns E.g. `HTTP 400: input is too large`.
 */
export function describeHttpFailure(failure: HttpFailure): string {
  return failure.providerMessage
    ? `HTTP ${failure.status}: ${failure.providerMessage}`
    : `HTTP ${failure.status}`;
}

const SAMPLE_SENTENCE =
  "The server reads its settings from the configuration file, then from environment variables, and applies the command line last. ";

/**
 * Builds a documentation-like text of exactly `chars` characters.
 * @param chars The length.
 * @returns The text.
 */
export function sampleText(chars: number): string {
  const count = Math.max(0, Math.floor(chars));
  return SAMPLE_SENTENCE.repeat(Math.ceil(count / SAMPLE_SENTENCE.length)).slice(
    0,
    count,
  );
}

/**
 * Finds the system error code (such as `ECONNREFUSED`) in an error's cause chain.
 * @param error The error.
 * @returns The code, or undefined.
 */
export function systemErrorCode(error: unknown): string | undefined {
  let current: unknown = error;
  for (let depth = 0; depth < 5 && isObject(current); depth++) {
    if (typeof current.code === "string" && /^E[A-Z]+$/.test(current.code)) {
      return current.code;
    }
    current = current.cause;
  }
  return undefined;
}

/**
 * Starts timing a probe and collects its findings.
 * @returns The findings, a stopwatch for the probe, and a function that builds
 *   the result: ok unless a finding is an error.
 */
export function startProbe(): {
  findings: ProbeFinding[];
  finish: () => ProbeResult;
} {
  const started = performance.now();
  const findings: ProbeFinding[] = [];
  return {
    findings,
    finish: () => ({
      ok: !findings.some((finding) => finding.level === "error"),
      elapsedMs: Math.round(performance.now() - started),
      findings,
    }),
  };
}

/**
 * Checks for a plain object.
 * @param value Any value.
 * @returns Whether it is a non-null, non-array object.
 */
export function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

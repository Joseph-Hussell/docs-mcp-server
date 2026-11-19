/**
 * Creates the answer model from the `librarian` settings with LangChain's
 * universal initializer.
 *
 * The embedding model reads `OPENAI_API_KEY` and `OPENAI_API_BASE`, and that key
 * is often a local server's. LangChain's OpenAI chat model would fall back to
 * the same variables, so for the `openai` provider this module always passes an
 * explicit key and an explicit address: the `OPENAI_*` variables never reach the
 * answer model.
 */
import type { BaseChatModel } from "@langchain/core/language_models/chat_models";
import { initChatModel } from "langchain/chat_models/universal";
import { LibrarianConfigurationError } from "./types";

/** The key sent to an OpenAI-compatible server given a base URL but no key. */
export const PLACEHOLDER_API_KEY = "not-needed";
/** OpenAI's own address, used when `librarian.apiKey` is set without a base URL. */
export const OPENAI_DEFAULT_BASE_URL = "https://api.openai.com/v1";
/**
 * Tokens added to `maxOutputTokens` for the `anthropic` provider: current Claude
 * models think before they answer, and the thinking counts against `max_tokens`.
 */
export const ANTHROPIC_THINKING_HEADROOM_TOKENS = 6000;
/**
 * Retries of a failed model request, for every provider: an unreachable model
 * fails within seconds so the stage's pause can apply, while a transient overload
 * or rate limit is still retried.
 */
export const MAX_RETRIES = 2;

/** The model settings of the `librarian` configuration section. */
export interface LibrarianModelSettings {
  /** `provider:model`, e.g. `openai:Qwen3.6-35B-A3B-UD-Q4_K_XL`. */
  model: string;
  /** The server's address; empty for the provider's default. */
  baseUrl: string;
  /** The key; for `anthropic`, empty falls back to `ANTHROPIC_API_KEY`. */
  apiKey: string;
  /** Sampling temperature; not sent to `anthropic` models. */
  temperature: number;
  /**
   * Most tokens in a reply; `anthropic` models get
   * {@link ANTHROPIC_THINKING_HEADROOM_TOKENS} more for thinking.
   */
  maxOutputTokens: number;
  /** A JSON object merged into the request body; empty for none. */
  requestOptions: string;
}

/** Options of {@link createLibrarianModel} beyond the settings. */
export interface LibrarianModelOptions {
  /**
   * The `fetch` the provider's client sends requests with (`openai` and
   * `anthropic` only); defaults to the client's own. The connection test passes
   * one that keeps the status and the provider's message of a failed response.
   */
  fetch?: typeof fetch;
}

/**
 * Creates the answer model. Two providers are supported: `openai` (any
 * OpenAI-compatible server) and `anthropic`; other provider names are passed to
 * LangChain as given, with the key when one is set.
 * @param settings The model settings.
 * @param env The environment; only `ANTHROPIC_API_KEY` is read from it.
 * @param options The `fetch` for the provider's client.
 * @returns The chat model. Its provider package is loaded on first use.
 * @throws {LibrarianConfigurationError} When `model` is not `provider:model`, the
 *   `openai` provider has neither a base URL nor a key, the `anthropic` provider
 *   has no key, or `requestOptions` is not a JSON object.
 */
export async function createLibrarianModel(
  settings: LibrarianModelSettings,
  env: NodeJS.ProcessEnv = process.env,
  options: LibrarianModelOptions = {},
): Promise<BaseChatModel> {
  const separator = settings.model.indexOf(":");
  const provider = separator > 0 ? settings.model.slice(0, separator).trim() : "";
  const modelName = separator > 0 ? settings.model.slice(separator + 1).trim() : "";
  if (provider === "" || modelName === "") {
    throw new LibrarianConfigurationError(
      "librarian.model must have the form provider:model, e.g. openai:my-model",
    );
  }
  const requestBody = parseRequestOptions(settings.requestOptions);
  const common = { modelProvider: provider, maxRetries: MAX_RETRIES };
  const sampling = {
    temperature: settings.temperature,
    maxTokens: settings.maxOutputTokens,
  };

  if (provider === "openai") {
    const baseUrl = settings.baseUrl.trim();
    const apiKey = settings.apiKey.trim();
    if (baseUrl === "" && apiKey === "") {
      throw new LibrarianConfigurationError(
        "the openai answer model needs librarian.baseUrl or librarian.apiKey; " +
          "the OPENAI_* environment variables are not used for the answer model",
      );
    }
    return initChatModel(modelName, {
      ...common,
      ...sampling,
      apiKey: apiKey || PLACEHOLDER_API_KEY,
      configuration: {
        baseURL: baseUrl || OPENAI_DEFAULT_BASE_URL,
        ...(options.fetch ? { fetch: options.fetch } : {}),
      },
      modelKwargs: requestBody,
    });
  }

  if (provider === "anthropic") {
    const apiKey = settings.apiKey.trim() || (env.ANTHROPIC_API_KEY ?? "").trim();
    if (apiKey === "") {
      throw new LibrarianConfigurationError(
        "the anthropic answer model needs librarian.apiKey or ANTHROPIC_API_KEY",
      );
    }
    const baseUrl = settings.baseUrl.trim();
    // No temperature, top_p or top_k: current Claude models reject non-default values.
    return initChatModel(modelName, {
      ...common,
      maxTokens: settings.maxOutputTokens + ANTHROPIC_THINKING_HEADROOM_TOKENS,
      apiKey,
      ...(baseUrl ? { anthropicApiUrl: baseUrl } : {}),
      ...(options.fetch ? { clientOptions: { fetch: options.fetch } } : {}),
      invocationKwargs: requestBody,
    });
  }

  const apiKey = settings.apiKey.trim();
  return initChatModel(modelName, {
    ...common,
    ...sampling,
    ...(apiKey ? { apiKey } : {}),
  });
}

/** Reads `requestOptions`: empty for none, otherwise a JSON object. */
function parseRequestOptions(text: string): Record<string, unknown> {
  if (text.trim() === "") {
    return {};
  }
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw new LibrarianConfigurationError("librarian.requestOptions is not valid JSON");
  }
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new LibrarianConfigurationError(
      "librarian.requestOptions must be a JSON object",
    );
  }
  return value as Record<string, unknown>;
}

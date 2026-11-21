/**
 * The answer stage behind `search_docs`: builds the stage (answerer and settings)
 * from the configuration and the wrapper around `RankedSearchTool` that uses it.
 */
import fs from "node:fs";
import type { BaseChatModel } from "@langchain/core/language_models/chat_models";
import type {
  RankedSearchTool,
  StageOutcomeListener,
} from "../decision/RankedSearchTool";
import type { DecisionClient } from "../decision/types";
import { logger } from "../utils/logger";
import type { LibrarianConfig } from "./config";
import { createLibrarianModel } from "./createLibrarianModel";
import { LibrarianAnswerer } from "./LibrarianAnswerer";
import { type AnswerStage, LibrarianSearchTool } from "./LibrarianSearchTool";

export { parseAnswer, serializeAnswer } from "./answerFormat";
export type { LibrarianConfig } from "./config";
export type {
  LibrarianModelOptions,
  LibrarianModelSettings,
} from "./createLibrarianModel";
export { createLibrarianModel } from "./createLibrarianModel";
export type {
  AnswererSettings,
  AnswererTraceSettings,
  AnswerInput,
  AnswerTrace,
  AnswerTraceStatement,
} from "./LibrarianAnswerer";
export {
  LibrarianAnswerer,
  NOT_CHECKED_CAVEAT,
  newAnswerTrace,
} from "./LibrarianAnswerer";
export type {
  AnswerStage,
  LibrarianSearchOptions,
  LibrarianSearchResult,
  LibrarianSearchSettings,
} from "./LibrarianSearchTool";
export { LibrarianSearchTool } from "./LibrarianSearchTool";
export type { GateAcquireOptions, GatePriority, GateTicket } from "./ModelGate";
export { answerModelGate, GateBusyError, ModelGate } from "./ModelGate";
export { DEFAULT_LIBRARIAN_PROMPT } from "./prompt";
export type {
  LibrarianTraceOutcome,
  LibrarianTraceRecord,
  LibrarianTraceSource,
} from "./trace";
export * from "./types";

/** A configuration holding the `librarian` section, such as `AppConfig`. */
export interface LibrarianConfigSource {
  librarian: LibrarianConfig;
}

/**
 * Builds an answer stage from a configuration. Called at start and by the
 * connection registry whenever the answer or the decision connection changes.
 * The model is created on first use; a failure to create it is logged once and
 * reported by every lookup as a model that is not configured.
 * @param config The configuration, or one whose `librarian` section is the
 *   effective one.
 * @param decisionClient The current decision stage's client for the kind and
 *   statement checks, or `null`.
 * @returns The stage, or `null` when `librarian.model` is empty.
 */
export function createAnswerStage(
  config: LibrarianConfigSource,
  decisionClient: DecisionClient | null,
): AnswerStage | null {
  const settings = config.librarian;
  if (settings.model === "") {
    return null;
  }
  logger.info(
    `📚 Answer model configured: search_docs writes answers with ${settings.model}`,
  );

  let model: Promise<BaseChatModel> | undefined;
  const getModel = (): Promise<BaseChatModel> => {
    if (model === undefined) {
      model = createLibrarianModel({
        model: settings.model,
        baseUrl: settings.baseUrl,
        apiKey: settings.apiKey,
        temperature: settings.temperature,
        maxOutputTokens: settings.maxOutputTokens,
        requestOptions: settings.requestOptions,
      });
      model.catch((error: unknown) => {
        const message = error instanceof Error ? error.message : "unknown error";
        logger.warn(`⚠️  Answer model could not be created: ${message}`);
      });
    }
    return model;
  };

  return {
    answerer: new LibrarianAnswerer(getModel, decisionClient, {
      sourceChars: settings.sourceChars,
      totalChars: settings.totalChars,
      sourceAnchor: settings.sourceAnchor,
      supportThreshold: settings.supportThreshold,
      systemPrompt: readPromptFile(settings.promptFile),
    }),
    settings: {
      sourceLimit: settings.sourceLimit,
      timeoutMs: settings.timeoutMs,
      retryAfterMs: settings.retryAfterMs,
      maxConcurrency: settings.maxConcurrency,
      maxWaitMs: settings.maxWaitMs,
      traceFile: settings.traceFile,
    },
  };
}

/**
 * Wraps the ranked search with the answer stage.
 * @param rankedSearch The ranked search.
 * @param getStage Returns the current answer stage, or `null` when no answer
 *   model is configured; called once per search.
 * @param onOutcome Told whether each answer attempt worked; see {@link LibrarianSearchTool}.
 * @returns The wrapper the `search_docs` tool calls.
 */
export function createLibrarianSearch(
  rankedSearch: RankedSearchTool,
  getStage: () => AnswerStage | null,
  onOutcome?: StageOutcomeListener<AnswerStage>,
): LibrarianSearchTool {
  return new LibrarianSearchTool(rankedSearch, getStage, onOutcome);
}

/** The text of `promptFile`; `undefined` (the built-in prompt) when empty or unreadable. */
function readPromptFile(promptFile: string): string | undefined {
  if (promptFile === "") {
    return undefined;
  }
  try {
    const text = fs.readFileSync(promptFile, "utf8");
    logger.debug(`Answer stage prompt read from ${promptFile}`);
    return text;
  } catch {
    logger.warn(
      `⚠️  librarian.promptFile ${promptFile} could not be read; using the built-in prompt`,
    );
    return undefined;
  }
}

/**
 * One line of context per stored chunk, written by the answer model in the
 * background and placed in the chunk's embedding input: the prompt and the
 * reply parser, the pass over a library version, the queue of versions and
 * the `chunkContext` section.
 */
import type { BaseChatModel } from "@langchain/core/language_models/chat_models";
import { getConnectionRegistry } from "../connections";
import type { EventBusService } from "../events/EventBusService";
import type { LibrarianConfig } from "../librarian/config";
import {
  createLibrarianModel,
  type LibrarianModelSettings,
} from "../librarian/createLibrarianModel";
import { answerModelGate } from "../librarian/ModelGate";
import type { IDocumentManagement } from "../store/trpc/interfaces";
import { logger } from "../utils/logger";
import {
  ChunkContextPass,
  type ContextLine,
  type ContextPage,
  contextModelSettings,
} from "./ChunkContextPass";
import { type ChunkContextCounter, ChunkContextWriter } from "./ChunkContextWriter";
import type { ChunkContextConfig } from "./config";

export type {
  ChunkContextPassDeps,
  ChunkContextPassResult,
  ContextLine,
  ContextPage,
  ContextStore,
} from "./ChunkContextPass";
export { ChunkContextPass, contextModelSettings } from "./ChunkContextPass";
export type { ChunkContextCounter, ChunkContextWriterDeps } from "./ChunkContextWriter";
export { ChunkContextWriter } from "./ChunkContextWriter";
export type { ChunkContextConfig } from "./config";
export { CHUNK_CONTEXT_DEFAULT_CONFIG, chunkContextConfigSchema } from "./config";
export type { ContextChunk, ContextWindow } from "./prompt";
export {
  CONTEXT_SYSTEM_PROMPT,
  contextPrompt,
  parseContextLines,
  windowsOfPage,
} from "./prompt";

/** A configuration holding the `chunkContext` and `librarian` sections, such as `AppConfig`. */
export interface ChunkContextConfigSource {
  chunkContext: ChunkContextConfig;
  librarian: LibrarianConfig;
}

/** The store methods of the pass, as `DocumentManagementService` has them. */
export interface ChunkContextDocService extends ChunkContextCounter {
  /**
   * Reads the chunks of a version that have no line and are not marked as tried.
   * @param library The library.
   * @param version The version; `""` for the unversioned one.
   * @returns The pages with such chunks.
   */
  findChunksWithoutContext(library: string, version: string): Promise<ContextPage[]>;
  /**
   * Writes the lines of chunks of one page and embeds the chunks again.
   * @param library The library.
   * @param version The version; `""` for the unversioned one.
   * @param page The page's title and URL.
   * @param lines The chunks with their lines.
   * @returns The rows given a non-empty line.
   */
  writeChunkContexts(
    library: string,
    version: string,
    page: { title: string; url: string },
    lines: ContextLine[],
  ): Promise<number>;
}

/**
 * Whether a document service has the store methods of the pass: a local
 * `DocumentManagementService` has them, the client of a remote worker does not.
 * @param docService The document service.
 * @returns Whether it has them.
 */
export function hasChunkContextStore<T extends object>(
  docService: T,
): docService is T & ChunkContextDocService {
  const candidate = docService as Partial<ChunkContextDocService>;
  return (
    typeof candidate.findChunksWithoutContext === "function" &&
    typeof candidate.writeChunkContexts === "function" &&
    typeof candidate.countChunkContexts === "function"
  );
}

/**
 * The answer connection's effective `librarian` section: the connection
 * registry's when the process has one (so a change on the Models page
 * applies), otherwise the loaded one.
 * @param config A configuration holding the `librarian` section.
 * @returns The section; an empty `model` means no answer model is configured.
 */
export function effectiveAnswerSettings(config: {
  librarian: LibrarianConfig;
}): LibrarianConfig {
  return getConnectionRegistry()?.answerSettings() ?? config.librarian;
}

/**
 * Builds the source of the context-line model: the answer model created from
 * the current answer settings with {@link contextModelSettings}, created again
 * when those settings change. A model that cannot be created is logged once
 * per settings and given as `null`.
 * @param answerSettings The current answer settings.
 * @param maxOutputTokens `chunkContext.maxOutputTokens`.
 * @param create Creates a model; `createLibrarianModel` by default.
 * @returns The source; it gives `null` when no answer model is configured.
 */
export function createContextModel(
  answerSettings: () => LibrarianModelSettings,
  maxOutputTokens: number,
  create: (settings: LibrarianModelSettings) => Promise<BaseChatModel> = (settings) =>
    createLibrarianModel(settings),
): () => Promise<BaseChatModel | null> {
  let key: string | undefined;
  let model: Promise<BaseChatModel | null> = Promise.resolve(null);
  return () => {
    const answer = answerSettings();
    if (answer.model === "") {
      key = undefined;
      return Promise.resolve(null);
    }
    const settings = contextModelSettings(answer, maxOutputTokens);
    const next = JSON.stringify(settings);
    if (next !== key) {
      key = next;
      model = create(settings).catch((error: unknown) => {
        const message = error instanceof Error ? error.message : String(error);
        logger.warn(
          `⚠️  Context lines: the answer model could not be created: ${message.replace(/https?:\/\/\S+/g, "<address>")}`,
        );
        return null;
      });
    }
    return model;
  };
}

/**
 * Starts the writer of context lines of a server that runs indexing jobs and
 * is not read-only. It is not started when `chunkContext.maxConcurrency` is 0,
 * when vector search is off (a line would have no effect), or when the
 * document service is not a local one. It runs whether or not an answer model
 * is configured now, and writes lines only while one is.
 * @param config The configuration holding the `chunkContext` and `librarian` sections.
 * @param deps The document service, the event bus of the process's jobs, and
 *   whether this server may write (it runs jobs itself and is not read-only).
 * @returns The started writer, or `null` when none is started.
 */
export function startChunkContextWriter(
  config: ChunkContextConfigSource,
  deps: { docService: IDocumentManagement; eventBus: EventBusService; enabled: boolean },
): ChunkContextWriter | null {
  const settings = config.chunkContext;
  if (!deps.enabled || settings.maxConcurrency <= 0) {
    return null;
  }
  const docService = deps.docService;
  if (docService.getActiveEmbeddingConfig() === null) {
    logger.debug("Vector search is off: no context lines are written");
    return null;
  }
  if (!hasChunkContextStore(docService)) {
    logger.debug("The document service is not local: no context lines are written");
    return null;
  }
  const answer = () => effectiveAnswerSettings(config);
  const pass = new ChunkContextPass({
    store: {
      pagesWithoutContext: (library, version) =>
        docService.findChunksWithoutContext(library, version),
      writeContexts: (library, version, page, lines) =>
        docService.writeChunkContexts(library, version, page, lines),
    },
    model: createContextModel(answer, settings.maxOutputTokens),
    settings,
    // Context-line requests wait behind written answers on the same model.
    gate: answerModelGate,
    capacity: () => answer().maxConcurrency,
  });
  const writer = new ChunkContextWriter({
    pass,
    docService,
    eventBus: deps.eventBus,
    settings,
    hasModel: () => answer().model !== "",
  });
  writer.start();
  if (answer().model !== "") {
    logger.info(
      `🧩 Context lines: chunks of indexed libraries get a line of context from the answer model, ${settings.maxConcurrency} requests at a time`,
    );
  }
  return writer;
}

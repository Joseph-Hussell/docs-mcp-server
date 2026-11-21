/**
 * One pass over a library version: reads the chunks without a line of
 * context, sends each window of each page to the answer model with at most
 * `maxConcurrency` requests in flight, and writes each window's lines as soon
 * as its reply arrives. A failed or late request leaves its chunks without a
 * line and pauses its worker for `retryAfterMs`; the next pass of the version
 * sends them again. A chunk the model leaves without a line after two replies
 * is marked as tried. With a gate, each request first takes a place in the
 * answer model's line, behind waiting answers.
 */
import type { BaseChatModel } from "@langchain/core/language_models/chat_models";
import { HumanMessage, SystemMessage } from "@langchain/core/messages";
import type { LibrarianModelSettings } from "../librarian/createLibrarianModel";
import type { GateTicket, ModelGate } from "../librarian/ModelGate";
import { logger } from "../utils/logger";
import type { ChunkContextConfig } from "./config";
import {
  CONTEXT_SYSTEM_PROMPT,
  type ContextChunk,
  type ContextWindow,
  contextPrompt,
  parseContextLines,
  windowsOfPage,
} from "./prompt";

/** A page with the chunks that have no line of context, in page order. */
export interface ContextPage {
  /** The page's title. */
  title: string;
  /** The page's URL. */
  url: string;
  /** The chunks without a line. */
  chunks: ContextChunk[];
}

/** A chunk with the line to write; `""` marks it as tried. */
export interface ContextLine extends ContextChunk {
  /** The line. */
  context: string;
}

/** Where the pass reads chunks and writes lines, such as the document service. */
export interface ContextStore {
  /**
   * Reads the chunks of a version that have no line and are not marked as tried.
   * @param library The library.
   * @param version The version; `""` for the unversioned one.
   * @returns The pages with such chunks.
   */
  pagesWithoutContext(library: string, version: string): Promise<ContextPage[]>;
  /**
   * Writes the lines of chunks of one page and embeds the chunks again.
   * @param library The library.
   * @param version The version; `""` for the unversioned one.
   * @param page The page's title and URL.
   * @param lines The chunks with their lines.
   * @returns The rows given a non-empty line.
   */
  writeContexts(
    library: string,
    version: string,
    page: { title: string; url: string },
    lines: ContextLine[],
  ): Promise<number>;
}

/** What a pass needs. */
export interface ChunkContextPassDeps {
  /** Reads chunks and writes lines. */
  store: ContextStore;
  /** The current answer model, or `null` when none is configured. */
  model: () => Promise<BaseChatModel | null>;
  /** The `chunkContext` section. */
  settings: ChunkContextConfig;
  /** Waits; a timer that does not keep the process alive by default. */
  sleep?: (ms: number) => Promise<void>;
  /**
   * The answer model's line; each request takes a place with priority
   * `background`. Without it the requests do not wait in a line.
   */
  gate?: ModelGate;
  /**
   * The line's current capacity (`librarian.maxConcurrency`); without it,
   * `chunkContext.maxConcurrency`.
   */
  capacity?: () => number;
}

/** What one pass did. */
export interface ChunkContextPassResult {
  /** Windows taken up. */
  windows: number;
  /** Chunks given a line. */
  written: number;
  /** Chunks marked as tried. */
  tried: number;
  /** Windows whose request or write failed. */
  failed: number;
}

/** Windows that fail one after another before a pass stops. */
const FAILURES_BEFORE_STOP = 3;

/** A request that missed `chunkContext.timeoutMs`. */
class ContextRequestTimeoutError extends Error {
  constructor(timeoutMs: number) {
    super(`no reply within ${timeoutMs} ms`);
    this.name = "TimeoutError";
  }
}

/**
 * The model settings of the context lines: the answer connection's model,
 * address, key, temperature and request options, with the pass's own
 * `maxOutputTokens`. The request options are used unchanged, so a model's own
 * thinking default applies; an explicit "thinking disabled" is rejected by
 * several current Claude models. `librarian.requestOptions` is where an
 * operator changes thinking or effort, for answers and context lines alike.
 * @param answer The answer connection's settings.
 * @param maxOutputTokens `chunkContext.maxOutputTokens`.
 * @returns The settings to create the model with.
 */
export function contextModelSettings(
  answer: LibrarianModelSettings,
  maxOutputTokens: number,
): LibrarianModelSettings {
  return {
    model: answer.model,
    baseUrl: answer.baseUrl,
    apiKey: answer.apiKey,
    temperature: answer.temperature,
    maxOutputTokens,
    requestOptions: answer.requestOptions,
  };
}

/** Writes the lines of context of one library version at a time. */
export class ChunkContextPass {
  private readonly deps: ChunkContextPassDeps;
  private readonly sleep: (ms: number) => Promise<void>;

  /**
   * @param deps The store, the answer model, the `chunkContext` section, the
   *   wait used for the pause after a failure, and optionally the answer
   *   model's line with its capacity.
   */
  constructor(deps: ChunkContextPassDeps) {
    this.deps = deps;
    this.sleep = deps.sleep ?? unrefSleep;
  }

  /**
   * Writes a line for every chunk of a version that has none. Without an
   * answer model the pass ends without a request. The signal stops it between
   * windows and aborts the requests in flight; lines already written stay.
   * @param library The library.
   * @param version The version; `""` for the unversioned one.
   * @param signal Stops the pass.
   * @returns What the pass did.
   */
  async run(
    library: string,
    version: string,
    signal: AbortSignal,
  ): Promise<ChunkContextPassResult> {
    const result: ChunkContextPassResult = {
      windows: 0,
      written: 0,
      tried: 0,
      failed: 0,
    };
    const label = `${library}@${version || "latest"}`;
    if (signal.aborted) return result;
    const model = await this.deps.model();
    if (model === null) {
      logger.debug(`No answer model: no context lines for ${label}`);
      return result;
    }
    const pages = await this.deps.store.pagesWithoutContext(library, version);
    const work = pages.flatMap((page) =>
      windowsOfPage(library, page).map((window) => ({ page, window })),
    );
    let next = 0;
    // Windows that failed one after another; a window that succeeds resets it.
    let failedInARow = 0;
    let gaveUp = false;
    const worker = async (): Promise<void> => {
      while (!signal.aborted && !gaveUp && next < work.length) {
        const item = work[next++];
        result.windows++;
        const ok = await this.runWindow(
          model,
          library,
          version,
          item.page,
          item.window,
          signal,
          result,
        );
        failedInARow = ok ? 0 : failedInARow + 1;
        if (failedInARow >= FAILURES_BEFORE_STOP && !gaveUp) {
          // A model that is down would otherwise fail every remaining window,
          // one pause each. The chunks keep no line and the next pass of the
          // version (after an index or refresh run, or a restart) tries again.
          gaveUp = true;
          logger.warn(
            `⚠️  Context lines for ${label} stopped after ${FAILURES_BEFORE_STOP} failed windows in a row; the next index, refresh or restart tries again`,
          );
        }
      }
    };
    const width = Math.max(1, Math.min(this.deps.settings.maxConcurrency, work.length));
    await Promise.all(Array.from({ length: width }, worker));
    if (result.windows > 0) {
      logger.info(
        `🧩 Context lines for ${label}: ${result.written} written, ${result.failed} windows failed`,
      );
    }
    return result;
  }

  /**
   * Asks for one window's lines (twice when the reply misses some) and writes them.
   * @returns `false` when a request or the write failed.
   */
  private async runWindow(
    model: BaseChatModel,
    library: string,
    version: string,
    page: ContextPage,
    window: ContextWindow,
    signal: AbortSignal,
    result: ChunkContextPassResult,
  ): Promise<boolean> {
    const count = window.chunks.length;
    let lines = new Map<number, string>();
    let answered = 0;
    let failure: unknown;
    for (let attempt = 0; attempt < 2 && lines.size < count; attempt++) {
      if (signal.aborted) break;
      try {
        const parsed = parseContextLines(await this.ask(model, window, signal), count);
        answered++;
        if (parsed.size > lines.size) lines = parsed;
      } catch (error) {
        if (!signal.aborted) failure = error;
        break;
      }
    }
    // Only a chunk the model left out of two replies is marked as tried.
    const settled = lines.size === count || answered === 2;
    const toWrite: ContextLine[] = [];
    window.chunks.forEach((chunk, index) => {
      const line = lines.get(index + 1);
      if (line !== undefined) toWrite.push({ ...chunk, context: line });
      else if (settled) toWrite.push({ ...chunk, context: "" });
    });
    if (toWrite.length > 0) {
      try {
        // Awaited first: `+= await` would read the count before another worker adds to it.
        const rows = await this.deps.store.writeContexts(
          library,
          version,
          { title: page.title, url: page.url },
          toWrite,
        );
        result.written += rows;
        result.tried += toWrite.filter((line) => line.context === "").length;
      } catch (error) {
        failure ??= error;
      }
    }
    if (failure !== undefined) {
      result.failed++;
      logger.warn(
        `⚠️  Context lines for ${window.url} failed (${describeError(failure)}); pausing ${this.deps.settings.retryAfterMs} ms`,
      );
      if (!signal.aborted) await this.sleep(this.deps.settings.retryAfterMs);
      return false;
    }
    return true;
  }

  /**
   * Sends one window and returns the reply's text; rejects on failure, deadline
   * or abort. With a gate it first waits for a place, as long as it takes; the
   * deadline starts once the place is given and the place is released when the
   * request settles.
   */
  private async ask(
    model: BaseChatModel,
    window: ContextWindow,
    signal: AbortSignal,
  ): Promise<string> {
    const { gate } = this.deps;
    if (gate === undefined) {
      return this.send(model, window, signal);
    }
    const capacity = this.deps.capacity?.() ?? this.deps.settings.maxConcurrency;
    const ticket: GateTicket = await gate.acquire({
      priority: "background",
      capacity,
      signal,
    });
    try {
      return await this.send(model, window, signal);
    } finally {
      ticket.release();
    }
  }

  /** Sends one window under the request deadline and returns the reply's text. */
  private async send(
    model: BaseChatModel,
    window: ContextWindow,
    signal: AbortSignal,
  ): Promise<string> {
    const controller = new AbortController();
    const forward = () => controller.abort(signal.reason);
    signal.addEventListener("abort", forward, { once: true });
    const timeoutMs = this.deps.settings.timeoutMs;
    const timer = setTimeout(
      () => controller.abort(new ContextRequestTimeoutError(timeoutMs)),
      timeoutMs,
    );
    const stopped = new Promise<never>((_, reject) => {
      controller.signal.addEventListener(
        "abort",
        () => reject(controller.signal.reason),
        {
          once: true,
        },
      );
    });
    try {
      const reply = await Promise.race([
        model.invoke(
          [
            new SystemMessage(CONTEXT_SYSTEM_PROMPT),
            new HumanMessage(contextPrompt(window)),
          ],
          { signal: controller.signal },
        ),
        stopped,
      ]);
      return textOf(reply.content);
    } finally {
      clearTimeout(timer);
      signal.removeEventListener("abort", forward);
    }
  }
}

/** A reply's text: the content as a string, or its text blocks joined. */
function textOf(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .map((block: unknown) => {
      if (typeof block !== "object" || block === null) return "";
      const { type, text } = block as { type?: unknown; text?: unknown };
      return type === "text" && typeof text === "string" ? text : "";
    })
    .join("");
}

/**
 * An error's kind, status and message, without any address: `https?://…` in
 * the message is replaced and the message is cut to 160 characters.
 */
function describeError(error: unknown): string {
  const name = error instanceof Error ? error.name : "error";
  const { cause, status } = (
    typeof error === "object" && error !== null ? error : {}
  ) as {
    cause?: { code?: unknown };
    status?: unknown;
  };
  const code = typeof cause?.code === "string" ? cause.code : undefined;
  const kind = [name, code, typeof status === "number" ? String(status) : undefined]
    .filter((part) => part !== undefined)
    .join(" ");
  const message = error instanceof Error ? error.message : String(error);
  const text = message.replace(/https?:\/\/\S+/g, "<address>").slice(0, 160);
  return text === "" ? kind : `${kind}: ${text}`;
}

/** Waits without keeping the process alive. */
function unrefSleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms).unref();
  });
}

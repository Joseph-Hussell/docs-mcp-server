/**
 * Keeps a queue of library versions whose chunks need lines of context and
 * runs one pass at a time, in queue order. A version is queued when an index
 * or refresh job of it completes, and every completed version with chunks
 * neither written nor tried is queued once, `startupDelayMinutes` after the
 * writer starts. Nothing is queued while no answer model is configured.
 */
import type { EventBusService } from "../events/EventBusService";
import { EventType } from "../events/types";
import { PipelineJobStatus } from "../pipeline/types";
import type { IDocumentManagement } from "../store/trpc/interfaces";
import {
  normalizeLibraryName,
  normalizeVersionLabel,
  VersionStatus,
} from "../store/types";
import { logger } from "../utils/logger";
import type { ChunkContextPass } from "./ChunkContextPass";
import type { ChunkContextConfig } from "./config";

const MINUTE_MS = 60 * 1000;

/** Counts the chunks of a version, such as the document service. */
export interface ChunkContextCounter {
  /**
   * Counts the chunks of a version.
   * @param library The library.
   * @param version The version; `""` for the unversioned one.
   * @returns All chunks, those with a line, and those neither written nor tried.
   */
  countChunkContexts(
    library: string,
    version: string,
  ): Promise<{ chunks: number; withContext: number; untried: number }>;
}

/** What the writer needs. */
export interface ChunkContextWriterDeps {
  /** Runs the pass of one version. */
  pass: Pick<ChunkContextPass, "run">;
  /** Lists the versions and counts their chunks for the startup scan. */
  docService: Pick<IDocumentManagement, "listLibraries"> & ChunkContextCounter;
  /** Tells the writer when a job completes. */
  eventBus: Pick<EventBusService, "on">;
  /** The `chunkContext` section. */
  settings: ChunkContextConfig;
  /** Whether an answer model is configured now. */
  hasModel: () => boolean;
}

/** A queued library version. */
interface QueuedVersion {
  library: string;
  version: string;
}

/** Queues library versions and writes their lines of context, one at a time. */
export class ChunkContextWriter {
  private readonly deps: ChunkContextWriterDeps;
  private readonly queue: QueuedVersion[] = [];
  private unsubscribe: (() => void) | undefined;
  private timer: NodeJS.Timeout | undefined;
  private controller = new AbortController();
  private draining: Promise<void> | undefined;
  private started = false;

  /**
   * @param deps The pass, the document service, the event bus, the
   *   `chunkContext` section and whether an answer model is configured.
   */
  constructor(deps: ChunkContextWriterDeps) {
    this.deps = deps;
  }

  /**
   * Subscribes to job status changes and arms the startup scan. The timer
   * never keeps the process alive. A second call does nothing.
   */
  start(): void {
    if (this.started) return;
    this.started = true;
    this.controller = new AbortController();
    this.unsubscribe = this.deps.eventBus.on(EventType.JOB_STATUS_CHANGE, (job) => {
      if (job.status === PipelineJobStatus.COMPLETED) {
        this.enqueue(job.library, job.version ?? "");
      }
    });
    this.timer = setTimeout(() => {
      this.timer = undefined;
      void this.scan();
    }, this.deps.settings.startupDelayMinutes * MINUTE_MS);
    this.timer.unref();
  }

  /** Unsubscribes, clears the timer and the queue, and aborts the running pass. */
  stop(): void {
    this.started = false;
    this.unsubscribe?.();
    this.unsubscribe = undefined;
    if (this.timer !== undefined) {
      clearTimeout(this.timer);
      this.timer = undefined;
    }
    this.queue.length = 0;
    this.controller.abort();
  }

  /**
   * Queues a version unless it is already waiting, and starts the passes
   * when none runs. Does nothing while the writer is stopped or no answer
   * model is configured.
   * @param library The library.
   * @param version The version; `""` for the unversioned one.
   */
  enqueue(library: string, version: string): void {
    if (!this.started || !this.deps.hasModel()) return;
    const key = keyOf(library, version);
    if (this.queue.some((queued) => keyOf(queued.library, queued.version) === key)) {
      return;
    }
    this.queue.push({ library, version });
    this.kick();
  }

  /** Starts the passes when none runs; a version queued as they end starts them again. */
  private kick(): void {
    if (this.draining !== undefined) return;
    this.draining = this.drain().finally(() => {
      this.draining = undefined;
      if (this.started && this.queue.length > 0) this.kick();
    });
  }

  /** Runs the queued passes, one at a time, until the queue is empty or the writer stops. */
  private async drain(): Promise<void> {
    for (let next = this.queue.shift(); next !== undefined; next = this.queue.shift()) {
      const signal = this.controller.signal;
      if (signal.aborted) return;
      try {
        await this.deps.pass.run(next.library, next.version, signal);
      } catch (error) {
        logger.warn(
          `⚠️  Context lines for ${next.library}@${next.version || "latest"} stopped: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }
  }

  /** Queues every completed version with chunks neither written nor tried. */
  private async scan(): Promise<void> {
    if (!this.deps.hasModel()) {
      logger.debug("No answer model: no startup scan for context lines");
      return;
    }
    try {
      for (const { library, versions } of await this.deps.docService.listLibraries()) {
        for (const summary of versions) {
          if (!this.started) return;
          if (summary.status !== VersionStatus.COMPLETED) continue;
          const version = summary.ref.version;
          const { untried } = await this.deps.docService.countChunkContexts(
            library,
            version,
          );
          if (untried > 0) this.enqueue(library, version);
        }
      }
    } catch (error) {
      logger.warn(
        `⚠️  Context lines could not look for versions without lines: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
}

/** The key of a library version, matched as library names and versions match elsewhere. */
function keyOf(library: string, version: string): string {
  return `${normalizeLibraryName(library)}\u0000${normalizeVersionLabel(version)}`;
}

/**
 * Refreshes indexed library versions on an interval, without a request. Each
 * tick starts at most one refresh, only while no job is queued or running,
 * and picks the due version that was checked longest ago. A version is due
 * when its last completed check is older than `intervalHours` and its last
 * attempt is older than `retryHours` (or the interval, when that is shorter).
 */
import type { IndexReportFiles } from "../pageChecks/IndexReportFiles";
import type { IPipeline } from "../pipeline/trpc/interfaces";
import { PipelineJobStatus } from "../pipeline/types";
import type { IDocumentManagement } from "../store/trpc/interfaces";
import {
  normalizeLibraryName,
  normalizeVersionLabel,
  VersionStatus,
} from "../store/types";
import { logger } from "../utils/logger";
import type { RefreshConfig } from "./config";
import { freshnessOf } from "./freshness";

const MINUTE_MS = 60 * 1000;
const HOUR_MS = 60 * MINUTE_MS;

/** Job states during which no scheduled refresh starts. */
const BUSY = new Set<PipelineJobStatus>([
  PipelineJobStatus.QUEUED,
  PipelineJobStatus.RUNNING,
  PipelineJobStatus.CANCELLING,
]);

/** What the scheduler reads and starts refreshes with. */
export interface RefreshSchedulerDeps {
  /** Lists the jobs and starts refreshes. */
  pipeline: Pick<IPipeline, "getJobs" | "enqueueRefreshJob">;
  /** Lists the library versions. */
  docService: Pick<IDocumentManagement, "listLibraries">;
  /** Reads the report files, which hold when each version was last checked. */
  reports: Pick<IndexReportFiles, "read">;
  /** The `refresh` section. */
  settings: RefreshConfig;
  /** The clock; the system clock by default. */
  now?: () => Date;
}

/** A library version the scheduler may refresh. */
interface Candidate {
  library: string;
  version: string;
  /** When the version was last checked, in milliseconds; `null` when unknown. */
  checkedAt: number | null;
  /** When the version was last attempted, in milliseconds; `null` when unknown. */
  lastAttempt: number | null;
}

/** Starts the refresh of one due library version per tick. */
export class RefreshScheduler {
  private readonly deps: RefreshSchedulerDeps;
  private readonly now: () => Date;
  /** When this scheduler last started a refresh of each version, by normalized key. */
  private readonly attempts = new Map<string, number>();
  private timer: NodeJS.Timeout | undefined;
  private running = false;
  private stopped = false;

  /**
   * @param deps The pipeline, the document service, the report files, the
   *   `refresh` section and the clock.
   */
  constructor(deps: RefreshSchedulerDeps) {
    this.deps = deps;
    this.now = deps.now ?? (() => new Date());
  }

  /**
   * Arms the first tick after `startupDelayMinutes`, then one every
   * `tickMinutes`. Does nothing when `intervalHours` is 0. The timers never
   * keep the process alive.
   */
  start(): void {
    if (this.deps.settings.intervalHours <= 0 || this.timer !== undefined) {
      return;
    }
    this.stopped = false;
    this.arm(this.deps.settings.startupDelayMinutes * MINUTE_MS);
  }

  /** Clears the timer; a tick already running finishes. */
  stop(): void {
    this.stopped = true;
    if (this.timer !== undefined) {
      clearTimeout(this.timer);
      this.timer = undefined;
    }
  }

  /**
   * Starts the refresh of the due version checked longest ago, when no job is
   * queued, running or cancelling. A tick that is still running when another
   * is asked for does not run twice. Never throws.
   * @returns The id of the job it started, or `null`.
   */
  async tick(): Promise<string | null> {
    if (this.running) {
      logger.debug("Scheduled refresh: the previous tick is still running");
      return null;
    }
    this.running = true;
    try {
      return await this.startDueRefresh();
    } catch (error) {
      logger.warn(
        `⚠️  Scheduled refresh could not look for due versions: ${String(error)}`,
      );
      return null;
    } finally {
      this.running = false;
    }
  }

  /** Arms the next tick. */
  private arm(delayMs: number): void {
    this.timer = setTimeout(() => {
      this.timer = undefined;
      void this.tick().finally(() => {
        if (!this.stopped) {
          this.arm(this.deps.settings.tickMinutes * MINUTE_MS);
        }
      });
    }, delayMs);
    this.timer.unref();
  }

  /** One tick's work; errors of the lookups propagate to `tick`. */
  private async startDueRefresh(): Promise<string | null> {
    const jobs = await this.deps.pipeline.getJobs();
    if (jobs.some((job) => BUSY.has(job.status))) {
      logger.debug("Scheduled refresh: a job is queued or running");
      return null;
    }
    const now = this.now().getTime();
    const due = (await this.candidates())
      .filter((candidate) => this.isDue(candidate, now))
      .sort((a, b) => (a.checkedAt ?? -Infinity) - (b.checkedAt ?? -Infinity));
    const next = due[0];
    if (next === undefined) {
      logger.debug("Scheduled refresh: no version is due");
      return null;
    }
    this.attempts.set(keyOf(next.library, next.version), now);
    const label = `${next.library}@${next.version || "latest"}`;
    try {
      const jobId = await this.deps.pipeline.enqueueRefreshJob(
        next.library,
        next.version,
      );
      logger.info(
        `🔄 Scheduled refresh of ${label}: last checked ${next.checkedAt === null ? "never" : new Date(next.checkedAt).toISOString().slice(0, 10)}`,
      );
      return jobId;
    } catch (error) {
      logger.warn(`⚠️  Scheduled refresh of ${label} could not start: ${String(error)}`);
      return null;
    }
  }

  /** The completed versions indexed from an http or https URL, with their times. */
  private async candidates(): Promise<Candidate[]> {
    const libraries = await this.deps.docService.listLibraries();
    const candidates: Candidate[] = [];
    for (const { library, versions } of libraries) {
      for (const summary of versions) {
        if (summary.status !== VersionStatus.COMPLETED || !isWebUrl(summary.sourceUrl)) {
          continue;
        }
        const version = summary.ref.version;
        const file = this.deps.reports.read(library, version);
        const checked = freshnessOf(file).checkedAt ?? summary.indexedAt ?? undefined;
        const runEnds = [file?.index?.finishedAt, file?.refresh?.finishedAt].map(timeOf);
        const ownAttempt = this.attempts.get(keyOf(library, version)) ?? null;
        candidates.push({
          library,
          version,
          checkedAt: timeOf(checked),
          lastAttempt: latest([...runEnds, ownAttempt]),
        });
      }
    }
    return candidates;
  }

  /** Whether a version's last check and last attempt are old enough. */
  private isDue(candidate: Candidate, now: number): boolean {
    const { intervalHours, retryHours } = this.deps.settings;
    const intervalMs = intervalHours * HOUR_MS;
    const retryMs = Math.min(retryHours, intervalHours) * HOUR_MS;
    const checkedOld =
      candidate.checkedAt === null || now - candidate.checkedAt >= intervalMs;
    const attemptOld =
      candidate.lastAttempt === null || now - candidate.lastAttempt >= retryMs;
    return checkedOld && attemptOld;
  }
}

/** The key of a library version, matched as library names and versions match elsewhere. */
function keyOf(library: string, version: string): string {
  return `${normalizeLibraryName(library)}\u0000${normalizeVersionLabel(version)}`;
}

/** Whether a source URL is an http or https URL. */
function isWebUrl(url: string | null | undefined): boolean {
  if (!url) return false;
  try {
    const { protocol } = new URL(url);
    return protocol === "http:" || protocol === "https:";
  } catch {
    return false;
  }
}

/** A time in milliseconds; `null` when missing or unreadable. */
function timeOf(value: string | null | undefined): number | null {
  if (value === null || value === undefined) return null;
  const time = Date.parse(value);
  return Number.isNaN(time) ? null : time;
}

/** The latest of some times; `null` when none is known. */
function latest(times: (number | null)[]): number | null {
  const known = times.filter((time): time is number => time !== null);
  return known.length === 0 ? null : Math.max(...known);
}

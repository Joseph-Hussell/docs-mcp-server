/**
 * Tests for the scheduled refresh with a fake pipeline, document service and
 * report files, and a fake clock.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import type { IndexReportFile, RunReport } from "../pageChecks/IndexReport";
import { type PipelineJob, PipelineJobStatus } from "../pipeline/types";
import type { LibrarySummary, VersionSummary } from "../store/types";
import { VersionStatus } from "../store/types";
import { REFRESH_DEFAULT_CONFIG, type RefreshConfig } from "./config";
import { RefreshScheduler } from "./RefreshScheduler";

const NOW = new Date("2026-11-19T12:00:00Z");
const DAY_MS = 24 * 60 * 60 * 1000;

/** An ISO time `days` days before NOW. */
const daysAgo = (days: number) => new Date(NOW.getTime() - days * DAY_MS).toISOString();

/** A completed web version of `library` indexed `indexedDaysAgo` days ago. */
function version(
  library: string,
  overrides: Partial<VersionSummary> = {},
  indexedDaysAgo: number | null = 30,
): LibrarySummary {
  return {
    library,
    versions: [
      {
        id: 1,
        ref: { library, version: "" },
        status: VersionStatus.COMPLETED,
        counts: { documents: 10, uniqueUrls: 5 },
        indexedAt: indexedDaysAgo === null ? null : daysAgo(indexedDaysAgo),
        sourceUrl: `https://${library}.example.com/docs`,
        ...overrides,
      },
    ],
  };
}

/** A report whose run of `kind` ended `days` days ago with `status`. */
function reportOf(
  kind: "index" | "refresh",
  status: RunReport["status"],
  days: number,
): IndexReportFile {
  const run = {
    kind,
    status,
    finishedAt: daysAgo(days),
  } as unknown as RunReport;
  return { [kind]: run };
}

/** A scheduler over the fakes given; `reports` maps a library to its file. */
function schedulerWith(
  options: {
    libraries?: LibrarySummary[];
    jobs?: PipelineJobStatus[];
    reports?: Record<string, IndexReportFile>;
    settings?: Partial<RefreshConfig>;
    now?: () => Date;
  } = {},
) {
  const getJobs = vi.fn(async () =>
    (options.jobs ?? []).map((status) => ({ status }) as PipelineJob),
  );
  let next = 0;
  const enqueueRefreshJob = vi.fn(
    async (_library: string, _version?: string | null) => `job-${++next}`,
  );
  const listLibraries = vi.fn(async () => options.libraries ?? []);
  const read = vi.fn(
    (library: string, _version: string) => options.reports?.[library] ?? null,
  );
  const scheduler = new RefreshScheduler({
    pipeline: { getJobs, enqueueRefreshJob },
    docService: { listLibraries },
    reports: { read },
    settings: { ...REFRESH_DEFAULT_CONFIG, ...options.settings },
    now: options.now ?? (() => NOW),
  });
  return { scheduler, getJobs, enqueueRefreshJob, listLibraries };
}

afterEach(() => {
  vi.useRealTimers();
});

describe("RefreshScheduler.tick", () => {
  it("refreshes a due version", async () => {
    const { scheduler, enqueueRefreshJob } = schedulerWith({
      libraries: [version("neon")],
      reports: { neon: reportOf("refresh", "completed", 8) },
    });

    expect(await scheduler.tick()).toBe("job-1");
    expect(enqueueRefreshJob).toHaveBeenCalledWith("neon", "");
  });

  it("refreshes the version checked longest ago first, one per tick", async () => {
    const { scheduler, enqueueRefreshJob } = schedulerWith({
      libraries: [version("neon"), version("prisma")],
      reports: {
        neon: reportOf("refresh", "completed", 8),
        prisma: reportOf("refresh", "completed", 20),
      },
    });

    await scheduler.tick();

    expect(enqueueRefreshJob.mock.calls).toEqual([["prisma", ""]]);
  });

  it("starts nothing while a job is queued, running or cancelling", async () => {
    for (const status of [
      PipelineJobStatus.QUEUED,
      PipelineJobStatus.RUNNING,
      PipelineJobStatus.CANCELLING,
    ]) {
      const { scheduler, enqueueRefreshJob } = schedulerWith({
        libraries: [version("neon")],
        jobs: [PipelineJobStatus.COMPLETED, status],
      });

      expect.soft(await scheduler.tick(), status).toBeNull();
      expect.soft(enqueueRefreshJob, status).not.toHaveBeenCalled();
    }
  });

  it("starts nothing before the interval has passed", async () => {
    const { scheduler } = schedulerWith({
      libraries: [version("neon")],
      reports: { neon: reportOf("refresh", "completed", 6) },
    });

    expect(await scheduler.tick()).toBeNull();
  });

  it("starts nothing within retryHours of a failed run", async () => {
    const { scheduler } = schedulerWith({
      libraries: [version("neon")],
      reports: {
        neon: {
          ...reportOf("index", "completed", 30),
          ...reportOf("refresh", "failed", 2 / 24),
        },
      },
    });

    expect(await scheduler.tick()).toBeNull();
  });

  it("starts nothing within retryHours of its own attempt, and again after them", async () => {
    let now = NOW;
    const { scheduler, enqueueRefreshJob } = schedulerWith({
      libraries: [version("neon")],
      now: () => now,
    });

    await scheduler.tick();
    now = new Date(NOW.getTime() + 23 * 60 * 60 * 1000);
    await scheduler.tick();
    now = new Date(NOW.getTime() + 25 * 60 * 60 * 1000);
    await scheduler.tick();

    expect(enqueueRefreshJob).toHaveBeenCalledTimes(2);
  });

  it("finds a version without any time due", async () => {
    const { scheduler } = schedulerWith({ libraries: [version("neon", {}, null)] });

    expect(await scheduler.tick()).toBe("job-1");
  });

  it("uses indexedAt without a report", async () => {
    const recent = schedulerWith({ libraries: [version("neon", {}, 3)] });
    const old = schedulerWith({ libraries: [version("neon", {}, 8)] });

    expect(await recent.scheduler.tick()).toBeNull();
    expect(await old.scheduler.tick()).toBe("job-1");
  });

  it("leaves file sources and versions that are not completed alone", async () => {
    const { scheduler } = schedulerWith({
      libraries: [
        version("local", { sourceUrl: "file:///docs" }),
        version("failed", { status: VersionStatus.FAILED }),
        version("none", { sourceUrl: null }),
      ],
    });

    expect(await scheduler.tick()).toBeNull();
  });

  it("does not throw on an error from enqueueRefreshJob, and counts it as an attempt", async () => {
    const { scheduler, enqueueRefreshJob } = schedulerWith({
      libraries: [version("neon")],
    });
    enqueueRefreshJob.mockRejectedValueOnce(new Error("store locked"));

    expect(await scheduler.tick()).toBeNull();
    expect(await scheduler.tick()).toBeNull();
    expect(enqueueRefreshJob).toHaveBeenCalledOnce();
  });

  it("does not throw on an error from listLibraries", async () => {
    const { scheduler, listLibraries } = schedulerWith();
    listLibraries.mockRejectedValueOnce(new Error("store closed"));

    expect(await scheduler.tick()).toBeNull();
  });

  it("runs overlapping ticks once", async () => {
    const { scheduler, enqueueRefreshJob } = schedulerWith({
      libraries: [version("neon"), version("prisma")],
    });

    const results = await Promise.all([scheduler.tick(), scheduler.tick()]);

    expect(results).toEqual(["job-1", null]);
    expect(enqueueRefreshJob).toHaveBeenCalledOnce();
  });
});

describe("RefreshScheduler timers", () => {
  it("never arms a timer with interval 0", () => {
    vi.useFakeTimers();
    const { scheduler } = schedulerWith({ settings: { intervalHours: 0 } });

    scheduler.start();

    expect(vi.getTimerCount()).toBe(0);
  });

  it("ticks after the startup delay and then every tickMinutes", async () => {
    vi.useFakeTimers();
    const { scheduler, getJobs } = schedulerWith();

    scheduler.start();
    await vi.advanceTimersByTimeAsync(5 * 60 * 1000 - 1);
    expect(getJobs).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(getJobs).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(15 * 60 * 1000);
    expect(getJobs).toHaveBeenCalledTimes(2);
    scheduler.stop();
  });

  it("clears the timer on stop", () => {
    vi.useFakeTimers();
    const { scheduler } = schedulerWith();

    scheduler.start();
    scheduler.stop();

    expect(vi.getTimerCount()).toBe(0);
  });
});

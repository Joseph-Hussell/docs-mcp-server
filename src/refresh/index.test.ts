/**
 * Tests for the lookup of the last check and for starting the scheduler.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PAGE_CHECKS_DEFAULT_CONFIG } from "../pageChecks/config";
import { buildRunReport } from "../pageChecks/IndexReport";
import { IndexReportFiles } from "../pageChecks/IndexReportFiles";
import { REFRESH_DEFAULT_CONFIG } from "./config";
import { createCheckedAt, RefreshScheduler, startRefreshScheduler } from "./index";

let reportDir: string;

beforeEach(() => {
  reportDir = fs.mkdtempSync(path.join(os.tmpdir(), "docs-mcp-refresh-"));
});

afterEach(() => {
  fs.rmSync(reportDir, { recursive: true, force: true });
});

const config = () => ({
  pageChecks: { ...PAGE_CHECKS_DEFAULT_CONFIG, reportDir },
  refresh: REFRESH_DEFAULT_CONFIG,
});

/** Writes a completed index run of neon `version` that ended at `finishedAt`. */
function writeIndexRun(version: string, finishedAt: string): void {
  new IndexReportFiles(reportDir).writeIndex(
    "neon",
    version,
    buildRunReport([], {
      kind: "index",
      library: "neon",
      version,
      sourceUrl: "https://neon.com/docs",
      startedAt: new Date(finishedAt),
      finishedAt: new Date(finishedAt),
      status: "completed",
      listLimit: 10,
      lowValueThreshold: 0.5,
    }),
  );
}

describe("createCheckedAt", () => {
  it("reads the last check of the version the search resolves to", async () => {
    writeIndexRun("2.0", "2026-11-12T03:00:00.000Z");
    const findBestVersion = vi.fn(async () => ({
      bestMatch: "2.0",
      hasUnversioned: false,
    }));

    const checkedAt = await createCheckedAt({ findBestVersion }, config())("neon", "2.x");

    expect(findBestVersion).toHaveBeenCalledWith("neon", "2.x");
    expect(checkedAt?.toISOString()).toBe("2026-11-12T03:00:00.000Z");
  });

  it("reads the unversioned version when no label matches", async () => {
    writeIndexRun("", "2026-11-12T03:00:00.000Z");
    const findBestVersion = vi.fn(async () => ({
      bestMatch: null,
      hasUnversioned: true,
    }));

    expect(await createCheckedAt({ findBestVersion }, config())("neon")).toBeInstanceOf(
      Date,
    );
  });

  it("gives nothing without a report or when the lookup fails", async () => {
    const none = vi.fn(async () => ({ bestMatch: null, hasUnversioned: true }));
    const failing = vi.fn(async () => {
      throw new Error("library not found");
    });

    expect(
      await createCheckedAt({ findBestVersion: none }, config())("neon"),
    ).toBeUndefined();
    await expect(
      createCheckedAt({ findBestVersion: failing }, config())("neon"),
    ).resolves.toBeUndefined();
  });
});

describe("startRefreshScheduler", () => {
  const deps = (enabled: boolean) => ({
    pipeline: { getJobs: vi.fn(), enqueueRefreshJob: vi.fn() },
    docService: { listLibraries: vi.fn() },
    enabled,
  });

  it("starts a scheduler when enabled with an interval", () => {
    const scheduler = startRefreshScheduler(config(), deps(true));

    expect(scheduler).toBeInstanceOf(RefreshScheduler);
    scheduler?.stop();
  });

  it("starts none when not enabled or with interval 0", () => {
    expect(startRefreshScheduler(config(), deps(false))).toBeNull();
    expect(
      startRefreshScheduler(
        { ...config(), refresh: { ...REFRESH_DEFAULT_CONFIG, intervalHours: 0 } },
        deps(true),
      ),
    ).toBeNull();
  });
});

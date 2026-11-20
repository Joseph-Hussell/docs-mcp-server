/**
 * Tests for the state of a version's checks: reading it from a report file,
 * carrying it forward after a run, deciding on sitemap dates, and the
 * `CHECKED` line.
 */
import { describe, expect, it } from "vitest";
import { buildRunReport, type RunReport } from "../pageChecks/IndexReport";
import {
  checkedLine,
  type Freshness,
  freshnessOf,
  nextFreshness,
  usesSitemapDates,
} from "./freshness";

/** A run's report that ended at `finishedAt` with `status`. */
function run(
  kind: "index" | "refresh",
  status: RunReport["status"],
  finishedAt: string,
  freshness?: Freshness,
): RunReport {
  return buildRunReport([], {
    kind,
    library: "neon",
    version: "",
    sourceUrl: "https://neon.com/docs",
    startedAt: new Date(finishedAt),
    finishedAt: new Date(finishedAt),
    status,
    listLimit: 10,
    lowValueThreshold: 0.5,
    freshness,
  });
}

const settings = { useSitemapDates: true, fullCheckDays: 30 };
const now = new Date("2026-11-19T12:00:00Z");

describe("freshnessOf", () => {
  it("reads the state a file records", () => {
    const state = {
      checkedAt: "2026-11-12T03:00:00.000Z",
      fullCheckAt: "2026-11-01T03:00:00.000Z",
      sitemapDatesTrusted: false,
    };

    expect(
      freshnessOf({ index: run("index", "completed", "2026-11-01T03:00:00Z", state) }),
    ).toEqual(state);
  });

  it("prefers the refresh report's state over the index report's", () => {
    const indexState = {
      checkedAt: "2026-11-01T03:00:00.000Z",
      sitemapDatesTrusted: true,
    };
    const refreshState = {
      checkedAt: "2026-11-12T03:00:00.000Z",
      sitemapDatesTrusted: false,
    };

    expect(
      freshnessOf({
        index: run("index", "completed", "2026-11-01T03:00:00Z", indexState),
        refresh: run("refresh", "completed", "2026-11-12T03:00:00Z", refreshState),
      }),
    ).toEqual(refreshState);
  });

  it("derives the state of a file without one from its completed refresh", () => {
    expect(
      freshnessOf({
        index: run("index", "completed", "2026-11-01T03:00:00Z"),
        refresh: run("refresh", "completed", "2026-11-12T03:00:00Z"),
      }),
    ).toEqual({
      checkedAt: "2026-11-12T03:00:00.000Z",
      fullCheckAt: "2026-11-12T03:00:00.000Z",
      sitemapDatesTrusted: true,
    });
  });

  it("derives the state from the completed index run under a failed refresh", () => {
    expect(
      freshnessOf({
        index: run("index", "completed", "2026-11-01T03:00:00Z"),
        refresh: run("refresh", "failed", "2026-11-12T03:00:00Z"),
      }).checkedAt,
    ).toBe("2026-11-01T03:00:00.000Z");
  });

  it("gives no times without a completed run or a file", () => {
    expect(
      freshnessOf({ index: run("index", "cancelled", "2026-11-01T03:00:00Z") }),
    ).toEqual({ sitemapDatesTrusted: true });
    expect(freshnessOf(null)).toEqual({ sitemapDatesTrusted: true });
  });
});

describe("nextFreshness", () => {
  const finishedAt = new Date("2026-11-19T03:00:00Z");
  const previous: Freshness = {
    checkedAt: "2026-11-12T03:00:00.000Z",
    fullCheckAt: "2026-11-01T03:00:00.000Z",
    sitemapDatesTrusted: true,
  };
  const ended = (
    kind: "index" | "refresh",
    status: RunReport["status"],
    usedDates = false,
    contradicted = 0,
  ) => nextFreshness(previous, { kind, status, finishedAt, usedDates, contradicted });

  it("sets both times and trusts the dates after a completed index run", () => {
    expect(
      nextFreshness(
        { ...previous, sitemapDatesTrusted: false, contradicted: 2 },
        {
          kind: "index",
          status: "completed",
          finishedAt,
          usedDates: false,
          contradicted: 0,
        },
      ),
    ).toEqual({
      checkedAt: "2026-11-19T03:00:00.000Z",
      fullCheckAt: "2026-11-19T03:00:00.000Z",
      sitemapDatesTrusted: true,
    });
  });

  it("gives no state after a failed or cancelled index run", () => {
    expect(ended("index", "failed")).toBeUndefined();
    expect(ended("index", "cancelled")).toBeUndefined();
  });

  it("sets both times after a completed refresh that did not use dates", () => {
    expect(ended("refresh", "completed")).toEqual({
      checkedAt: "2026-11-19T03:00:00.000Z",
      fullCheckAt: "2026-11-19T03:00:00.000Z",
      sitemapDatesTrusted: true,
    });
  });

  it("keeps the full check's time after a completed refresh that used dates", () => {
    expect(ended("refresh", "completed", true)).toEqual({
      checkedAt: "2026-11-19T03:00:00.000Z",
      fullCheckAt: "2026-11-01T03:00:00.000Z",
      sitemapDatesTrusted: true,
    });
  });

  it("stops trusting the dates after a completed refresh with contradictions", () => {
    expect(ended("refresh", "completed", false, 3)).toMatchObject({
      sitemapDatesTrusted: false,
      contradicted: 3,
    });
  });

  it("keeps the previous state after a failed or cancelled refresh", () => {
    expect(ended("refresh", "failed", false, 3)).toEqual(previous);
    expect(ended("refresh", "cancelled", true)).toEqual(previous);
  });
});

describe("usesSitemapDates", () => {
  const recent = {
    checkedAt: "2026-11-12T03:00:00.000Z",
    fullCheckAt: "2026-11-01T03:00:00.000Z",
    sitemapDatesTrusted: true,
  };

  it("uses dates when they are trusted and the last full check is recent", () => {
    expect(usesSitemapDates(recent, settings, now)).toEqual({ used: true });
  });

  it("does not use dates when the setting is off", () => {
    expect(
      usesSitemapDates(recent, { ...settings, useSitemapDates: false }, now),
    ).toEqual({
      used: false,
      notUsed: "setting",
    });
  });

  it("does not use dates that were contradicted", () => {
    expect(
      usesSitemapDates({ ...recent, sitemapDatesTrusted: false }, settings, now),
    ).toEqual({ used: false, notUsed: "untrusted" });
  });

  it("runs a full check when the last one is missing, unreadable or too old", () => {
    for (const fullCheckAt of [undefined, "soon", "2026-10-19T11:00:00.000Z"]) {
      expect
        .soft(
          usesSitemapDates({ ...recent, fullCheckAt }, settings, now),
          String(fullCheckAt),
        )
        .toEqual({ used: false, notUsed: "fullCheck" });
    }
  });
});

describe("checkedLine", () => {
  it("says today, 1 day ago and 7 days ago, with the date in UTC", () => {
    expect(checkedLine(new Date("2026-11-19T00:30:00Z"), now)).toBe(
      "CHECKED: 2026-11-19 (today)",
    );
    expect(checkedLine(new Date("2026-11-18T06:00:00Z"), now)).toBe(
      "CHECKED: 2026-11-18 (1 day ago)",
    );
    expect(checkedLine(new Date("2026-11-12T23:30:00Z"), now)).toBe(
      "CHECKED: 2026-11-12 (6 days ago)",
    );
    expect(checkedLine(new Date("2026-11-12T03:00:00Z"), now)).toBe(
      "CHECKED: 2026-11-12 (7 days ago)",
    );
  });
});

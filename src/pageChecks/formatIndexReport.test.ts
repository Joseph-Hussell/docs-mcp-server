/**
 * Tests for the exact text of a `get_index_report` response.
 */
import { describe, expect, it } from "vitest";
import { formatIndexReport } from "./formatIndexReport";
import type { RunReport } from "./IndexReport";

const emptyList = { total: 0, entries: [] };

/** An index run of supabase with every part of a report. */
const fullIndex: RunReport = {
  kind: "index",
  library: "supabase",
  version: "",
  sourceUrl: "https://supabase.com/docs/guides/",
  sourceTitle: "Supabase Docs",
  startedAt: "2026-11-19T20:14:00.000Z",
  finishedAt: "2026-11-19T20:20:12.000Z",
  status: "completed",
  pages: {
    stored: 687,
    unchanged: 0,
    absent: 0,
    removed: 0,
    empty: 2,
    unsupported: 1,
    failed: 3,
    skippedByCheck: 6,
  },
  pageCheck: { ran: true, checked: 693, notChecked: 0 },
  agentText: { pages: 683, chunks: 1402, list: emptyList },
  unfetched: 54,
  sitemap: {
    listed: 720,
    admitted: 700,
    indexed: 687,
    notIndexed: {
      total: 1,
      entries: [{ url: "https://supabase.com/docs/guides/z", reason: "failed" }],
    },
  },
  skippedByCheck: {
    total: 1,
    entries: [
      {
        url: "https://supabase.com/docs/guides/self-hosting/auth/config",
        kind: "error",
        kindProbability: 0.43,
        worth: 0.07,
        storedCopyKept: false,
      },
    ],
  },
  lowValue: {
    total: 1,
    entries: [
      {
        url: "https://supabase.com/docs/guides/database/extensions/pg_cron",
        worth: 0.43,
      },
    ],
  },
  failed: { total: 1, entries: ["https://supabase.com/docs/guides/x"] },
  empty: { total: 1, entries: ["https://supabase.com/docs/guides/y"] },
  absent: emptyList,
};

/** A refresh run of supabase without lists. */
const refresh: RunReport = {
  ...fullIndex,
  kind: "refresh",
  startedAt: "2026-11-20T03:00:00.000Z",
  finishedAt: "2026-11-20T03:01:02.000Z",
  pages: {
    stored: 3,
    unchanged: 684,
    absent: 0,
    removed: 0,
    empty: 0,
    unsupported: 0,
    failed: 0,
    skippedByCheck: 0,
  },
  unfetched: 0,
  sitemap: undefined,
  skippedByCheck: emptyList,
  lowValue: emptyList,
  failed: emptyList,
  empty: emptyList,
  absent: emptyList,
};

/** An index run with nothing to list, no sitemap and no page limit. */
const plainIndex: RunReport = {
  ...refresh,
  kind: "index",
  startedAt: "2026-11-19T20:14:00.000Z",
  finishedAt: "2026-11-19T20:14:45.000Z",
  pages: { ...refresh.pages, stored: 10, unchanged: 0 },
};

const result = (index?: RunReport, refreshRun?: RunReport) => ({
  library: "supabase",
  version: "",
  file: { ...(index ? { index } : {}), ...(refreshRun ? { refresh: refreshRun } : {}) },
});

/** A week after the refresh, for the age of the last check. */
const now = new Date("2026-11-27T04:00:00Z");

describe("formatIndexReport", () => {
  it("states every part of a report", () => {
    expect(formatIndexReport(result(fullIndex, refresh), now)).toBe(
      [
        "Index report: supabase (unversioned)",
        "Source: https://supabase.com/docs/guides/",
        "Indexed: 2026-11-19 20:14 UTC, completed in 6 min 12 s",
        "Last checked: 2026-11-20 (7 days ago)",
        "",
        "Pages: 687 indexed, 6 skipped by the page check, 2 empty, 3 failed, 1 unsupported",
        "Page limit: 54 discovered URLs were not fetched",
        "Sitemap: 720 URLs listed, 700 admitted, 687 indexed",
        "Page check: 693 pages checked, 0 not checked",
        "Text addressed to AI agents: 683 pages, 1,402 chunks. search_docs names the results that contain it.",
        "",
        "Skipped by the page check (1):",
        "- https://supabase.com/docs/guides/self-hosting/auth/config: error page (0.43), worth indexing 0.07",
        "Low value, kept (1):",
        "- https://supabase.com/docs/guides/database/extensions/pg_cron: worth indexing 0.43",
        "Failed (1):",
        "- https://supabase.com/docs/guides/x",
        "Empty (1):",
        "- https://supabase.com/docs/guides/y",
        "Sitemap URLs not indexed (1):",
        "- https://supabase.com/docs/guides/z: failed",
        "",
        "Last refresh: 2026-11-20 03:00 UTC, completed in 1 min 2 s",
        "Pages: 3 updated, 684 unchanged, 0 removed, 0 skipped by the page check, 0 failed",
      ].join("\n"),
    );
  });

  it("leaves out the lines that do not apply", () => {
    expect(formatIndexReport(result(plainIndex), now)).toBe(
      [
        "Index report: supabase (unversioned)",
        "Source: https://supabase.com/docs/guides/",
        "Indexed: 2026-11-19 20:14 UTC, completed in 45 s",
        "Last checked: 2026-11-19 (7 days ago)",
        "",
        "Pages: 10 indexed, 0 skipped by the page check, 0 empty, 0 failed, 0 unsupported",
        "Page check: 693 pages checked, 0 not checked",
        "Text addressed to AI agents: 683 pages, 1,402 chunks. search_docs names the results that contain it.",
      ].join("\n"),
    );
  });

  it("says the page check did not run without a decision model, and leaves out the agent-text line", () => {
    const text = formatIndexReport(
      result({ ...plainIndex, pageCheck: { ran: false, checked: 0, notChecked: 0 } }),
    );

    expect(text).toContain("Page check: not run (no decision model configured)");
    expect(text).not.toContain("Text addressed to AI agents");
  });

  it("leaves out the agent-text line when the decision model checked no page", () => {
    const text = formatIndexReport(
      result({
        ...plainIndex,
        pageCheck: { ran: true, checked: 0, notChecked: 10 },
        agentText: { pages: 0, chunks: 0, list: emptyList },
      }),
    );

    expect(text).toContain("Page check: 0 pages checked, 10 not checked");
    expect(text).not.toContain("Text addressed to AI agents");
  });

  it("uses the singular for a count of one", () => {
    const text = formatIndexReport(
      result({
        ...plainIndex,
        unfetched: 1,
        pageCheck: { ran: true, checked: 1, notChecked: 0 },
        agentText: { pages: 1, chunks: 1, list: emptyList },
        sitemap: { listed: 1, admitted: 1, indexed: 1, notIndexed: emptyList },
      }),
    );

    expect(text).toContain("Page limit: 1 discovered URL was not fetched");
    expect(text).toContain("Sitemap: 1 URL listed, 1 admitted, 1 indexed");
    expect(text).toContain("Page check: 1 page checked, 0 not checked");
    expect(text).toContain("Text addressed to AI agents: 1 page, 1 chunk.");
  });

  it("tells removed pages from other missing URLs in a refresh", () => {
    const text = formatIndexReport(
      result(undefined, {
        ...refresh,
        pages: { ...refresh.pages, absent: 3, removed: 1 },
      }),
    );

    expect(text).toContain(
      "1 removed, 0 skipped by the page check, 0 failed, 2 not found",
    );
  });

  it("lists the URLs that were not found", () => {
    const text = formatIndexReport(
      result({
        ...plainIndex,
        pages: { ...plainIndex.pages, absent: 1 },
        absent: { total: 1, entries: ["https://supabase.com/docs/guides/gone"] },
      }),
    );

    expect(text).toContain("Not found (1):\n- https://supabase.com/docs/guides/gone");
  });

  it("ends a cut list with the number left out", () => {
    const text = formatIndexReport(
      result({
        ...plainIndex,
        failed: { total: 12, entries: ["https://s.dev/1", "https://s.dev/2"] },
      }),
    );

    expect(text).toContain(
      "Failed (12):\n- https://s.dev/1\n- https://s.dev/2\n- … and 10 more",
    );
  });

  it("says a run failed or was cancelled in place of completed", () => {
    for (const status of ["failed", "cancelled"] as const) {
      expect
        .soft(formatIndexReport(result({ ...plainIndex, status })))
        .toContain(`Indexed: 2026-11-19 20:14 UTC, ${status} in 45 s`);
    }
  });

  it("says a skipped page of a refresh kept its stored copy", () => {
    const text = formatIndexReport(
      result(plainIndex, {
        ...refresh,
        pages: { ...refresh.pages, skippedByCheck: 1 },
        skippedByCheck: {
          total: 1,
          entries: [
            {
              url: "https://supabase.com/docs/guides/a",
              kind: "challenge",
              kindProbability: 0.97,
              worth: 0.02,
              storedCopyKept: true,
            },
          ],
        },
      }),
    );

    expect(text).toContain(
      "Last refresh: 2026-11-20 03:00 UTC, completed in 1 min 2 s\n" +
        "Pages: 3 updated, 684 unchanged, 0 removed, 1 skipped by the page check, 0 failed\n" +
        "\n" +
        "Skipped by the page check (1):\n" +
        "- https://supabase.com/docs/guides/a: browser check (0.97), worth indexing 0.02, stored copy kept",
    );
  });

  it("names a version and states a refresh without an index run", () => {
    const text = formatIndexReport(
      {
        library: "react",
        version: "18.0.0",
        file: { refresh: { ...refresh, library: "react", version: "18.0.0" } },
      },
      now,
    );

    expect(text.split("\n").slice(0, 5)).toEqual([
      "Index report: react@18.0.0",
      "Source: https://supabase.com/docs/guides/",
      "Last checked: 2026-11-20 (7 days ago)",
      "",
      "Last refresh: 2026-11-20 03:00 UTC, completed in 1 min 2 s",
    ]);
  });

  describe("why pages were unchanged and the sitemap dates", () => {
    /** A refresh of 38 pages with the reasons and sitemap dates given. */
    const datedRefresh = (
      unchangedBy: NonNullable<RunReport["pages"]["unchangedBy"]>,
      sitemapDates?: RunReport["sitemapDates"],
      extra: Partial<RunReport> = {},
    ): RunReport => ({
      ...refresh,
      pages: {
        ...refresh.pages,
        stored: 1,
        unchanged:
          unchangedBy.siteAnswer + unchangedBy.sameContent + unchangedBy.sitemapDate,
        unchangedBy,
      },
      sitemapDates,
      ...extra,
    });
    const refreshLines = (report: RunReport) =>
      formatIndexReport(result(undefined, report), now).split("\n").slice(4);

    it("states the reasons with a count above zero and a used sitemap", () => {
      expect(
        refreshLines(
          datedRefresh(
            { siteAnswer: 0, sameContent: 7, sitemapDate: 30 },
            { used: true, stored: 38, dated: 35, skipped: 30, contradicted: 0 },
          ),
        ),
      ).toEqual([
        "Last refresh: 2026-11-20 03:00 UTC, completed in 1 min 2 s",
        "Pages: 1 updated, 37 unchanged (7 same content, 30 not fetched), 0 removed, 0 skipped by the page check, 0 failed",
        "Sitemap dates: used; 35 of 38 stored pages are dated, 30 not fetched",
      ]);
    });

    it("states the site's answer first", () => {
      expect(
        refreshLines(datedRefresh({ siteAnswer: 2, sameContent: 1, sitemapDate: 3 }))[1],
      ).toContain("6 unchanged (2 not modified, 1 same content, 3 not fetched),");
    });

    it("leaves the parenthesis out without unchanged pages or reasons", () => {
      expect(
        refreshLines(datedRefresh({ siteAnswer: 0, sameContent: 0, sitemapDate: 0 }))[1],
      ).toContain("1 updated, 0 unchanged, 0 removed");
      expect(refreshLines(refresh)[1]).toContain("684 unchanged, 0 removed");
    });

    it("says why sitemap dates were not used", () => {
      const reasons: Array<[RunReport["sitemapDates"], RunReport["freshness"], string]> =
        [
          [
            {
              used: false,
              notUsed: "fullCheck",
              stored: 38,
              dated: 35,
              skipped: 0,
              contradicted: 0,
            },
            undefined,
            "Sitemap dates: not used (full check); 35 of 38 stored pages are dated",
          ],
          [
            {
              used: false,
              notUsed: "setting",
              stored: 38,
              dated: 35,
              skipped: 0,
              contradicted: 0,
            },
            undefined,
            "Sitemap dates: not used (turned off); 35 of 38 stored pages are dated",
          ],
          [
            {
              used: false,
              notUsed: "untrusted",
              stored: 38,
              dated: 35,
              skipped: 0,
              contradicted: 0,
            },
            {
              checkedAt: "2026-11-20T03:01:02.000Z",
              sitemapDatesTrusted: false,
              contradicted: 3,
            },
            "Sitemap dates: not used (3 pages changed without a newer date at an earlier refresh); 35 of 38 stored pages are dated",
          ],
        ];
      for (const [sitemapDates, freshness, line] of reasons) {
        const report = datedRefresh(
          { siteAnswer: 0, sameContent: 37, sitemapDate: 0 },
          sitemapDates,
          { freshness },
        );
        expect.soft(refreshLines(report)[2], line).toBe(line);
      }
    });

    it("says that dates will not be used again after a run that counted contradictions", () => {
      const report = datedRefresh(
        { siteAnswer: 0, sameContent: 34, sitemapDate: 0 },
        {
          used: false,
          notUsed: "fullCheck",
          stored: 38,
          dated: 35,
          skipped: 0,
          contradicted: 3,
        },
        { pages: { ...refresh.pages, stored: 4, unchanged: 34 } },
      );

      expect(refreshLines(report)[2]).toBe(
        "Sitemap dates: not used (full check); 35 of 38 stored pages are dated, 3 pages changed without a newer date: dates will not be used again",
      );
    });

    it("prints no sitemap line for an index run", () => {
      const text = formatIndexReport(
        result({
          ...plainIndex,
          pages: {
            ...plainIndex.pages,
            unchangedBy: { siteAnswer: 0, sameContent: 0, sitemapDate: 0 },
          },
        }),
        now,
      );

      expect(text).not.toContain("Sitemap dates");
    });
  });

  describe("context lines", () => {
    it("states the count after the page check lines", () => {
      const text = formatIndexReport(
        { ...result(plainIndex), contextLines: { chunks: 8361, withContext: 4000 } },
        now,
      );

      expect(text.split("\n").slice(5)).toEqual([
        "Pages: 10 indexed, 0 skipped by the page check, 0 empty, 0 failed, 0 unsupported",
        "Page check: 693 pages checked, 0 not checked",
        "Text addressed to AI agents: 683 pages, 1,402 chunks. search_docs names the results that contain it.",
        "Context lines: 4,000 of 8,361 chunks",
      ]);
    });

    it("states the count before the lists of an index run", () => {
      const lines = formatIndexReport(
        { ...result(fullIndex), contextLines: { chunks: 1, withContext: 0 } },
        now,
      ).split("\n");

      expect(lines[lines.indexOf("Skipped by the page check (1):") - 2]).toBe(
        "Context lines: 0 of 1 chunk",
      );
    });

    it("states the count under the header of a report with only a refresh", () => {
      const lines = formatIndexReport(
        {
          ...result(undefined, refresh),
          contextLines: { chunks: 687, withContext: 687 },
        },
        now,
      ).split("\n");

      expect(lines.slice(2, 5)).toEqual([
        "Last checked: 2026-11-20 (7 days ago)",
        "Context lines: 687 of 687 chunks",
        "",
      ]);
    });

    it("leaves the line out without counts", () => {
      expect(formatIndexReport(result(fullIndex, refresh), now)).not.toContain(
        "Context lines",
      );
    });
  });

  it("says that no report exists and when one is written", () => {
    expect(formatIndexReport({ library: "neon", version: null, file: null })).toBe(
      "No index report exists for neon. One is written when the library is next indexed or refreshed.",
    );
    expect(formatIndexReport({ library: "react", version: "18.0.0", file: null })).toBe(
      "No index report exists for react@18.0.0. One is written when the library is next indexed or refreshed.",
    );
  });
});

/**
 * Tests for building a run's report from its page records.
 */
import { describe, expect, it } from "vitest";
import { PageOutcome } from "../scraper/types";
import {
  buildRunReport,
  indexReportFileSchema,
  type PageRecord,
  type RunContext,
} from "./IndexReport";

const context: RunContext = {
  kind: "index",
  library: "supabase",
  version: "",
  sourceUrl: "https://supabase.com/docs/guides/",
  startedAt: new Date("2026-11-19T20:14:00Z"),
  finishedAt: new Date("2026-11-19T20:20:12Z"),
  status: "completed",
  listLimit: 200,
  lowValueThreshold: 0.5,
};

const docs = { kind: "docs" as const, kindProbability: 0.9, worth: 0.9 };

/** A kept page, checked with `verdict`. */
function stored(url: string, extra: Partial<PageRecord> = {}): PageRecord {
  return {
    url,
    resultUrl: url,
    outcome: PageOutcome.Stored,
    check: "checked",
    verdict: docs,
    ...extra,
  };
}

/** A page the check skipped. */
function skipped(url: string, storedCopyKept = false): PageRecord {
  return {
    url,
    resultUrl: url,
    // The run records the outcome the scraper reported, which is `Stored`.
    outcome: PageOutcome.Stored,
    check: "checked",
    verdict: { kind: "error", kindProbability: 0.43, worth: 0.07 },
    skippedByCheck: true,
    storedCopyKept,
  };
}

const other = (url: string, outcome: PageOutcome): PageRecord => ({ url, outcome });

describe("buildRunReport", () => {
  it("counts pages by outcome, a skipped page only as skipped by the check", () => {
    const report = buildRunReport(
      [
        stored("https://s.dev/a"),
        stored("https://s.dev/b"),
        skipped("https://s.dev/c"),
        other("https://s.dev/d", PageOutcome.Skipped),
        other("https://s.dev/e", PageOutcome.Empty),
        other("https://s.dev/f", PageOutcome.Failed),
        other("https://s.dev/g", PageOutcome.Unchanged),
        other("https://s.dev/h", PageOutcome.Absent),
      ],
      context,
    );

    expect(report.pages).toEqual({
      stored: 2,
      unchanged: 1,
      absent: 1,
      removed: 0,
      empty: 1,
      unsupported: 1,
      failed: 1,
      skippedByCheck: 1,
      unchangedBy: { siteAnswer: 1, sameContent: 0, sitemapDate: 0 },
    });
    expect(report.failed).toEqual({ total: 1, entries: ["https://s.dev/f"] });
    expect(report.empty).toEqual({ total: 1, entries: ["https://s.dev/e"] });
    expect(report.skippedByCheck.entries).toEqual([
      {
        url: "https://s.dev/c",
        kind: "error",
        kindProbability: 0.43,
        worth: 0.07,
        storedCopyKept: false,
      },
    ]);
  });

  it("cuts lists to listLimit and keeps the full counts", () => {
    const records = Array.from({ length: 15 }, (_, i) =>
      other(`https://s.dev/${i}`, PageOutcome.Failed),
    );

    const report = buildRunReport(records, { ...context, listLimit: 10 });

    expect(report.failed.total).toBe(15);
    expect(report.failed.entries).toHaveLength(10);
  });

  it("lists kept pages below lowValueThreshold as low value", () => {
    const report = buildRunReport(
      [
        stored("https://s.dev/thin", {
          verdict: { kind: "nav", kindProbability: 0.7, worth: 0.1 },
        }),
        stored("https://s.dev/ok"),
      ],
      context,
    );

    expect(report.lowValue).toEqual({
      total: 1,
      entries: [{ url: "https://s.dev/thin", worth: 0.1 }],
    });
  });

  it("states the discovered URLs the page limit left unfetched, from the last event", () => {
    const cases: Array<[discovered: number, total: number, unfetched: number]> = [
      [1400, 1000, 400],
      [800, 800, 0],
      [800, 820, 0],
    ];

    for (const [totalDiscovered, totalPages, unfetched] of cases) {
      const report = buildRunReport([], {
        ...context,
        lastEvent: { totalDiscovered, totalPages },
      });
      expect.soft(report.unfetched, `${totalDiscovered}/${totalPages}`).toBe(unfetched);
    }
  });

  it("counts checked and unchecked pages, and says when the check did not run", () => {
    const withModel = buildRunReport(
      [
        stored("https://s.dev/a"),
        stored("https://s.dev/b", { check: "notChecked", verdict: undefined }),
      ],
      context,
    );
    const withoutModel = buildRunReport(
      [stored("https://s.dev/a", { check: "unconfigured", verdict: undefined })],
      context,
    );

    expect(withModel.pageCheck).toEqual({ ran: true, checked: 1, notChecked: 1 });
    expect(withoutModel.pageCheck).toEqual({ ran: false, checked: 0, notChecked: 0 });
  });

  it("says the check ran when a decision model was configured and no page reached it", () => {
    const report = buildRunReport([], { ...context, checksConfigured: true });

    expect(report.pageCheck).toEqual({ ran: true, checked: 0, notChecked: 0 });
  });

  it("counts the kept pages and chunks with text addressed to AI agents", () => {
    const report = buildRunReport(
      [
        stored("https://s.dev/a", { agentTextChunks: 2 }),
        stored("https://s.dev/b", { agentTextChunks: 0 }),
        stored("https://s.dev/c", { agentTextChunks: 1 }),
      ],
      context,
    );

    expect(report.agentText).toEqual({
      pages: 2,
      chunks: 3,
      list: {
        total: 2,
        entries: [
          { url: "https://s.dev/a", chunks: 2 },
          { url: "https://s.dev/c", chunks: 1 },
        ],
      },
    });
  });

  it("counts a page fetched as HTML and as Markdown once, with the marks of the Markdown the store keeps", () => {
    const html = (url: string, extra: Partial<PageRecord> = {}) =>
      stored(url, { markdown: false, ...extra });
    const md = (url: string, extra: Partial<PageRecord> = {}) =>
      stored(`${url}.md`, { resultUrl: url, markdown: true, ...extra });

    const report = buildRunReport(
      [
        // Markdown first: the HTML that follows is turned away.
        md("https://s.dev/a", { agentTextChunks: 1 }),
        html("https://s.dev/a", { additional: true, agentTextChunks: 3 }),
        // HTML first: the Markdown that follows replaces it.
        html("https://s.dev/b", { agentTextChunks: 2 }),
        md("https://s.dev/b", { additional: true, agentTextChunks: 0 }),
      ],
      context,
    );

    expect(report.pages.stored).toBe(2);
    expect(report.pageCheck).toEqual({ ran: true, checked: 2, notChecked: 0 });
    expect(report.agentText).toEqual({
      pages: 1,
      chunks: 1,
      list: { total: 1, entries: [{ url: "https://s.dev/a", chunks: 1 }] },
    });
  });

  it("counts a page as indexed when the check skips one representation and keeps the other", () => {
    const report = buildRunReport(
      [
        skipped("https://s.dev/a"),
        stored("https://s.dev/a.md", { resultUrl: "https://s.dev/a", markdown: true }),
        stored("https://s.dev/b"),
        { ...skipped("https://s.dev/b"), additional: true },
      ],
      context,
    );

    expect(report.pages).toMatchObject({ stored: 2, skippedByCheck: 0 });
    expect(report.skippedByCheck.total).toBe(0);
  });

  it("counts a page whose two representations are both skipped once", () => {
    const report = buildRunReport(
      [skipped("https://s.dev/a"), skipped("https://s.dev/a")],
      context,
    );

    expect(report.pages).toMatchObject({ stored: 0, skippedByCheck: 1 });
    expect(report.skippedByCheck.total).toBe(1);
  });

  it("counts a page as empty when an empty representation replaces its content", () => {
    const empty = (extra: Partial<PageRecord>): PageRecord => ({
      url: "https://s.dev/a",
      resultUrl: "https://s.dev/a",
      outcome: PageOutcome.Empty,
      additional: true,
      ...extra,
    });

    const replaced = buildRunReport(
      [stored("https://s.dev/a", { markdown: false }), empty({ markdown: true })],
      context,
    );
    const turnedAway = buildRunReport(
      [stored("https://s.dev/a", { markdown: true }), empty({ markdown: false })],
      context,
    );

    expect(replaced.pages).toMatchObject({ stored: 0, empty: 1 });
    expect(turnedAway.pages).toMatchObject({ stored: 1, empty: 0 });
  });

  it("states sitemap coverage and what happened to each URL that was not indexed", () => {
    const report = buildRunReport(
      [
        stored("https://s.dev/a/"),
        { ...stored("https://s.dev/b#top"), resultUrl: "https://s.dev/b-final" },
        skipped("https://s.dev/c"),
        other("https://s.dev/d", PageOutcome.Failed),
      ],
      {
        ...context,
        sitemap: {
          listed: 6,
          admitted: [
            "https://s.dev/a",
            "https://s.dev/b-final/",
            "https://s.dev/c",
            "https://s.dev/d",
            "https://s.dev/e",
          ],
        },
      },
    );

    expect(report.sitemap).toEqual({
      listed: 6,
      admitted: 5,
      indexed: 2,
      notIndexed: {
        total: 3,
        entries: [
          { url: "https://s.dev/c", reason: "skipped by the page check" },
          { url: "https://s.dev/d", reason: "failed" },
          { url: "https://s.dev/e", reason: "not fetched" },
        ],
      },
    });
  });

  it("counts a sitemap's index file as the page the crawl stored for its directory", () => {
    const report = buildRunReport([stored("https://s.dev/docs/")], {
      ...context,
      sitemap: { listed: 1, admitted: ["https://s.dev/docs/index.html"] },
    });

    expect(report.sitemap?.indexed).toBe(1);
  });

  it("lists the URLs that were not found", () => {
    const report = buildRunReport(
      [stored("https://s.dev/a"), other("https://s.dev/gone", PageOutcome.Absent)],
      context,
    );

    expect(report.absent).toEqual({ total: 1, entries: ["https://s.dev/gone"] });
  });

  it("does not count a page skipped by the page check as unsupported", () => {
    const report = buildRunReport(
      [skipped("https://s.dev/c"), other("https://s.dev/d", PageOutcome.Skipped)],
      context,
    );

    expect(report.pages.unsupported).toBe(1);
  });

  it("leaves out the sitemap without seeds", () => {
    expect(buildRunReport([], context).sitemap).toBeUndefined();
  });

  it("counts unchanged pages by reason, a record without one as the site's answer", () => {
    const report = buildRunReport(
      [
        other("https://s.dev/a", PageOutcome.Unchanged),
        { ...other("https://s.dev/b", PageOutcome.Unchanged), unchangedBy: "siteAnswer" },
        {
          url: "https://s.dev/c",
          resultUrl: "https://s.dev/c",
          outcome: PageOutcome.Unchanged,
          unchangedBy: "sameContent",
        },
        {
          url: "https://s.dev/d.md",
          resultUrl: "https://s.dev/d",
          outcome: PageOutcome.Unchanged,
          unchangedBy: "sitemapDate",
        },
      ],
      context,
    );

    expect(report.pages.unchanged).toBe(4);
    expect(report.pages.unchangedBy).toEqual({
      siteAnswer: 2,
      sameContent: 1,
      sitemapDate: 1,
    });
  });

  it("counts a page stored in one representation and unchanged in another as stored", () => {
    const report = buildRunReport(
      [
        stored("https://s.dev/a", { url: "https://s.dev/a.md", markdown: true }),
        {
          url: "https://s.dev/a",
          resultUrl: "https://s.dev/a",
          outcome: PageOutcome.Unchanged,
          unchangedBy: "sameContent",
          additional: true,
        },
      ],
      context,
    );

    expect(report.pages).toMatchObject({ stored: 1, unchanged: 0 });
  });

  it("counts a page skipped by date under two URLs once", () => {
    const skippedByDate = (url: string): PageRecord => ({
      url,
      resultUrl: "https://s.dev/a",
      outcome: PageOutcome.Unchanged,
      unchangedBy: "sitemapDate",
    });

    const report = buildRunReport(
      [skippedByDate("https://s.dev/a.md"), skippedByDate("https://s.dev/a")],
      context,
    );

    expect(report.pages.unchanged).toBe(1);
    expect(report.pages.unchangedBy?.sitemapDate).toBe(1);
  });

  it("carries the sitemap dates and the state of the checks given", () => {
    const sitemapDates = {
      used: true,
      stored: 38,
      dated: 35,
      skipped: 30,
      contradicted: 0,
    };
    const freshness = {
      checkedAt: "2026-11-19T20:20:12.000Z",
      sitemapDatesTrusted: true,
    };

    const report = buildRunReport([], { ...context, sitemapDates, freshness });

    expect(report.sitemapDates).toEqual(sitemapDates);
    expect(report.freshness).toEqual(freshness);
  });

  it("reads a report file written before the reasons, the dates and the state existed", () => {
    const { unchangedBy: _reasons, ...pages } = buildRunReport([], context).pages;
    const old = { index: { ...buildRunReport([], context), pages } };

    const parsed = indexReportFileSchema.safeParse(JSON.parse(JSON.stringify(old)));

    expect(parsed.success).toBe(true);
    expect(parsed.data?.index?.pages.unchangedBy).toBeUndefined();
    expect(parsed.data?.index?.freshness).toBeUndefined();
  });
});

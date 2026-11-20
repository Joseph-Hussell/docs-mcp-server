/**
 * Tests for a run with a fake checker and fake report files: what `review`
 * returns for each event and what `finish` writes.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { REFRESH_DEFAULT_CONFIG } from "../refresh/config";
import type { StoredPage } from "../refresh/samePage";
import {
  noteSitemapXml,
  sitemapDateSkipsFetch,
  takeSitemapDates,
} from "../refresh/sitemapDates";
import { PageOutcome, type ScraperProgressEvent } from "../scraper/types";
import { PAGE_CHECKS_DEFAULT_CONFIG } from "./config";
import type { IndexReportFile, RunReport } from "./IndexReport";
import type { IndexReportFiles } from "./IndexReportFiles";
import { type IngestionJob, IngestionRun, type RunUpkeep } from "./IngestionRun";
import type { PageChecker, PageVerdict } from "./PageChecker";

const job: IngestionJob = {
  library: "supabase",
  version: "",
  sourceUrl: "https://supabase.com/docs/",
  isRefresh: false,
};

const keep: PageVerdict = { kind: "docs", kindProbability: 0.9, worth: 0.9, skip: false };
const skip: PageVerdict = {
  kind: "error",
  kindProbability: 0.43,
  worth: 0.07,
  skip: true,
};

/** A checker answering pages with `verdict` and chunks containing "agent" with 0.9. */
function fakeChecker(verdict: PageVerdict | null = keep, configured = true) {
  const checkPage = vi.fn(async (_text: string) => verdict);
  const checkChunks = vi.fn(async (texts: string[]) =>
    texts.map((text) => (text.includes("agent") ? 0.9 : 0.1)),
  );
  return {
    checker: { configured, checkPage, checkChunks } as unknown as PageChecker,
    checkPage,
    checkChunks,
  };
}

/** Report files recording the reports written; `read` gives `file`. */
function fakeReports(fail = false, file: IndexReportFile | null = null) {
  const write = (_library: string, _version: string, _report: RunReport) => {
    if (fail) throw Object.assign(new Error("disk full"), { code: "ENOSPC" });
  };
  const writeRefresh = vi.fn(write);
  const writeIndex = vi.fn(write);
  const read = vi.fn((_library: string, _version: string) => file);
  return {
    reports: { writeIndex, writeRefresh, read } as unknown as IndexReportFiles,
    writeIndex,
    writeRefresh,
  };
}

/** A Stored event for `url` with one chunk per text. */
function storedEvent(
  url: string,
  texts: string[] = ["body"],
  extra: Partial<ScraperProgressEvent> = {},
): ScraperProgressEvent {
  return {
    pagesScraped: 1,
    totalPages: 10,
    totalDiscovered: 10,
    pagesIndexed: 5,
    currentUrl: url,
    depth: 1,
    maxDepth: 3,
    outcome: PageOutcome.Stored,
    result: {
      url,
      title: `Title of ${url}`,
      sourceContentType: "text/html",
      contentType: "text/markdown",
      textContent: texts.join("\n"),
      links: [],
      errors: [],
      chunks: texts.map((content) => ({
        types: ["text"],
        content,
        section: { level: 1, path: ["A"] },
      })),
    },
    ...extra,
  };
}

/** An event of another outcome. */
function otherEvent(outcome: PageOutcome, pagesIndexed = 5): ScraperProgressEvent {
  return {
    ...storedEvent("https://supabase.com/docs/x"),
    outcome,
    result: null,
    pagesIndexed,
  };
}

function runWith(
  checker: PageChecker,
  reports: IndexReportFiles,
  overrides: Partial<IngestionJob> = {},
): IngestionRun {
  const times = [new Date("2026-11-19T20:00:00Z"), new Date("2026-11-19T20:05:00Z")];
  let call = 0;
  return new IngestionRun(
    { ...job, ...overrides },
    checker,
    reports,
    PAGE_CHECKS_DEFAULT_CONFIG,
    () => times[Math.min(call++, times.length - 1)],
  );
}

/** The report the run wrote with `writeIndex`. */
async function finishedReport(
  run: IngestionRun,
  writeIndex: ReturnType<typeof fakeReports>["writeIndex"],
) {
  await run.finish("completed");
  return writeIndex.mock.calls[0][2];
}

describe("IngestionRun", () => {
  it("returns a skipped page as Skipped without a result", async () => {
    const { checker, checkChunks } = fakeChecker(skip);
    const run = runWith(checker, fakeReports().reports);

    const event = await run.review(storedEvent("https://supabase.com/docs/bad"));

    expect(event.outcome).toBe(PageOutcome.Skipped);
    expect(event.result).toBeNull();
    expect(checkChunks).not.toHaveBeenCalled();
  });

  it("returns marked chunks as copies with agentText and leaves the event's chunks alone", async () => {
    const run = runWith(fakeChecker().checker, fakeReports().reports);
    const original = storedEvent("https://supabase.com/docs/a", [
      "Note for agents",
      "body",
    ]);

    const event = await run.review(original);

    expect(event.result?.chunks.map((chunk) => chunk.agentText)).toEqual([
      true,
      undefined,
    ]);
    expect(original.result?.chunks.map((chunk) => "agentText" in chunk)).toEqual([
      false,
      false,
    ]);
  });

  it("returns a page without marked chunks unchanged", async () => {
    const run = runWith(fakeChecker().checker, fakeReports().reports);
    const original = storedEvent("https://supabase.com/docs/a", ["body", "more"]);

    expect(await run.review(original)).toEqual(original);
  });

  it("reduces pagesIndexed by skipped pages without a stored copy only", async () => {
    const run = runWith(fakeChecker(skip).checker, fakeReports().reports);

    const fresh = await run.review(
      storedEvent("https://supabase.com/docs/a", ["x"], { pagesIndexed: 1 }),
    );
    const refreshed = await run.review(
      storedEvent("https://supabase.com/docs/b", ["x"], { pagesIndexed: 2, pageId: 7 }),
    );

    expect(fresh.pagesIndexed).toBe(0);
    expect(refreshed.pagesIndexed).toBe(1);
  });

  it("counts a page once when one of its two representations is skipped", async () => {
    const { checker, checkPage } = fakeChecker();
    checkPage.mockImplementation(async (text: string) =>
      text.includes("blocked") ? skip : keep,
    );
    const { reports, writeIndex } = fakeReports();
    const run = runWith(checker, reports);
    const url = "https://supabase.com/docs/a";
    const markdown = storedEvent(url, ["Note for agents"], {
      currentUrl: `${url}.md`,
      pagesIndexed: 1,
    });
    const html = storedEvent(url, ["blocked"], { pagesIndexed: 1 });

    const skippedFirst = await run.review(html);
    const keptSecond = await run.review({
      ...markdown,
      result: markdown.result && {
        ...markdown.result,
        sourceContentType: "text/markdown",
        isAdditionalRepresentation: true,
      },
    });
    const report = await finishedReport(run, writeIndex);

    expect(skippedFirst.pagesIndexed).toBe(0);
    expect(keptSecond.pagesIndexed).toBe(1);
    expect(report.pages).toMatchObject({ stored: 1, skippedByCheck: 0 });
    expect(report.pageCheck).toEqual({ ran: true, checked: 1, notChecked: 0 });
    expect(report.agentText).toMatchObject({ pages: 1, chunks: 1 });
  });

  it("returns events of other outcomes with only the pagesIndexed adjustment", async () => {
    const { checker } = fakeChecker(skip);
    const run = runWith(checker, fakeReports().reports);
    await run.review(
      storedEvent("https://supabase.com/docs/bad", ["x"], { pagesIndexed: 1 }),
    );

    for (const outcome of [
      PageOutcome.Failed,
      PageOutcome.Empty,
      PageOutcome.Unchanged,
      PageOutcome.Absent,
      PageOutcome.Skipped,
    ]) {
      const event = otherEvent(outcome, 4);
      expect
        .soft(await run.review(event), outcome)
        .toEqual({ ...event, pagesIndexed: 3 });
    }
  });

  it("counts a missing page as removed only when it had a stored copy", async () => {
    const { reports, writeIndex } = fakeReports();
    const run = runWith(fakeChecker().checker, reports);

    await run.review({ ...otherEvent(PageOutcome.Absent), deleted: true });
    await run.review({
      ...otherEvent(PageOutcome.Absent),
      currentUrl: "https://supabase.com/docs/never-stored",
    });

    const { pages } = await finishedReport(run, writeIndex);
    expect([pages.absent, pages.removed]).toEqual([2, 1]);
  });

  it("keeps a page the checker could not check and counts it as not checked", async () => {
    const { reports, writeIndex } = fakeReports();
    const run = runWith(fakeChecker(null).checker, reports);
    const original = storedEvent("https://supabase.com/docs/a");

    expect(await run.review(original)).toEqual(original);
    const report = await finishedReport(run, writeIndex);
    expect(report.pageCheck).toEqual({ ran: true, checked: 0, notChecked: 1 });
    expect(report.pages.stored).toBe(1);
  });

  it("keeps the page when the checker throws", async () => {
    const { checker, checkPage } = fakeChecker();
    checkPage.mockRejectedValueOnce(new Error("boom"));
    const run = runWith(checker, fakeReports().reports);
    const original = storedEvent("https://supabase.com/docs/a");

    await expect(run.review(original)).resolves.toEqual(original);
  });

  it("states that the check did not run without a decision model", async () => {
    const { reports, writeIndex } = fakeReports();
    const { checker, checkPage } = fakeChecker(keep, false);
    const run = runWith(checker, reports);

    await run.review(storedEvent("https://supabase.com/docs/a"));

    expect(checkPage).not.toHaveBeenCalled();
    expect((await finishedReport(run, writeIndex)).pageCheck.ran).toBe(false);
  });

  it("states that the check ran when a run with a decision model saw no page", async () => {
    const { reports, writeIndex } = fakeReports();
    const run = runWith(fakeChecker().checker, reports);

    expect((await finishedReport(run, writeIndex)).pageCheck.ran).toBe(true);
  });

  it("writes an index report for a scrape and a refresh report for a refresh", async () => {
    for (const isRefresh of [false, true]) {
      const { reports, writeIndex, writeRefresh } = fakeReports();
      const run = runWith(fakeChecker().checker, reports, { isRefresh });

      await run.finish("cancelled");

      const written = isRefresh ? writeRefresh : writeIndex;
      const unused = isRefresh ? writeIndex : writeRefresh;
      expect.soft(written).toHaveBeenCalledOnce();
      expect.soft(unused).not.toHaveBeenCalled();
      expect.soft(written.mock.calls[0][2]).toMatchObject({
        kind: isRefresh ? "refresh" : "index",
        status: "cancelled",
        startedAt: "2026-11-19T20:00:00.000Z",
        finishedAt: "2026-11-19T20:05:00.000Z",
      });
    }
  });

  it("records the source page's title whether the page is kept or skipped", async () => {
    for (const verdict of [keep, skip]) {
      const { reports, writeIndex } = fakeReports();
      const run = runWith(fakeChecker(verdict).checker, reports);

      await run.review(storedEvent("https://supabase.com/docs/other"));
      await run.review(storedEvent("https://supabase.com/docs"));

      expect
        .soft((await finishedReport(run, writeIndex)).sourceTitle, String(verdict.skip))
        .toBe("Title of https://supabase.com/docs");
    }
  });

  it("does not throw when the report cannot be written", async () => {
    const run = runWith(fakeChecker().checker, fakeReports(true).reports);

    await expect(run.finish("completed")).resolves.toBeUndefined();
  });
});

describe("IngestionRun with upkeep", () => {
  const url = "https://supabase.com/docs/a";
  const DAY = "2026-11-10 00:00:00";

  afterEach(() => {
    takeSitemapDates("supabase", "");
  });

  /** The stored copy of `storedEvent(pageUrl, texts)`. */
  function storedCopy(pageUrl: string, texts: string[] = ["body"]): StoredPage {
    return {
      title: `Title of ${pageUrl}`,
      chunks: texts.map((content) => ({
        content,
        path: ["A"],
        level: 1,
        types: ["text"],
      })),
    };
  }

  /** Upkeep whose reader gives the copies in `copies` by URL. */
  function upkeepWith(copies: Record<string, StoredPage> = {}) {
    const storedPage = vi.fn(
      async (
        _library: string,
        _version: string,
        pageUrl: string,
      ): Promise<StoredPage | null> => copies[pageUrl] ?? null,
    );
    const upkeep: RunUpkeep = { settings: REFRESH_DEFAULT_CONFIG, storedPage };
    return { upkeep, storedPage };
  }

  /** A run with upkeep; the clock reads 2026-11-19 20:00 and then 20:05. */
  function runWithUpkeep(
    checker: PageChecker,
    reports: IndexReportFiles,
    upkeep: RunUpkeep,
    overrides: Partial<IngestionJob> = {},
  ): IngestionRun {
    const times = [new Date("2026-11-19T20:00:00Z"), new Date("2026-11-19T20:05:00Z")];
    let call = 0;
    return new IngestionRun(
      { ...job, ...overrides },
      checker,
      reports,
      PAGE_CHECKS_DEFAULT_CONFIG,
      () => times[Math.min(call++, times.length - 1)],
      upkeep,
    );
  }

  /** A report file whose index run completed on 2026-11-15, so dates are used. */
  const recentFile = (sitemapDatesTrusted = true): IndexReportFile => ({
    index: {
      ...emptyReport("index"),
      freshness: {
        checkedAt: "2026-11-15T00:00:00.000Z",
        fullCheckAt: "2026-11-15T00:00:00.000Z",
        sitemapDatesTrusted,
      },
    },
  });

  /** A refresh of the page stored on 2026-11-10, which the sitemap dates 2026-11-01. */
  function datedRefresh(
    file: IndexReportFile | null,
    copies: Record<string, StoredPage>,
  ) {
    const { checker } = fakeChecker();
    const reports = fakeReports(false, file);
    const run = runWithUpkeep(checker, reports.reports, upkeepWith(copies).upkeep, {
      isRefresh: true,
      storedPages: [{ url, storedAt: DAY }],
    });
    noteSitemapXml(
      "supabase",
      "",
      `<urlset><url><loc>${url}</loc><lastmod>2026-11-01</lastmod></url></urlset>`,
    );
    return { run, ...reports };
  }

  it("returns a page equal to its stored copy as Unchanged without asking the checker", async () => {
    const { checker, checkPage } = fakeChecker();
    const { upkeep } = upkeepWith({ [url]: storedCopy(url) });
    const run = runWithUpkeep(checker, fakeReports().reports, upkeep);

    const event = await run.review(storedEvent(url));

    expect(event).toMatchObject({ outcome: PageOutcome.Unchanged, result: null });
    expect(checkPage).not.toHaveBeenCalled();
  });

  it("checks and returns a page that differs from its stored copy as before", async () => {
    const { checker, checkPage } = fakeChecker();
    const { upkeep } = upkeepWith({ [url]: storedCopy(url, ["old body"]) });
    const run = runWithUpkeep(checker, fakeReports().reports, upkeep);
    const original = storedEvent(url);

    expect(await run.review(original)).toEqual(original);
    expect(checkPage).toHaveBeenCalledOnce();
  });

  it("leaves the page as before when the stored copy cannot be read", async () => {
    const { upkeep, storedPage } = upkeepWith();
    storedPage.mockRejectedValueOnce(new Error("database locked"));
    const run = runWithUpkeep(fakeChecker().checker, fakeReports().reports, upkeep);
    const original = storedEvent(url);

    expect(await run.review(original)).toEqual(original);
  });

  it("compares no page and writes no state without upkeep", async () => {
    const { reports, writeIndex } = fakeReports();
    const run = runWith(fakeChecker().checker, reports);
    const original = storedEvent(url);

    expect(await run.review(original)).toEqual(original);
    const report = await finishedReport(run, writeIndex);
    expect(report.freshness).toBeUndefined();
    expect(report.sitemapDates).toBeUndefined();
  });

  it("reduces pagesIndexed by a page turned unchanged, not by one another representation wrote", async () => {
    const other = "https://supabase.com/docs/b";
    const { upkeep, storedPage } = upkeepWith();
    const run = runWithUpkeep(fakeChecker().checker, fakeReports().reports, upkeep);

    // a: the first representation is written, the second equals what it wrote.
    await run.review(storedEvent(url, ["body"], { pagesIndexed: 1 }));
    storedPage.mockImplementation(async (_library, _version, pageUrl) =>
      pageUrl === url || pageUrl === other ? storedCopy(pageUrl) : null,
    );
    const second = await run.review(
      storedEvent(url, ["body"], { currentUrl: `${url}.md`, pagesIndexed: 1 }),
    );
    // b: stored before the run and fetched unchanged.
    const unchanged = await run.review(storedEvent(other, ["body"], { pagesIndexed: 2 }));

    expect(second).toMatchObject({ outcome: PageOutcome.Unchanged, pagesIndexed: 1 });
    expect(unchanged).toMatchObject({ outcome: PageOutcome.Unchanged, pagesIndexed: 1 });
  });

  it("records an event the date skipped under its page, with the reason", async () => {
    const { run, writeRefresh } = datedRefresh(recentFile(), {});
    expect(
      sitemapDateSkipsFetch("supabase", "", { url: `${url}.md`, identityUrl: url }),
    ).toBe(true);

    await run.review({ ...otherEvent(PageOutcome.Unchanged), currentUrl: `${url}.md` });
    await run.finish("completed");

    const report = writeRefresh.mock.calls[0][2];
    expect(report.pages.unchangedBy).toEqual({
      siteAnswer: 0,
      sameContent: 0,
      sitemapDate: 1,
    });
    expect(report.sitemapDates).toEqual({
      used: true,
      stored: 1,
      dated: 1,
      skipped: 1,
      contradicted: 0,
    });
  });

  it("counts a changed page whose date is older than its stored copy as a contradiction", async () => {
    const { run, writeRefresh } = datedRefresh(null, { [url]: storedCopy(url, ["old"]) });

    await run.review(storedEvent(url, ["new"], { pageId: 7 }));
    await run.finish("completed");

    const report = writeRefresh.mock.calls[0][2];
    expect(report.sitemapDates).toMatchObject({
      used: false,
      notUsed: "fullCheck",
      contradicted: 1,
    });
    expect(report.freshness).toMatchObject({
      sitemapDatesTrusted: false,
      contradicted: 1,
    });
  });

  it("does not count a differing page that is not the refresh queue's own item", async () => {
    const { run, writeRefresh } = datedRefresh(null, { [url]: storedCopy(url, ["old"]) });

    await run.review(storedEvent(url, ["new"]));
    await run.finish("completed");

    expect(writeRefresh.mock.calls[0][2].sitemapDates).toMatchObject({ contradicted: 0 });
  });

  it("opens the dates with skipping allowed only when the file's state allows it", () => {
    const cases: Array<[label: string, file: IndexReportFile | null, skips: boolean]> = [
      ["recent full check", recentFile(), true],
      ["contradicted", recentFile(false), false],
      ["no full check on record", null, false],
    ];
    for (const [label, file, skips] of cases) {
      datedRefresh(file, {});
      expect.soft(sitemapDateSkipsFetch("supabase", "", { url }), label).toBe(skips);
      takeSitemapDates("supabase", "");
    }
  });

  it("writes sitemapDates for a refresh only", async () => {
    const { reports, writeIndex } = fakeReports(false, recentFile());
    const run = runWithUpkeep(fakeChecker().checker, reports, upkeepWith().upkeep);

    const report = await finishedReport(run, writeIndex);

    expect(report.sitemapDates).toBeUndefined();
  });

  it("writes the next state for each ending", async () => {
    const cases: Array<
      [status: "completed" | "failed" | "cancelled", isRefresh: boolean]
    > = [
      ["completed", false],
      ["failed", false],
      ["completed", true],
      ["cancelled", true],
    ];
    const results: Array<RunReport["freshness"]> = [];
    for (const [status, isRefresh] of cases) {
      const { reports, writeIndex, writeRefresh } = fakeReports(false, recentFile());
      const run = runWithUpkeep(fakeChecker().checker, reports, upkeepWith().upkeep, {
        isRefresh,
      });
      await run.finish(status);
      results.push((isRefresh ? writeRefresh : writeIndex).mock.calls[0][2].freshness);
    }

    expect(results).toEqual([
      {
        checkedAt: "2026-11-19T20:05:00.000Z",
        fullCheckAt: "2026-11-19T20:05:00.000Z",
        sitemapDatesTrusted: true,
      },
      undefined,
      {
        checkedAt: "2026-11-19T20:05:00.000Z",
        fullCheckAt: "2026-11-15T00:00:00.000Z",
        sitemapDatesTrusted: true,
      },
      recentFile().index?.freshness,
    ]);
  });

  it("trusts the dates again after a completed index run", async () => {
    const { reports, writeIndex } = fakeReports(false, recentFile(false));
    const run = runWithUpkeep(fakeChecker().checker, reports, upkeepWith().upkeep);

    const report = await finishedReport(run, writeIndex);

    expect(report.freshness?.sitemapDatesTrusted).toBe(true);
  });
});

/** An empty report of a run that completed on 2026-11-15. */
function emptyReport(kind: "index" | "refresh"): RunReport {
  const list = { total: 0, entries: [] };
  return {
    kind,
    library: "supabase",
    version: "",
    sourceUrl: job.sourceUrl,
    startedAt: "2026-11-15T00:00:00.000Z",
    finishedAt: "2026-11-15T00:00:00.000Z",
    status: "completed",
    pages: {
      stored: 0,
      unchanged: 0,
      absent: 0,
      removed: 0,
      empty: 0,
      unsupported: 0,
      failed: 0,
      skippedByCheck: 0,
    },
    pageCheck: { ran: false, checked: 0, notChecked: 0 },
    agentText: { pages: 0, chunks: 0, list },
    unfetched: 0,
    skippedByCheck: list,
    lowValue: list,
    failed: list,
    empty: list,
    absent: list,
  };
}

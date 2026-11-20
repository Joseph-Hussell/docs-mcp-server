/**
 * Tests for a run with a fake checker and fake report files: what `review`
 * returns for each event and what `finish` writes.
 */
import { describe, expect, it, vi } from "vitest";
import { PageOutcome, type ScraperProgressEvent } from "../scraper/types";
import { PAGE_CHECKS_DEFAULT_CONFIG } from "./config";
import type { RunReport } from "./IndexReport";
import type { IndexReportFiles } from "./IndexReportFiles";
import { type IngestionJob, IngestionRun } from "./IngestionRun";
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

/** Report files recording the reports written. */
function fakeReports(fail = false) {
  const write = (_library: string, _version: string, _report: RunReport) => {
    if (fail) throw Object.assign(new Error("disk full"), { code: "ENOSPC" });
  };
  const writeRefresh = vi.fn(write);
  const writeIndex = vi.fn(write);
  return {
    reports: { writeIndex, writeRefresh } as unknown as IndexReportFiles,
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

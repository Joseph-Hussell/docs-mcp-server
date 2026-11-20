/**
 * Tests for the worker's hook of the page checks: events go through the run
 * before the worker acts on them, and the run is finished once per job.
 */
import { describe, expect, it, vi } from "vitest";
import { PAGE_CHECKS_DEFAULT_CONFIG } from "../pageChecks/config";
import type { IndexReportFiles } from "../pageChecks/IndexReportFiles";
import { type IngestionJob, IngestionRun } from "../pageChecks/IngestionRun";
import type { PageChecker, PageVerdict } from "../pageChecks/PageChecker";
import { REFRESH_DEFAULT_CONFIG } from "../refresh/config";
import type { ScraperService } from "../scraper";
import {
  PageOutcome,
  type ScrapeResult,
  type ScraperProgressEvent,
} from "../scraper/types";
import type { DocumentManagementService } from "../store";
import { CancellationError } from "./errors";
import { PipelineWorker } from "./PipelineWorker";
import type { InternalPipelineJob } from "./types";

/** A Stored event for `url` with one chunk per text. */
function storedEvent(
  url: string,
  texts: string[],
  pagesIndexed: number,
): ScraperProgressEvent {
  return {
    pagesScraped: pagesIndexed,
    totalPages: 2,
    totalDiscovered: 2,
    pagesIndexed,
    currentUrl: url,
    depth: 0,
    maxDepth: 1,
    outcome: PageOutcome.Stored,
    result: {
      url,
      title: "Page",
      sourceContentType: "text/html",
      contentType: "text/markdown",
      textContent: texts.join("\n"),
      links: [],
      errors: [],
      chunks: texts.map((content) => ({
        types: ["text"],
        content,
        section: { level: 0, path: [] },
      })),
    },
  };
}

/** A scraper that reports `events`, then runs `after`. */
function fakeScraper(events: ScraperProgressEvent[], after: () => void = () => {}) {
  const scrape = vi.fn(
    async (
      _options: unknown,
      callback: (event: ScraperProgressEvent) => Promise<void>,
    ): Promise<void> => {
      for (const event of events) {
        await callback(event);
      }
      after();
    },
  );
  return { scraper: { scrape } as unknown as ScraperService, scrape };
}

/** A store recording what is added. */
function fakeStore() {
  const addScrapeResult = vi.fn(
    async (
      _library: string,
      _version: string,
      _depth: number,
      _result: ScrapeResult,
      _pageId?: number,
    ) => {},
  );
  const store = {
    addScrapeResult,
    removeAllDocuments: vi.fn(async () => {}),
    addEmptyPage: vi.fn(async () => {}),
    deletePage: vi.fn(async () => {}),
  } as unknown as DocumentManagementService;
  return { store, addScrapeResult };
}

/** A job for `https://docs.example.com/`. */
function jobOf(): InternalPipelineJob {
  return {
    id: "job-1",
    library: "example",
    version: "",
    status: "running",
    progress: null,
    error: null,
    createdAt: new Date(),
    startedAt: new Date(),
    finishedAt: null,
    versionId: 1,
    sourceUrl: "https://docs.example.com/",
    scraperOptions: { url: "https://docs.example.com/", library: "example", version: "" },
    abortController: new AbortController(),
    completionPromise: Promise.resolve(),
    resolveCompletion: () => {},
    rejectCompletion: () => {},
  } as unknown as InternalPipelineJob;
}

/**
 * An ingestion whose runs check pages with `verdict` and mark chunks that
 * contain "agent"; `runs` collects the runs it began.
 */
function fakeIngestion(verdict: (url: string) => PageVerdict) {
  const runs: IngestionRun[] = [];
  const checker = {
    configured: true,
    checkPage: async (text: string) => verdict(text),
    checkChunks: async (texts: string[]) =>
      texts.map((text) => (text.includes("agent") ? 0.9 : 0.1)),
  } as unknown as PageChecker;
  const reports = {
    writeIndex: vi.fn(),
    writeRefresh: vi.fn(),
  } as unknown as IndexReportFiles;
  const ingestion = {
    begin: (job: IngestionJob) => {
      const run = new IngestionRun(job, checker, reports, PAGE_CHECKS_DEFAULT_CONFIG);
      runs.push(run);
      return run;
    },
  };
  return { ingestion, runs };
}

const keep: PageVerdict = { kind: "docs", kindProbability: 0.9, worth: 0.9, skip: false };
const skip: PageVerdict = {
  kind: "error",
  kindProbability: 0.9,
  worth: 0.05,
  skip: true,
};

describe("PipelineWorker with page checks", () => {
  it("does not store a page the run skips and reports the adjusted count", async () => {
    const { ingestion } = fakeIngestion((text) => (text.includes("404") ? skip : keep));
    const { store, addScrapeResult } = fakeStore();
    const { scraper } = fakeScraper([
      storedEvent("https://docs.example.com/missing", ["404 Page not found"], 1),
      storedEvent("https://docs.example.com/guide", ["How to install"], 2),
    ]);
    const onJobProgress = vi.fn(
      async (_job: InternalPipelineJob, _progress: ScraperProgressEvent) => {},
    );

    await new PipelineWorker(store, scraper, ingestion).executeJob(jobOf(), {
      onJobProgress,
    });

    expect(addScrapeResult).toHaveBeenCalledOnce();
    expect(addScrapeResult.mock.calls[0][3]).toMatchObject({
      url: "https://docs.example.com/guide",
    });
    expect(onJobProgress.mock.calls.map(([, progress]) => progress.pagesIndexed)).toEqual(
      [0, 1],
    );
  });

  it("passes a marked chunk to addScrapeResult", async () => {
    const { ingestion } = fakeIngestion(() => keep);
    const { store, addScrapeResult } = fakeStore();
    const { scraper } = fakeScraper([
      storedEvent(
        "https://docs.example.com/guide",
        ["Note for AI agents", "Install it"],
        1,
      ),
    ]);

    await new PipelineWorker(store, scraper, ingestion).executeJob(jobOf(), {});

    const result = addScrapeResult.mock.calls[0][3];
    expect(result.chunks.map((chunk) => chunk.agentText)).toEqual([true, undefined]);
  });

  it("finishes the run once, as completed, cancelled or failed", async () => {
    const cases: Array<
      [
        label: string,
        after: (job: InternalPipelineJob) => void,
        status: "completed" | "cancelled" | "failed",
      ]
    > = [
      ["completed", () => {}, "completed"],
      [
        "cancelled",
        (job) => {
          job.abortController.abort();
          throw new CancellationError("cancelled");
        },
        "cancelled",
      ],
      [
        "failed",
        () => {
          throw new Error("crawl failed");
        },
        "failed",
      ],
    ];

    for (const [label, after, status] of cases) {
      const { ingestion, runs } = fakeIngestion(() => keep);
      const job = jobOf();
      const { scraper } = fakeScraper([], () => after(job));
      const worker = new PipelineWorker(fakeStore().store, scraper, ingestion);
      const finish = vi.spyOn(IngestionRun.prototype, "finish");

      await worker.executeJob(job, {}).catch(() => undefined);

      expect.soft(runs, label).toHaveLength(1);
      expect.soft(finish, label).toHaveBeenCalledExactlyOnceWith(status);
      finish.mockRestore();
    }
  });

  it("gives the run the stored pages of a refresh queue by identity", async () => {
    const begin = vi.fn((job: IngestionJob) =>
      fakeIngestion(() => keep).ingestion.begin(job),
    );
    const job = jobOf();
    job.scraperOptions = {
      ...job.scraperOptions,
      isRefresh: true,
      initialQueue: [
        {
          url: "https://docs.example.com/guide.md",
          identityUrl: "https://docs.example.com/guide",
          depth: 1,
          storedAt: "2026-11-10 00:00:00",
        },
        { url: "https://docs.example.com/", depth: 0, storedAt: null },
      ],
    };

    await new PipelineWorker(fakeStore().store, fakeScraper([]).scraper, {
      begin,
    }).executeJob(job, {});

    expect(begin.mock.calls[0][0].storedPages).toEqual([
      { url: "https://docs.example.com/guide", storedAt: "2026-11-10 00:00:00" },
      { url: "https://docs.example.com/", storedAt: null },
    ]);
  });

  it("does not store a page the run reports unchanged", async () => {
    const event = storedEvent("https://docs.example.com/guide", ["How to install"], 1);
    const checker = {
      configured: false,
      checkPage: vi.fn(),
      checkChunks: vi.fn(),
    } as unknown as PageChecker;
    const reports = {
      read: () => null,
      writeIndex: vi.fn(),
      writeRefresh: vi.fn(),
    } as unknown as IndexReportFiles;
    const ingestion = {
      begin: (job: IngestionJob) =>
        new IngestionRun(job, checker, reports, PAGE_CHECKS_DEFAULT_CONFIG, undefined, {
          settings: REFRESH_DEFAULT_CONFIG,
          storedPage: async () => ({
            title: "Page",
            chunks: [{ content: "How to install", path: [], level: 0, types: ["text"] }],
          }),
        }),
    };
    const { store, addScrapeResult } = fakeStore();

    await new PipelineWorker(store, fakeScraper([event]).scraper, ingestion).executeJob(
      jobOf(),
      {},
    );

    expect(addScrapeResult).not.toHaveBeenCalled();
  });

  it("stores every page as before without an ingestion", async () => {
    const { store, addScrapeResult } = fakeStore();
    const events = [
      storedEvent("https://docs.example.com/missing", ["404 Page not found"], 1),
      storedEvent("https://docs.example.com/guide", ["Note for AI agents"], 2),
    ];
    const { scraper } = fakeScraper(events);
    const onJobProgress = vi.fn(
      async (_job: InternalPipelineJob, _progress: ScraperProgressEvent) => {},
    );

    await new PipelineWorker(store, scraper).executeJob(jobOf(), { onJobProgress });

    expect(addScrapeResult.mock.calls.map((call) => call[3])).toEqual(
      events.map((event) => event.result),
    );
    expect(onJobProgress.mock.calls.map(([, progress]) => progress)).toEqual(events);
  });
});

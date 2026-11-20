/**
 * One index or refresh run as the page checks see it: it reviews every progress
 * event before the worker acts on it, checks the pages with content, and
 * writes the run's report when the run ends.
 */
import { PageOutcome, type ScraperProgressEvent } from "../scraper/types";
import type { Chunk } from "../splitter/types";
import { logger } from "../utils/logger";
import { MimeTypeUtils } from "../utils/mimeTypeUtils";
import type { PageCheckSettings } from "./config";
import { buildRunReport, comparableUrl, type PageRecord } from "./IndexReport";
import type { IndexReportFiles } from "./IndexReportFiles";
import type { PageChecker, PageVerdict } from "./PageChecker";
import { KIND_NAMES } from "./questions";
import { takeSitemapSeeds } from "./sitemapSeeds";

/** The job a run belongs to. */
export interface IngestionJob {
  /** The library as the job names it. */
  library: string;
  /** The version; `""` for the unversioned one. */
  version: string;
  /** The URL the library is indexed from. */
  sourceUrl: string;
  /** Whether the job refreshes a stored version. */
  isRefresh: boolean;
}

/** Reviews the pages of one run and writes its report. */
export class IngestionRun {
  private readonly job: IngestionJob;
  private readonly checker: PageChecker;
  private readonly reports: IndexReportFiles;
  private readonly settings: PageCheckSettings;
  private readonly now: () => Date;
  private readonly startedAt: Date;
  private readonly records: PageRecord[] = [];
  /** Answers about chunk texts, shared by the pages of this run. */
  private readonly chunkCache = new Map<string, number>();
  /** Pages this run kept in at least one representation. */
  private readonly keptPages = new Set<string>();
  /**
   * Pages this run skipped that have no stored copy and no kept representation;
   * their number is subtracted from `pagesIndexed`.
   */
  private readonly skippedWithoutCopy = new Set<string>();
  private sourceTitle: string | undefined;
  private lastEvent: { totalDiscovered: number; totalPages: number } | undefined;
  private finished = false;
  private checksConfigured: boolean;

  /**
   * @param job The job the run belongs to.
   * @param checker Asks the decision model about pages and chunks.
   * @param reports Where the report is written.
   * @param settings The `pageChecks` section: the agent-text and low-value
   *   thresholds and the list length.
   * @param now The clock; the system clock by default.
   */
  constructor(
    job: IngestionJob,
    checker: PageChecker,
    reports: IndexReportFiles,
    settings: PageCheckSettings,
    now: () => Date = () => new Date(),
  ) {
    this.job = job;
    this.checker = checker;
    this.reports = reports;
    this.settings = settings;
    this.now = now;
    this.startedAt = now();
    this.checksConfigured = checker.configured;
  }

  /**
   * Checks a `Stored` event and records every event. A page the check skips
   * comes back as `Skipped` without a result; chunks marked as addressed to AI
   * agents come back as copies with `agentText`. Every returned event has
   * `pagesIndexed` reduced by the pages this run skipped that have no stored
   * copy and no kept representation. Never throws.
   * @param event The scraper's event.
   * @returns The event the worker acts on.
   */
  async review(event: ScraperProgressEvent): Promise<ScraperProgressEvent> {
    this.lastEvent = {
      totalDiscovered: event.totalDiscovered,
      totalPages: event.totalPages,
    };
    let reviewed = event;
    try {
      reviewed = await this.check(event);
    } catch (error) {
      logger.debug(`Page check of ${event.currentUrl} failed: ${String(error)}`);
      if (event.result !== null) {
        this.keptPages.add(event.result.url);
        this.skippedWithoutCopy.delete(event.result.url);
      }
      this.records.push(
        this.recordOf(event, event.result === null ? {} : { check: "notChecked" }),
      );
    }
    return {
      ...reviewed,
      pagesIndexed: Math.max(0, reviewed.pagesIndexed - this.skippedWithoutCopy.size),
    };
  }

  /**
   * Builds the report and writes it: an index run's replaces the version's
   * earlier reports, a refresh run's keeps the index run's. Only the first call
   * writes. Never throws.
   * @param status How the run ended.
   */
  async finish(status: "completed" | "failed" | "cancelled"): Promise<void> {
    if (this.finished) {
      return;
    }
    this.finished = true;
    const { library, version, sourceUrl, isRefresh } = this.job;
    try {
      const report = buildRunReport(this.records, {
        kind: isRefresh ? "refresh" : "index",
        library,
        version,
        sourceUrl,
        sourceTitle: this.sourceTitle,
        startedAt: this.startedAt,
        finishedAt: this.now(),
        status,
        lastEvent: this.lastEvent,
        checksConfigured: this.checksConfigured || this.checker.configured,
        sitemap: takeSitemapSeeds(library, version),
        listLimit: this.settings.listLimit,
        lowValueThreshold: this.settings.lowValueThreshold,
      });
      if (isRefresh) {
        this.reports.writeRefresh(library, version, report);
      } else {
        this.reports.writeIndex(library, version, report);
      }
      logger.info(`📋 Wrote the index report of ${library}@${version || "latest"}`);
    } catch (error) {
      logger.warn(
        `⚠️  Could not write the index report of ${library}@${version || "latest"}: ${errorCode(error)}`,
      );
    }
  }

  /** Records an event and, for a page with content, runs the checks. */
  private async check(event: ScraperProgressEvent): Promise<ScraperProgressEvent> {
    const { result } = event;
    if (event.outcome !== PageOutcome.Stored || result === null) {
      this.records.push(this.recordOf(event, {}));
      return event;
    }
    if (this.isSourceUrl(event.currentUrl) || this.isSourceUrl(result.url)) {
      this.sourceTitle = result.title;
    }
    if (!this.checker.configured) {
      this.records.push(this.recordOf(event, { check: "unconfigured" }));
      return event;
    }
    this.checksConfigured = true;

    const verdict = await this.checker.checkPage(result.textContent);
    if (verdict?.skip) {
      const storedCopyKept = event.pageId !== undefined;
      if (!storedCopyKept && !this.keptPages.has(result.url)) {
        this.skippedWithoutCopy.add(result.url);
      }
      this.records.push(
        this.recordOf(event, {
          check: "checked",
          verdict: verdictOf(verdict),
          skippedByCheck: true,
          storedCopyKept,
        }),
      );
      logger.info(
        `🚫 Page check skipped ${result.url}: ${KIND_NAMES[verdict.kind]} (${verdict.kindProbability.toFixed(2)}), worth indexing ${verdict.worth.toFixed(2)}${storedCopyKept ? ", stored copy kept" : ""}`,
      );
      return { ...event, outcome: PageOutcome.Skipped, result: null };
    }

    this.keptPages.add(result.url);
    this.skippedWithoutCopy.delete(result.url);
    const probabilities = await this.checker.checkChunks(
      result.chunks.map((chunk) => chunk.content),
      this.chunkCache,
    );
    let marked = 0;
    const chunks = result.chunks.map((chunk, index): Chunk => {
      const probability = probabilities[index];
      if (
        probability === null ||
        probability === undefined ||
        probability < this.settings.agentTextThreshold
      ) {
        return chunk;
      }
      marked++;
      return { ...chunk, agentText: true };
    });
    this.records.push(
      this.recordOf(event, {
        check: verdict === null ? "notChecked" : "checked",
        ...(verdict === null ? {} : { verdict: verdictOf(verdict) }),
        agentTextChunks: marked,
      }),
    );
    if (marked === 0) {
      return event;
    }
    logger.debug(`Marked ${marked} chunks of ${result.url} as addressed to AI agents`);
    return { ...event, result: { ...result, chunks } };
  }

  /** A record of an event with the check's findings. */
  private recordOf(
    event: ScraperProgressEvent,
    findings: Omit<PageRecord, "url" | "resultUrl" | "outcome">,
  ): PageRecord {
    const page = event.result ?? event.emptyPage;
    return {
      url: event.currentUrl,
      ...(page
        ? {
            resultUrl: page.url,
            markdown: MimeTypeUtils.isMarkdown(page.sourceContentType ?? ""),
            ...(page.isAdditionalRepresentation === true ? { additional: true } : {}),
          }
        : {}),
      outcome: event.outcome,
      ...(event.deleted === true ? { removed: true } : {}),
      ...findings,
    };
  }

  /** Whether a URL is the job's source URL, compared without fragment and trailing slash. */
  private isSourceUrl(url: string): boolean {
    return comparableUrl(url) === comparableUrl(this.job.sourceUrl);
  }
}

/** The verdict's answers as a record keeps them. */
function verdictOf(verdict: PageVerdict): NonNullable<PageRecord["verdict"]> {
  return {
    kind: verdict.kind,
    kindProbability: verdict.kindProbability,
    worth: verdict.worth,
  };
}

/** The file system's error code, never the error's text. */
function errorCode(error: unknown): string {
  if (typeof error === "object" && error !== null && "code" in error) {
    const code = (error as { code: unknown }).code;
    if (typeof code === "string") return code;
  }
  return error instanceof Error ? error.name : "unknown error";
}

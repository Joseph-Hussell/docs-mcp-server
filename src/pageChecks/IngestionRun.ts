/**
 * One index or refresh run as the page checks see it: it reviews every progress
 * event before the worker acts on it, checks the pages with content, and
 * writes the run's report when the run ends.
 */
import type { RefreshConfig } from "../refresh/config";
import {
  type Freshness,
  freshnessOf,
  nextFreshness,
  usesSitemapDates,
} from "../refresh/freshness";
import { type StoredPage, samePage } from "../refresh/samePage";
import {
  datedOlder,
  openSitemapDates,
  skippedIdentity,
  takeSitemapDates,
} from "../refresh/sitemapDates";
import { PageOutcome, type ScraperProgressEvent } from "../scraper/types";
import type { Chunk } from "../splitter/types";
import { logger } from "../utils/logger";
import { MimeTypeUtils } from "../utils/mimeTypeUtils";
import type { PageCheckSettings } from "./config";
import {
  buildRunReport,
  comparableUrl,
  type IndexReportFile,
  type PageRecord,
  type SitemapDatesReport,
} from "./IndexReport";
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
  /**
   * The pages of a refresh queue, by identity, with the time their stored copy
   * was written (`pages.updated_at`).
   */
  storedPages?: { url: string; storedAt?: string | null }[];
}

/**
 * What a run needs to compare pages with their stored copies, skip fetches by
 * sitemap date and keep the state of the version's checks.
 */
export interface RunUpkeep {
  /** The `refresh` section. */
  settings: RefreshConfig;
  /**
   * Reads the stored copy of a page.
   * @returns The page, or `null` when none is stored.
   */
  storedPage: (
    library: string,
    version: string,
    url: string,
  ) => Promise<StoredPage | null>;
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
  private readonly upkeep: RunUpkeep | undefined;
  /**
   * Pages this run turned into `Unchanged` and has not written in another
   * representation; their number is subtracted from `pagesIndexed`.
   */
  private readonly unchangedWithoutWrite = new Set<string>();
  /** Fetched pages that changed although their sitemap date is older than their stored copy. */
  private readonly contradictions = new Set<string>();
  /** The state of the version's checks when the run began; set with `upkeep`. */
  private freshness: Freshness | undefined;
  /** For a refresh with `upkeep`: whether dates are used, and why not. */
  private datesDecision: Pick<SitemapDatesReport, "used" | "notUsed"> | undefined;

  /**
   * @param job The job the run belongs to.
   * @param checker Asks the decision model about pages and chunks.
   * @param reports Where the report is written.
   * @param settings The `pageChecks` section: the agent-text and low-value
   *   thresholds and the list length.
   * @param now The clock; the system clock by default.
   * @param upkeep The `refresh` settings and the reader of stored pages; without
   *   it, pages are not compared with their stored copies, no fetch is skipped by
   *   sitemap date and the report carries no state of the version's checks.
   */
  constructor(
    job: IngestionJob,
    checker: PageChecker,
    reports: IndexReportFiles,
    settings: PageCheckSettings,
    now: () => Date = () => new Date(),
    upkeep?: RunUpkeep,
  ) {
    this.job = job;
    this.checker = checker;
    this.reports = reports;
    this.settings = settings;
    this.now = now;
    this.startedAt = now();
    this.checksConfigured = checker.configured;
    this.upkeep = upkeep;
    if (upkeep !== undefined) {
      this.openUpkeep(upkeep);
    }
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
        this.keep(event.result.url);
      }
      this.records.push(
        this.recordOf(event, event.result === null ? {} : { check: "notChecked" }),
      );
    }
    return {
      ...reviewed,
      pagesIndexed: Math.max(
        0,
        reviewed.pagesIndexed -
          this.skippedWithoutCopy.size -
          this.unchangedWithoutWrite.size,
      ),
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
      const finishedAt = this.now();
      const report = buildRunReport(this.records, {
        kind: isRefresh ? "refresh" : "index",
        library,
        version,
        sourceUrl,
        sourceTitle: this.sourceTitle,
        startedAt: this.startedAt,
        finishedAt,
        status,
        lastEvent: this.lastEvent,
        checksConfigured: this.checksConfigured || this.checker.configured,
        sitemap: takeSitemapSeeds(library, version),
        listLimit: this.settings.listLimit,
        lowValueThreshold: this.settings.lowValueThreshold,
        ...this.upkeepContext(status, finishedAt),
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
      this.records.push(this.recordOfOther(event));
      return event;
    }
    if (this.isSourceUrl(event.currentUrl) || this.isSourceUrl(result.url)) {
      this.sourceTitle = result.title;
    }
    if (await this.equalsStoredCopy(event)) {
      if (!this.keptPages.has(result.url)) {
        // The page has a stored copy, so it is subtracted as unchanged only.
        this.skippedWithoutCopy.delete(result.url);
        this.unchangedWithoutWrite.add(result.url);
      }
      this.records.push({
        ...this.recordOf(event, { unchangedBy: "sameContent" }),
        outcome: PageOutcome.Unchanged,
      });
      logger.debug(`Unchanged content, not stored again: ${result.url}`);
      return { ...event, outcome: PageOutcome.Unchanged, result: null };
    }
    if (!this.checker.configured) {
      this.keep(result.url);
      this.records.push(this.recordOf(event, { check: "unconfigured" }));
      return event;
    }
    this.checksConfigured = true;

    const verdict = await this.checker.checkPage(result.textContent);
    if (verdict?.skip) {
      const storedCopyKept = event.pageId !== undefined;
      // A page another representation found unchanged has a stored copy and
      // is already subtracted once.
      if (
        !storedCopyKept &&
        !this.keptPages.has(result.url) &&
        !this.unchangedWithoutWrite.has(result.url)
      ) {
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

    this.keep(result.url);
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

  /** Notes that this run writes a page in at least one representation. */
  private keep(url: string): void {
    this.keptPages.add(url);
    this.skippedWithoutCopy.delete(url);
    this.unchangedWithoutWrite.delete(url);
  }

  /**
   * Reads the version's state of checks and, for a refresh, decides whether
   * sitemap dates are used and opens their state. The state is always opened
   * for a refresh, with skipping allowed only when dates are used, so that
   * contradictions are counted in a full check too.
   */
  private openUpkeep(upkeep: RunUpkeep): void {
    const { library, version, isRefresh } = this.job;
    let file: IndexReportFile | null = null;
    try {
      file = this.reports.read(library, version);
    } catch (error) {
      logger.debug(
        `Could not read the index report of ${library}@${version || "latest"}: ${String(error)}`,
      );
    }
    this.freshness = freshnessOf(file);
    if (!isRefresh) {
      return;
    }
    const decision = usesSitemapDates(this.freshness, upkeep.settings, this.startedAt);
    this.datesDecision = decision.used
      ? { used: true }
      : { used: false, notUsed: decision.notUsed };
    openSitemapDates(library, version, {
      skip: decision.used,
      marginMs: upkeep.settings.sitemapDateMarginHours * 60 * 60 * 1000,
      storedPages: this.job.storedPages ?? [],
    });
  }

  /**
   * Whether a `Stored` event's page has the title and chunks of its stored
   * copy. A page that differs from an existing copy although its sitemap date
   * is older than that copy is counted as a contradiction. A read that fails
   * leaves the page as it is.
   */
  private async equalsStoredCopy(event: ScraperProgressEvent): Promise<boolean> {
    const { result } = event;
    if (this.upkeep === undefined || result === null) {
      return false;
    }
    const { library, version } = this.job;
    let stored: StoredPage | null;
    try {
      stored = await this.upkeep.storedPage(library, version, result.url);
    } catch (error) {
      logger.debug(`Could not read the stored copy of ${result.url}: ${String(error)}`);
      return false;
    }
    if (stored === null) {
      return false;
    }
    if (samePage(result, stored)) {
      return true;
    }
    // Counted only for the refresh queue's own item (it carries the stored
    // page's id): that is the stored representation fetched again. A further
    // representation, or the page's other URL found through the sitemap,
    // differs from the stored copy without the page having changed.
    if (
      event.pageId !== undefined &&
      result.isAdditionalRepresentation !== true &&
      datedOlder(library, version, result.url)
    ) {
      this.contradictions.add(comparableUrl(result.url));
    }
    return false;
  }

  /**
   * A record of an event without a page to check. A page the sitemap date
   * skipped is recorded under its identity, so its queued Markdown URL and its
   * page URL count as one page.
   */
  private recordOfOther(event: ScraperProgressEvent): PageRecord {
    const record = this.recordOf(event, {});
    if (event.outcome !== PageOutcome.Unchanged || this.upkeep === undefined) {
      return record;
    }
    const identity = skippedIdentity(
      this.job.library,
      this.job.version,
      event.currentUrl,
    );
    return identity === undefined
      ? record
      : { ...record, resultUrl: identity, unchangedBy: "sitemapDate" };
  }

  /**
   * Closes the sitemap dates' state and, with `upkeep`, gives the report's
   * `sitemapDates` part (a refresh only) and the next state of the checks.
   */
  private upkeepContext(
    status: "completed" | "failed" | "cancelled",
    finishedAt: Date,
  ): { sitemapDates?: SitemapDatesReport; freshness?: Freshness } {
    const { library, version, isRefresh } = this.job;
    const counts = takeSitemapDates(library, version);
    if (this.freshness === undefined) {
      return {};
    }
    const usedDates = this.datesDecision?.used === true;
    const contradicted = this.contradictions.size;
    const freshness = nextFreshness(this.freshness, {
      kind: isRefresh ? "refresh" : "index",
      status,
      finishedAt,
      usedDates,
      contradicted,
    });
    const storedPages = new Set(
      (this.job.storedPages ?? []).map((page) => comparableUrl(page.url)),
    );
    return {
      ...(isRefresh && this.datesDecision !== undefined
        ? {
            sitemapDates: {
              ...this.datesDecision,
              stored: storedPages.size,
              dated: counts?.dated ?? 0,
              skipped: counts?.skipped ?? 0,
              contradicted,
            },
          }
        : {}),
      ...(freshness === undefined ? {} : { freshness }),
    };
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

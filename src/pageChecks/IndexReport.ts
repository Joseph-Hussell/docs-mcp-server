/**
 * The report of one index or refresh run: what the run kept, skipped and
 * missed. {@link buildRunReport} turns the records a run made of its pages into
 * the report; it is a pure function, so the counts and lists are tested
 * without a crawl.
 */
import { z } from "zod";
import { PageOutcome } from "../scraper/types";
import { normalizeUrl } from "../utils/url";
import { PAGE_KINDS, type PageKind } from "./questions";
import type { SitemapSeeds } from "./sitemapSeeds";

/** A list cut to `listLimit` entries, with the full count. */
function listOf<T extends z.ZodType>(entry: T) {
  return z.object({ total: z.number(), entries: z.array(entry) });
}

const skippedPageSchema = z.object({
  url: z.string(),
  kind: z.enum(PAGE_KINDS),
  kindProbability: z.number(),
  worth: z.number(),
  /** Whether a stored copy of the page was kept (a refresh). */
  storedCopyKept: z.boolean(),
});

/**
 * Schema of the state of a version's checks, carried forward from run to run.
 * Absent in report files written before scheduled refresh existed.
 */
export const freshnessSchema = z.object({
  /** ISO time the last completed index or refresh run ended. */
  checkedAt: z.string().optional(),
  /** ISO time the last completed run that fetched every stored page ended. */
  fullCheckAt: z.string().optional(),
  /** False once a refresh found a page that changed although its sitemap date is older. */
  sitemapDatesTrusted: z.boolean(),
  /** The pages that refresh counted, while the dates are not trusted. */
  contradicted: z.number().optional(),
});

/** Schema of a refresh run's use of sitemap dates. */
export const sitemapDatesSchema = z.object({
  /** Whether the run skipped fetches by sitemap date. */
  used: z.boolean(),
  /** Why dates were not used: turned off, a full check was due, or contradicted earlier. */
  notUsed: z.enum(["setting", "fullCheck", "untrusted"]).optional(),
  /** Stored pages of the version when the run began. */
  stored: z.number(),
  /** Stored pages the sitemap dates. */
  dated: z.number(),
  /** Pages not fetched because of their date. */
  skipped: z.number(),
  /** Fetched pages that changed although their date lies before their stored copy. */
  contradicted: z.number(),
});

/** Schema of one run's report, as written to and read from a report file. */
export const runReportSchema = z.object({
  /** `index` for a scrape, `refresh` for a refresh. */
  kind: z.enum(["index", "refresh"]),
  /** The library as named by the job. */
  library: z.string(),
  /** The version; `""` for the unversioned one. */
  version: z.string(),
  sourceUrl: z.string(),
  /** The title of the page at the source URL, kept or skipped; absent when no such page was fetched. */
  sourceTitle: z.string().optional(),
  /** ISO time the run started. */
  startedAt: z.string(),
  /** ISO time the run ended. */
  finishedAt: z.string(),
  status: z.enum(["completed", "failed", "cancelled"]),
  /**
   * Pages by outcome, each page once however many representations of it the
   * run fetched. A page skipped by the page check counts only in `skippedByCheck`.
   */
  pages: z.object({
    stored: z.number(),
    unchanged: z.number(),
    absent: z.number(),
    /** The part of `absent` that removed a stored page (a refresh). */
    removed: z.number(),
    empty: z.number(),
    unsupported: z.number(),
    failed: z.number(),
    skippedByCheck: z.number(),
    /** Why pages were unchanged; absent in reports written before it was counted. */
    unchangedBy: z
      .object({
        /** The site answered "not modified" to the stored ETag. */
        siteAnswer: z.number(),
        /** The fetched page had the title and chunks of its stored copy. */
        sameContent: z.number(),
        /** The page was not fetched because of its sitemap date. */
        sitemapDate: z.number(),
      })
      .optional(),
  }),
  /** Whether a decision model checked pages, and how many pages were or were not checked. */
  pageCheck: z.object({ ran: z.boolean(), checked: z.number(), notChecked: z.number() }),
  /** Kept pages and their chunks with text addressed to AI agents. */
  agentText: z.object({
    pages: z.number(),
    chunks: z.number(),
    list: listOf(z.object({ url: z.string(), chunks: z.number() })),
  }),
  /** Discovered URLs the page limit left unfetched. */
  unfetched: z.number(),
  /** Coverage of the sitemap's URLs; absent when the crawl took none from a sitemap. */
  sitemap: z
    .object({
      listed: z.number(),
      admitted: z.number(),
      indexed: z.number(),
      notIndexed: listOf(z.object({ url: z.string(), reason: z.string() })),
    })
    .optional(),
  skippedByCheck: listOf(skippedPageSchema),
  lowValue: listOf(z.object({ url: z.string(), worth: z.number() })),
  failed: listOf(z.string()),
  empty: listOf(z.string()),
  /** URLs that answered "not found": broken links, stale sitemap entries, pages removed by a refresh. */
  absent: listOf(z.string()),
  /** A refresh run's use of sitemap dates; absent for an index run and in older reports. */
  sitemapDates: sitemapDatesSchema.optional(),
  /** The state of the version's checks after this run; absent in older reports. */
  freshness: freshnessSchema.optional(),
});

/** The report of one run. */
export type RunReport = z.infer<typeof runReportSchema>;

/** Schema of a report file: the last index run and the last refresh run of a version. */
export const indexReportFileSchema = z.object({
  index: runReportSchema.optional(),
  refresh: runReportSchema.optional(),
});

/** A version's report file. */
export type IndexReportFile = z.infer<typeof indexReportFileSchema>;

/** The state of a version's checks. */
export type FreshnessState = z.infer<typeof freshnessSchema>;

/** A refresh run's use of sitemap dates. */
export type SitemapDatesReport = z.infer<typeof sitemapDatesSchema>;

/** What a run recorded about one progress event. */
export interface PageRecord {
  /** The queued URL (`currentUrl`). */
  url: string;
  /** The URL of the processed page, when there is one. */
  resultUrl?: string;
  /** The outcome the scraper reported. */
  outcome: PageOutcome;
  /** For a page with content: whether the page check ran, could not run, or had no decision model. */
  check?: "checked" | "notChecked" | "unconfigured";
  /** The page check's answers, when it ran. */
  verdict?: { kind: PageKind; kindProbability: number; worth: number };
  /** Set when the page check left the page out. */
  skippedByCheck?: boolean;
  /** Whether a stored copy of a skipped page was kept. */
  storedCopyKept?: boolean;
  /** Chunks of the kept page marked as addressed to AI agents. */
  agentTextChunks?: number;
  /** Set when a page that was not found had a stored copy, which the worker removes. */
  removed?: boolean;
  /** Whether the fetched source is Markdown the site publishes. */
  markdown?: boolean;
  /** Set when the crawl had already stored another representation of the page in this run. */
  additional?: boolean;
  /**
   * Why an `Unchanged` page was unchanged: the site's answer to the stored
   * ETag, content equal to the stored copy, or not fetched because of its
   * sitemap date. Absent means the site's answer.
   */
  unchangedBy?: "siteAnswer" | "sameContent" | "sitemapDate";
}

/** Everything about a run other than its page records. */
export interface RunContext {
  kind: "index" | "refresh";
  library: string;
  version: string;
  sourceUrl: string;
  sourceTitle?: string;
  startedAt: Date;
  finishedAt: Date;
  status: "completed" | "failed" | "cancelled";
  /** The counters of the last progress event, if there was one. */
  lastEvent?: { totalDiscovered: number; totalPages: number };
  /** The sitemap's URLs, when the crawl was seeded from a sitemap. */
  sitemap?: SitemapSeeds | null;
  /** Whether a decision model was configured during the run, also when no page reached the check. */
  checksConfigured?: boolean;
  /** Entries per list. */
  listLimit: number;
  /** A kept page below this worth-indexing probability is listed as low value. */
  lowValueThreshold: number;
  /** A refresh run's use of sitemap dates. */
  sitemapDates?: SitemapDatesReport;
  /** The state of the version's checks after this run. */
  freshness?: FreshnessState;
}

/**
 * A URL as compared for sitemap coverage and with the source URL: normalized as
 * the crawl normalizes the URLs it has visited (no fragment, no trailing slash,
 * no index file name), so `/docs/index.html` and `/docs/` are one page here as
 * they are in the crawl's queue.
 * @param url The URL.
 * @returns The comparable form; the URL itself when it cannot be parsed.
 */
export function comparableUrl(url: string): string {
  try {
    return normalizeUrl(url);
  } catch {
    return url;
  }
}

/**
 * The records reduced to one per page. A page reachable as a published
 * Markdown file and as an HTML page gives two records with one page URL; the
 * record that stands for the page is the one whose content the store holds,
 * by the store's rule (`losesToStoredRepresentation` in `DocumentStore`): a
 * later write replaces an earlier one, except that a further representation
 * that is not Markdown leaves stored Markdown in place. A page without a write
 * in this run is stood for by its last record.
 * @param records One record per progress event, in order.
 * @returns One record per page, in the order the pages first appeared.
 */
export function onePerPage(records: PageRecord[]): PageRecord[] {
  const pages = new Map<string, { last: PageRecord; written?: PageRecord }>();
  for (const record of records) {
    const identity = record.resultUrl ?? record.url;
    const written = pages.get(identity)?.written;
    const writes =
      record.outcome === PageOutcome.Empty ||
      (record.outcome === PageOutcome.Stored && record.skippedByCheck !== true);
    const loses =
      written !== undefined &&
      record.additional === true &&
      written.markdown === true &&
      record.markdown !== true;
    pages.set(identity, { last: record, written: writes && !loses ? record : written });
  }
  return [...pages.values()].map((page) => page.written ?? page.last);
}

/**
 * Builds a run's report from its page records. Counts and lists are of pages:
 * the records are first reduced with {@link onePerPage}.
 * @param events One record per progress event, in order.
 * @param context The run's job, times, ending, last counters, sitemap seeds and list settings.
 * @returns The report.
 */
export function buildRunReport(events: PageRecord[], context: RunContext): RunReport {
  const records = onePerPage(events);
  const cut = <T>(items: T[]) => ({
    total: items.length,
    entries: items.slice(0, context.listLimit),
  });
  const kept = (record: PageRecord) =>
    record.outcome === PageOutcome.Stored && record.skippedByCheck !== true;
  const skipped = records.filter((record) => record.skippedByCheck === true);
  const checked = records.filter((record) => record.check === "checked").length;
  const notChecked = records.filter((record) => record.check === "notChecked").length;
  const unconfigured = records.filter((record) => record.check === "unconfigured").length;
  const ran = context.checksConfigured === true || checked + notChecked > 0;
  const agentTextPages = records.filter(
    (record) => kept(record) && (record.agentTextChunks ?? 0) > 0,
  );
  const count = (outcome: PageOutcome) =>
    records.filter((record) => record.outcome === outcome).length;
  const unchangedBy = (reason: NonNullable<PageRecord["unchangedBy"]>) =>
    records.filter(
      (record) =>
        record.outcome === PageOutcome.Unchanged &&
        (record.unchangedBy ?? "siteAnswer") === reason,
    ).length;

  return {
    kind: context.kind,
    library: context.library,
    version: context.version,
    sourceUrl: context.sourceUrl,
    ...(context.sourceTitle === undefined ? {} : { sourceTitle: context.sourceTitle }),
    startedAt: context.startedAt.toISOString(),
    finishedAt: context.finishedAt.toISOString(),
    status: context.status,
    pages: {
      stored: records.filter(kept).length,
      unchanged: count(PageOutcome.Unchanged),
      absent: count(PageOutcome.Absent),
      removed: records.filter(
        (record) => record.outcome === PageOutcome.Absent && record.removed === true,
      ).length,
      empty: count(PageOutcome.Empty),
      unsupported: records.filter(
        (record) =>
          record.outcome === PageOutcome.Skipped && record.skippedByCheck !== true,
      ).length,
      failed: count(PageOutcome.Failed),
      skippedByCheck: skipped.length,
      unchangedBy: {
        siteAnswer: unchangedBy("siteAnswer"),
        sameContent: unchangedBy("sameContent"),
        sitemapDate: unchangedBy("sitemapDate"),
      },
    },
    pageCheck: { ran, checked, notChecked: ran ? notChecked + unconfigured : 0 },
    agentText: {
      pages: agentTextPages.length,
      chunks: agentTextPages.reduce(
        (sum, record) => sum + (record.agentTextChunks ?? 0),
        0,
      ),
      list: cut(
        agentTextPages.map((record) => ({
          url: record.resultUrl ?? record.url,
          chunks: record.agentTextChunks ?? 0,
        })),
      ),
    },
    unfetched: Math.max(
      0,
      (context.lastEvent?.totalDiscovered ?? 0) - (context.lastEvent?.totalPages ?? 0),
    ),
    ...(context.sitemap
      ? { sitemap: sitemapCoverage(events, context.sitemap, cut) }
      : {}),
    skippedByCheck: cut(
      skipped.flatMap((record) =>
        record.verdict === undefined
          ? []
          : [
              {
                url: record.resultUrl ?? record.url,
                ...record.verdict,
                storedCopyKept: record.storedCopyKept === true,
              },
            ],
      ),
    ),
    lowValue: cut(
      records.flatMap((record) =>
        kept(record) &&
        record.verdict !== undefined &&
        record.verdict.worth < context.lowValueThreshold
          ? [{ url: record.resultUrl ?? record.url, worth: record.verdict.worth }]
          : [],
      ),
    ),
    failed: cut(
      records
        .filter((record) => record.outcome === PageOutcome.Failed)
        .map((record) => record.url),
    ),
    empty: cut(
      records
        .filter((record) => record.outcome === PageOutcome.Empty)
        .map((record) => record.url),
    ),
    absent: cut(
      records
        .filter((record) => record.outcome === PageOutcome.Absent)
        .map((record) => record.url),
    ),
    ...(context.sitemapDates === undefined ? {} : { sitemapDates: context.sitemapDates }),
    ...(context.freshness === undefined ? {} : { freshness: context.freshness }),
  };
}

/** How many admitted sitemap URLs were indexed, and what happened to the others. */
function sitemapCoverage(
  records: PageRecord[],
  seeds: SitemapSeeds,
  cut: <T>(items: T[]) => { total: number; entries: T[] },
): NonNullable<RunReport["sitemap"]> {
  // The last record of each URL, under both the queued and the processed URL.
  const lastByUrl = new Map<string, PageRecord>();
  for (const record of records) {
    lastByUrl.set(comparableUrl(record.url), record);
    if (record.resultUrl !== undefined) {
      lastByUrl.set(comparableUrl(record.resultUrl), record);
    }
  }
  const indexedUrls = new Set<string>();
  for (const record of records) {
    const isIndexed =
      (record.outcome === PageOutcome.Stored && record.skippedByCheck !== true) ||
      record.outcome === PageOutcome.Unchanged;
    if (isIndexed) {
      indexedUrls.add(comparableUrl(record.url));
      if (record.resultUrl !== undefined) {
        indexedUrls.add(comparableUrl(record.resultUrl));
      }
    }
  }
  const admitted = [...new Set(seeds.admitted)];
  const notIndexed = admitted
    .filter((url) => !indexedUrls.has(comparableUrl(url)))
    .map((url) => ({ url, reason: whatHappened(lastByUrl.get(comparableUrl(url))) }));
  return {
    listed: seeds.listed,
    admitted: admitted.length,
    indexed: admitted.length - notIndexed.length,
    notIndexed: cut(notIndexed),
  };
}

/** What happened to a URL that was not indexed, as the report says it. */
function whatHappened(record: PageRecord | undefined): string {
  if (record === undefined) {
    return "not fetched";
  }
  if (record.skippedByCheck === true) {
    return "skipped by the page check";
  }
  switch (record.outcome) {
    case PageOutcome.Failed:
      return "failed";
    case PageOutcome.Empty:
      return "empty";
    case PageOutcome.Absent:
      return "not found";
    case PageOutcome.Skipped:
      return "unsupported";
    default:
      return "not indexed";
  }
}

/**
 * The dates a site's sitemap gives its pages (`<lastmod>`), kept per library
 * version for one crawl, and the rule that decides from them whether a stored
 * page needs no fetch on a refresh.
 *
 * The run opens the state when it begins (with the stored pages of the refresh
 * queue and whether skipping is allowed), the scraper adds the dates of every
 * sitemap file it reads and asks before each fetch, and the run takes the
 * counts when it ends. Without an open state every function does nothing.
 *
 * Rule: a stored page is not fetched when `sitemap date + margin < stored
 * time`. A date without a time counts as the end of that day (UTC). A date in
 * the future, a date that does not parse, a page without a date and a URL that
 * is not stored are fetched.
 */
import { comparableUrl } from "../pageChecks/IndexReport";
import { normalizeLibraryName, normalizeVersionLabel } from "../store/types";

/** One crawl's dates and stored pages. */
interface DatesState {
  /** Whether fetches may be skipped in this run. */
  skip: boolean;
  marginMs: number;
  /** Stored time per stored page, by comparable identity; `null` when unreadable. */
  stored: Map<string, number | null>;
  /** Sitemap date per comparable URL. */
  dates: Map<string, Date>;
  /** The identity each skipped queued URL stands for, by comparable queued URL. */
  skippedUrls: Map<string, string>;
  /** Comparable identities of the pages skipped. */
  skippedPages: Set<string>;
}

const states = new Map<string, DatesState>();

/** The key of a library version, matched as library names and versions match elsewhere. */
function keyOf(library: string, version: string): string {
  return `${normalizeLibraryName(library)}\u0000${normalizeVersionLabel(version)}`;
}

/** Decodes the XML entities a `<loc>` may hold, as `parseSitemap` does. */
function decodeEntities(value: string): string {
  return value
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&");
}

const DATE_ONLY = /^(\d{4})-(\d{2})-(\d{2})$/;
const DATE_TIME =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2})?$/;
const HAS_ZONE = /(?:Z|[+-]\d{2}:\d{2})$/;

/**
 * Reads a `<lastmod>` value: a date (`2026-11-10`, counted as the end of that
 * day, `2026-11-11T00:00:00Z`) or a W3C date-time. A date-time without a zone
 * is read as UTC.
 * @returns The date, or `null` when the value is not readable.
 */
function parseLastmod(value: string): Date | null {
  const text = value.trim();
  const dateOnly = DATE_ONLY.exec(text);
  if (dateOnly) {
    const [, year, month, day] = dateOnly;
    const start = Date.UTC(Number(year), Number(month) - 1, Number(day));
    const date = new Date(start + 24 * 60 * 60 * 1000);
    // Rejects dates such as 2026-02-31, which Date.UTC would roll over.
    return new Date(start).toISOString().slice(0, 10) === text ? date : null;
  }
  if (!DATE_TIME.test(text)) {
    return null;
  }
  const time = Date.parse(HAS_ZONE.test(text) ? text : `${text}Z`);
  return Number.isNaN(time) ? null : new Date(time);
}

/**
 * Reads a stored time: SQLite's `YYYY-MM-DD HH:MM:SS` in UTC, or an ISO string.
 * @returns The time in milliseconds, or `null` when it is not readable.
 */
function parseStoredAt(value: string | null | undefined): number | null {
  if (value === null || value === undefined) {
    return null;
  }
  const text = value.trim();
  const sqlite = /^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}:\d{2}(?:\.\d+)?)$/.exec(text);
  const iso = sqlite ? `${sqlite[1]}T${sqlite[2]}Z` : text;
  if (!/^\d{4}-\d{2}-\d{2}T/.test(iso)) {
    return null;
  }
  const time = Date.parse(HAS_ZONE.test(iso) ? iso : `${iso}Z`);
  return Number.isNaN(time) ? null : time;
}

/**
 * Reads the page dates of a sitemap: the `<lastmod>` of each `<url>` block.
 * A sitemap index gives no dates (its blocks are `<sitemap>`).
 * @param xml The sitemap document.
 * @returns The date per comparable page URL; entries without a readable
 *   `<lastmod>` are left out.
 */
export function parseSitemapDates(xml: string): Map<string, Date> {
  const dates = new Map<string, Date>();
  for (const block of xml.matchAll(/<url>([\s\S]*?)<\/url>/gi)) {
    const body = block[1];
    const loc = /<loc>\s*([^<]+?)\s*<\/loc>/i.exec(body);
    const lastmod = /<lastmod>\s*([^<]+?)\s*<\/lastmod>/i.exec(body);
    if (!loc || !lastmod) continue;
    const date = parseLastmod(lastmod[1]);
    if (date === null) continue;
    dates.set(comparableUrl(decodeEntities(loc[1])), date);
  }
  return dates;
}

/**
 * Opens the state of one crawl of a library version, replacing any earlier one.
 * @param library The library.
 * @param version The version; `""` for the unversioned one.
 * @param state Whether fetches may be skipped, the margin, and the stored pages
 *   by identity with the time their copy was written.
 */
export function openSitemapDates(
  library: string,
  version: string,
  state: {
    skip: boolean;
    marginMs: number;
    storedPages: { url: string; storedAt?: string | null }[];
  },
): void {
  const stored = new Map<string, number | null>();
  for (const page of state.storedPages) {
    stored.set(comparableUrl(page.url), parseStoredAt(page.storedAt));
  }
  states.set(keyOf(library, version), {
    skip: state.skip,
    marginMs: state.marginMs,
    stored,
    dates: new Map(),
    skippedUrls: new Map(),
    skippedPages: new Set(),
  });
}

/**
 * Adds the dates of one sitemap file to the open state. Does nothing without
 * an open state.
 * @param library The library.
 * @param version The version; `""` for the unversioned one.
 * @param xml The text of the sitemap file.
 */
export function noteSitemapXml(library: string, version: string, xml: string): void {
  const state = states.get(keyOf(library, version));
  if (state === undefined) {
    return;
  }
  for (const [url, date] of parseSitemapDates(xml)) {
    state.dates.set(url, date);
  }
}

/** The rule on an open state, for a comparable identity. */
function olderByDate(state: DatesState, identity: string): boolean {
  const storedAt = state.stored.get(identity);
  const date = state.dates.get(identity);
  if (storedAt === undefined || storedAt === null || date === undefined) {
    return false;
  }
  if (date.getTime() > Date.now()) {
    return false;
  }
  return date.getTime() + state.marginMs < storedAt;
}

/**
 * Whether a queue item need not be fetched: true only when the state allows
 * skipping and the rule holds for the item's page. A skip is recorded, so the
 * run can count the page once however many of its URLs were skipped.
 * @param library The library.
 * @param version The version; `""` for the unversioned one.
 * @param item The queue item; its page is `identityUrl ?? url`.
 * @returns `true` when the fetch is skipped.
 */
export function sitemapDateSkipsFetch(
  library: string,
  version: string,
  item: { url: string; identityUrl?: string },
): boolean {
  const state = states.get(keyOf(library, version));
  if (state === undefined || !state.skip) {
    return false;
  }
  const identity = comparableUrl(item.identityUrl ?? item.url);
  if (!olderByDate(state, identity)) {
    return false;
  }
  state.skippedUrls.set(comparableUrl(item.url), item.identityUrl ?? item.url);
  state.skippedPages.add(identity);
  return true;
}

/**
 * The rule for a page, whether or not skipping is allowed: the page is stored,
 * the sitemap dates it, and the date lies before its stored copy by the margin.
 * @param library The library.
 * @param version The version; `""` for the unversioned one.
 * @param url The page's URL (its identity).
 * @returns `false` without an open state.
 */
export function datedOlder(library: string, version: string, url: string): boolean {
  const state = states.get(keyOf(library, version));
  return state !== undefined && olderByDate(state, comparableUrl(url));
}

/**
 * The page a URL the dates skipped stands for.
 * @param library The library.
 * @param version The version; `""` for the unversioned one.
 * @param queuedUrl The queued URL of the skipped item.
 * @returns The page's URL, or `undefined` when the URL was not skipped by date.
 */
export function skippedIdentity(
  library: string,
  version: string,
  queuedUrl: string,
): string | undefined {
  return states.get(keyOf(library, version))?.skippedUrls.get(comparableUrl(queuedUrl));
}

/**
 * Closes the state of a library version and returns its counts.
 * @param library The library.
 * @param version The version; `""` for the unversioned one.
 * @returns The stored pages the sitemap dates and the pages not fetched, or
 *   `null` when no state was open.
 */
export function takeSitemapDates(
  library: string,
  version: string,
): { dated: number; skipped: number } | null {
  const key = keyOf(library, version);
  const state = states.get(key);
  states.delete(key);
  if (state === undefined) {
    return null;
  }
  let dated = 0;
  for (const identity of state.stored.keys()) {
    if (state.dates.has(identity)) dated++;
  }
  return { dated, skipped: state.skippedPages.size };
}

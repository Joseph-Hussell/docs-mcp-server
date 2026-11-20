/**
 * The state of a version's checks: when it was last checked, when every stored
 * page was last fetched, and whether its sitemap dates are trusted. The state
 * lives in the version's report file and is carried forward from run to run;
 * for a file written before it existed, it is derived from the file's runs.
 */
import type { IndexReportFile, RunReport } from "../pageChecks/IndexReport";
import type { RefreshConfig } from "./config";

/** The state of a version's checks. */
export interface Freshness {
  /** ISO time the last completed index or refresh run ended. */
  checkedAt?: string;
  /** ISO time the last completed run that fetched every stored page ended. */
  fullCheckAt?: string;
  /** False once a refresh found a page that changed although its sitemap date is older. */
  sitemapDatesTrusted: boolean;
  /** The pages that refresh counted, while the dates are not trusted. */
  contradicted?: number;
}

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * The state recorded in a report file: the refresh report's, else the index
 * report's, else derived from the file's runs (the end of the completed
 * refresh, otherwise of the completed index run, for both times; dates
 * trusted).
 * @param file The version's report file, or `null` when there is none.
 * @returns The state; without any completed run, no times and dates trusted.
 */
export function freshnessOf(file: IndexReportFile | null): Freshness {
  const recorded = file?.refresh?.freshness ?? file?.index?.freshness;
  if (recorded !== undefined) {
    return { ...recorded };
  }
  const completed = [file?.refresh, file?.index].find(
    (run) => run !== undefined && run.status === "completed",
  );
  if (completed === undefined) {
    return { sitemapDatesTrusted: true };
  }
  return {
    checkedAt: completed.finishedAt,
    fullCheckAt: completed.finishedAt,
    sitemapDatesTrusted: true,
  };
}

/**
 * The state after a run. A completed index run sets both times and trusts the
 * dates again; another index run has no state. A completed refresh sets
 * `checkedAt`, sets `fullCheckAt` when it did not use dates, and stops trusting
 * the dates when it counted a contradiction (keeping how many pages it
 * counted); a failed or cancelled refresh keeps the previous state.
 * @param previous The state before the run.
 * @param run How the run went.
 * @returns The new state, or `undefined` for an index run that did not complete.
 */
export function nextFreshness(
  previous: Freshness,
  run: {
    kind: "index" | "refresh";
    status: RunReport["status"];
    finishedAt: Date;
    usedDates: boolean;
    contradicted: number;
  },
): Freshness | undefined {
  const finishedAt = run.finishedAt.toISOString();
  if (run.kind === "index") {
    return run.status === "completed"
      ? { checkedAt: finishedAt, fullCheckAt: finishedAt, sitemapDatesTrusted: true }
      : undefined;
  }
  if (run.status !== "completed") {
    return { ...previous };
  }
  const fullCheckAt = run.usedDates ? previous.fullCheckAt : finishedAt;
  const contradicted = previous.sitemapDatesTrusted
    ? run.contradicted
    : (previous.contradicted ?? run.contradicted);
  const trusted = previous.sitemapDatesTrusted && run.contradicted === 0;
  return {
    checkedAt: finishedAt,
    ...(fullCheckAt === undefined ? {} : { fullCheckAt }),
    sitemapDatesTrusted: trusted,
    ...(trusted || contradicted === 0 ? {} : { contradicted }),
  };
}

/**
 * Whether a refresh may skip fetches by sitemap date: not when the setting is
 * off, not when the dates were contradicted, and not when the last full check
 * is missing, unreadable or older than `fullCheckDays` (a full check is due).
 * @param freshness The version's state.
 * @param settings The `refresh` section's `useSitemapDates` and `fullCheckDays`.
 * @param now The time the refresh starts.
 * @returns Whether dates are used, and why not when they are not.
 */
export function usesSitemapDates(
  freshness: Freshness,
  settings: Pick<RefreshConfig, "useSitemapDates" | "fullCheckDays">,
  now: Date,
): { used: true } | { used: false; notUsed: "setting" | "fullCheck" | "untrusted" } {
  if (!settings.useSitemapDates) {
    return { used: false, notUsed: "setting" };
  }
  if (!freshness.sitemapDatesTrusted) {
    return { used: false, notUsed: "untrusted" };
  }
  const fullCheckAt =
    freshness.fullCheckAt === undefined ? Number.NaN : Date.parse(freshness.fullCheckAt);
  if (
    Number.isNaN(fullCheckAt) ||
    now.getTime() - fullCheckAt >= settings.fullCheckDays * DAY_MS
  ) {
    return { used: false, notUsed: "fullCheck" };
  }
  return { used: true };
}

/**
 * The header line of a `search_docs` response that states when the library
 * was last checked.
 * @param checkedAt When the last completed run ended.
 * @param now The current time.
 * @returns `CHECKED: 2026-11-12 (7 days ago)`, without a newline.
 */
export function checkedLine(checkedAt: Date, now: Date): string {
  return `CHECKED: ${checkedPhrase(checkedAt, now)}`;
}

/**
 * The date of the last check and its age: the UTC date, then `(today)`,
 * `(1 day ago)` or `(<n> days ago)`, counting whole 24-hour periods.
 * @param checkedAt When the last completed run ended.
 * @param now The current time.
 * @returns `2026-11-12 (7 days ago)`.
 */
export function checkedPhrase(checkedAt: Date, now: Date): string {
  const days = Math.max(0, Math.floor((now.getTime() - checkedAt.getTime()) / DAY_MS));
  const age = days === 0 ? "today" : days === 1 ? "1 day ago" : `${days} days ago`;
  return `${checkedAt.toISOString().slice(0, 10)} (${age})`;
}

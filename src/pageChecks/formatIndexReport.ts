/**
 * The text of a `get_index_report` response. The text is contract: callers
 * read it, so it is written here and nowhere else.
 */
import type { GetIndexReportResult } from "./GetIndexReportTool";
import type { RunReport } from "./IndexReport";
import { KIND_NAMES } from "./questions";

/** A list as a report keeps it: cut entries and the full count. */
interface ReportList<T> {
  total: number;
  entries: T[];
}

/**
 * Formats a found report, or says that there is none.
 * @param result What `get_index_report` found.
 * @returns The response text, without a trailing newline.
 */
export function formatIndexReport(result: GetIndexReportResult): string {
  const { library, version, file } = result;
  const run = file?.index ?? file?.refresh;
  if (file === null || run === undefined) {
    const label = version ? `${library}@${version}` : library;
    return `No index report exists for ${label}. One is written when the library is next indexed or refreshed.`;
  }
  const lines = [
    `Index report: ${versionLabel(library, run.version)}`,
    `Source: ${run.sourceUrl}`,
  ];
  if (file.index !== undefined) {
    lines.push(...indexSection(file.index));
  }
  if (file.refresh !== undefined) {
    lines.push("", ...refreshSection(file.refresh));
  }
  return lines.join("\n");
}

/** The lines of an index run, from its time line on. */
function indexSection(report: RunReport): string[] {
  const { pages } = report;
  const pageCounts = [
    `${count(pages.stored)} indexed`,
    `${count(pages.skippedByCheck)} skipped by the page check`,
    `${count(pages.empty)} empty`,
    `${count(pages.failed)} failed`,
    `${count(pages.unsupported)} unsupported`,
    ...(pages.absent > 0 ? [`${count(pages.absent)} not found`] : []),
  ];
  const lines = [`Indexed: ${timeLine(report)}`, "", `Pages: ${pageCounts.join(", ")}`];
  if (report.unfetched > 0) {
    lines.push(
      `Page limit: ${plural(report.unfetched, "discovered URL")} ${report.unfetched === 1 ? "was" : "were"} not fetched`,
    );
  }
  if (report.sitemap !== undefined) {
    const { listed, admitted, indexed } = report.sitemap;
    lines.push(
      `Sitemap: ${plural(listed, "URL")} listed, ${count(admitted)} admitted, ${count(indexed)} indexed`,
    );
  }
  if (report.pageCheck.ran) {
    lines.push(
      `Page check: ${plural(report.pageCheck.checked, "page")} checked, ${count(report.pageCheck.notChecked)} not checked`,
    );
    // Without a checked page, "0 pages" would read as a finding.
    if (report.pageCheck.checked > 0 || report.agentText.pages > 0) {
      lines.push(
        `Text addressed to AI agents: ${plural(report.agentText.pages, "page")}, ${plural(report.agentText.chunks, "chunk")}. search_docs names the results that contain it.`,
      );
    }
  } else {
    lines.push("Page check: not run (no decision model configured)");
  }
  return [...lines, ...listSections(report)];
}

/** The lines of a refresh run. */
function refreshSection(report: RunReport): string[] {
  const { pages } = report;
  // A refresh removes the stored pages that are gone; other missing URLs were never stored.
  const notFound = pages.absent - pages.removed;
  return [
    `Last refresh: ${timeLine(report)}`,
    `Pages: ${count(pages.stored)} updated, ${count(pages.unchanged)} unchanged, ${count(pages.removed)} removed, ${count(pages.skippedByCheck)} skipped by the page check, ${count(pages.failed)} failed${notFound > 0 ? `, ${count(notFound)} not found` : ""}`,
    ...listSections(report),
  ];
}

/** The lists with entries, after a blank line; nothing when every list is empty. */
function listSections(report: RunReport): string[] {
  const sections = [
    list("Skipped by the page check", report.skippedByCheck, (page) => {
      const kept = page.storedCopyKept ? ", stored copy kept" : "";
      return `${page.url}: ${KIND_NAMES[page.kind]} (${page.kindProbability.toFixed(2)}), worth indexing ${page.worth.toFixed(2)}${kept}`;
    }),
    list(
      "Low value, kept",
      report.lowValue,
      (page) => `${page.url}: worth indexing ${page.worth.toFixed(2)}`,
    ),
    list("Failed", report.failed, (url) => url),
    list("Empty", report.empty, (url) => url),
    list("Not found", report.absent, (url) => url),
    list(
      "Sitemap URLs not indexed",
      report.sitemap?.notIndexed ?? { total: 0, entries: [] },
      (entry) => `${entry.url}: ${entry.reason}`,
    ),
  ].flat();
  return sections.length === 0 ? [] : ["", ...sections];
}

/** A list's heading and entries, ending with how many were cut; nothing for an empty list. */
function list<T>(
  title: string,
  items: ReportList<T>,
  line: (entry: T) => string,
): string[] {
  if (items.total === 0) {
    return [];
  }
  const lines = [
    `${title} (${count(items.total)}):`,
    ...items.entries.map((entry) => `- ${line(entry)}`),
  ];
  const more = items.total - items.entries.length;
  if (more > 0) {
    lines.push(`- … and ${count(more)} more`);
  }
  return lines;
}

/** `2026-11-19 20:14 UTC, completed in 6 min 12 s`, with `failed` or `cancelled` for other endings. */
function timeLine(report: RunReport): string {
  const started = new Date(report.startedAt);
  const seconds = Math.max(
    0,
    Math.round((new Date(report.finishedAt).getTime() - started.getTime()) / 1000),
  );
  return `${started.toISOString().slice(0, 16).replace("T", " ")} UTC, ${report.status} in ${duration(seconds)}`;
}

/** `45 s`, `6 min 12 s` or `2 h 5 min`. */
function duration(seconds: number): string {
  if (seconds < 60) {
    return `${seconds} s`;
  }
  if (seconds < 3600) {
    return `${Math.floor(seconds / 60)} min ${seconds % 60} s`;
  }
  return `${Math.floor(seconds / 3600)} h ${Math.floor((seconds % 3600) / 60)} min`;
}

/** The library and version as the heading names them. */
function versionLabel(library: string, version: string): string {
  return version === "" ? `${library} (unversioned)` : `${library}@${version}`;
}

/** A count with its noun: `1 page`, `1,402 pages`. */
function plural(value: number, noun: string): string {
  return `${count(value)} ${noun}${value === 1 ? "" : "s"}`;
}

/** A count with thousands separators. */
function count(value: number): string {
  return value.toLocaleString("en-US");
}

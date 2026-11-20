/**
 * The indexed libraries as library resolution sees them: each with its
 * description, its family and the other members of that family.
 *
 * A description is the one set in the catalog, otherwise the title of the
 * library's root page. A family is the label set in the catalog; a library
 * without a label shares a family with the other libraries without one that
 * were indexed from the same site and whose names begin with the same word.
 */

import type { IDocumentManagement } from "../store/trpc/interfaces";
import { libraryNamesMatch, type VersionSummary } from "../store/types";
import { logger } from "../utils/logger";
import type { LibraryCatalog } from "./LibraryCatalog";

/** One indexed library with its description and family. */
export interface LibraryInfo {
  /** The name as stored. */
  name: string;
  /** The description; `""` when there is none. */
  description: string;
  /** Where the description comes from. */
  descriptionSource: "set" | "root page title" | "none";
  /** The family label set in the catalog, if any. */
  familyLabel: string | null;
  /** Where the family comes from; `none` when the library has no siblings by rule. */
  familySource: "set" | "rule" | "none";
  /** The other members of the family, by name, not capped. */
  siblings: string[];
}

/** How long a library list is reused (ms). */
const LIST_TTL_MS = 30_000;

/** Longest description taken from a root page title. */
const MAX_TITLE_LENGTH = 120;

/** Pages read to find the root page of a version. */
const ROOT_PAGE_SCAN = 100;

/** Characters that end the first word of a library name. */
const WORD_SEPARATOR = /[-_./ ]/;

/** Host prefixes that do not make a different site. */
const IGNORED_HOST_PREFIX = /^(?:www\.|docs\.)/;

/** An indexed library before its family is known. */
interface DescribedLibrary {
  name: string;
  description: string;
  descriptionSource: LibraryInfo["descriptionSource"];
  familyLabel: string | null;
  /** The rule's key (site and first word), or `null` when the rule does not apply. */
  ruleKey: string | null;
}

/**
 * Gives the title of the page at a version's source URL as the last index run
 * recorded it, whether or not the page was stored; `null` when none is recorded.
 */
export type SourceTitleLookup = (library: string, version: string) => string | null;

/**
 * The indexed libraries with descriptions and families. The list is cached for
 * 30 s; root page titles are cached per library and index date for the life
 * of the process.
 */
export class LibraryDirectory {
  private readonly docService: IDocumentManagement;
  private readonly catalog: LibraryCatalog;
  private readonly sourceTitle: SourceTitleLookup | undefined;
  private cache: { at: number; libraries: Promise<LibraryInfo[]> } | undefined;
  /** Root page titles by library name and the version's `indexedAt`. */
  private readonly titles = new Map<string, string>();

  /**
   * @param docService Lists the libraries and the pages of a version.
   * @param catalog The descriptions and family labels that were set.
   * @param sourceTitle The title recorded for the page at a version's source
   *   URL, used when no stored page has that URL (the page check skipped it).
   */
  constructor(
    docService: IDocumentManagement,
    catalog: LibraryCatalog,
    sourceTitle?: SourceTitleLookup,
  ) {
    this.docService = docService;
    this.catalog = catalog;
    this.sourceTitle = sourceTitle;
  }

  /**
   * Lists the libraries that have indexed documents, by name.
   * @returns The libraries with their descriptions and families.
   * @throws Whatever `listLibraries` throws. A root page title that cannot be
   *   read gives an empty description and never fails the list.
   */
  async list(): Promise<LibraryInfo[]> {
    const now = Date.now();
    if (this.cache !== undefined && now - this.cache.at < LIST_TTL_MS) {
      return this.cache.libraries;
    }
    const libraries = this.load();
    const entry = { at: now, libraries };
    this.cache = entry;
    libraries.catch(() => {
      if (this.cache === entry) {
        this.cache = undefined;
      }
    });
    return libraries;
  }

  /**
   * Finds one indexed library, matched as library names match elsewhere.
   * @param library The library name.
   * @returns The library, or `null` when it has no indexed documents.
   * @throws Whatever `listLibraries` throws.
   */
  async find(library: string): Promise<LibraryInfo | null> {
    const libraries = await this.list();
    return libraries.find((info) => libraryNamesMatch(info.name, library)) ?? null;
  }

  /** Drops the cached list, so the next lookup reads the libraries and the catalog again. */
  invalidate(): void {
    this.cache = undefined;
  }

  /** Reads the libraries, their descriptions, and computes the families. */
  private async load(): Promise<LibraryInfo[]> {
    const summaries = await this.docService.listLibraries();
    const described = await Promise.all(
      summaries.flatMap((summary) => {
        const version = summary.versions.find((v) => v.counts.documents > 0);
        return version === undefined ? [] : [this.describe(summary.library, version)];
      }),
    );
    described.sort((a, b) => compareLibraryNames(a.name, b.name));
    return described.map((library) => ({
      name: library.name,
      description: library.description,
      descriptionSource: library.descriptionSource,
      familyLabel: library.familyLabel,
      ...familyOf(library, described),
    }));
  }

  /** The description, the family label and the rule's key of one library. */
  private async describe(
    name: string,
    version: VersionSummary,
  ): Promise<DescribedLibrary> {
    const entry = this.catalog.get(name);
    const familyLabel = entry.family ?? null;
    const ruleKey = familyRuleKey(name, version.sourceUrl);
    if (entry.description !== undefined) {
      return {
        name,
        description: entry.description,
        descriptionSource: "set",
        familyLabel,
        ruleKey,
      };
    }
    const title = await this.rootTitle(name, version);
    return {
      name,
      description: title,
      descriptionSource: title === "" ? "none" : "root page title",
      familyLabel,
      ruleKey,
    };
  }

  /**
   * The title of the version's root page, cut to 120 characters; read once per
   * library and index date. `""` when there is none or it cannot be read.
   */
  private async rootTitle(name: string, version: VersionSummary): Promise<string> {
    const key = `${name.trim().toLowerCase()}\u0000${version.indexedAt ?? ""}`;
    const cached = this.titles.get(key);
    if (cached !== undefined) {
      return cached;
    }
    try {
      const { pages } = await this.docService.listPages(
        name,
        version.ref.version === "" ? null : version.ref.version,
        { limit: ROOT_PAGE_SCAN },
      );
      const source = version.sourceUrl ? withoutTrailingSlash(version.sourceUrl) : null;
      const atSource = pages.find(
        (page) => source !== null && withoutTrailingSlash(page.url) === source,
      );
      const rawTitle =
        atSource !== undefined
          ? (atSource.title ?? "")
          : (this.recordedSourceTitle(name, version.ref.version) ??
            [...pages].sort(byDepthThenUrl)[0]?.title ??
            "");
      const title = rawTitle
        .replace(/\s+/g, " ")
        .trim()
        .slice(0, MAX_TITLE_LENGTH)
        .trim();
      this.titles.set(key, title);
      return title;
    } catch (error) {
      logger.debug(`Root page title of ${name} could not be read: ${String(error)}`);
      return "";
    }
  }

  /** The title recorded for the source URL's page, or `null` when there is none. */
  private recordedSourceTitle(name: string, version: string): string | null {
    try {
      const title = this.sourceTitle?.(name, version)?.trim();
      return title ? title : null;
    } catch (error) {
      logger.debug(
        `Recorded source title of ${name} could not be read: ${String(error)}`,
      );
      return null;
    }
  }
}

/**
 * Orders library names: ignoring case, then by the exact name.
 * @param a A library name.
 * @param b Another library name.
 * @returns A negative number, zero or a positive number, as `Array.sort` expects.
 */
export function compareLibraryNames(a: string, b: string): number {
  const lowerA = a.toLowerCase();
  const lowerB = b.toLowerCase();
  if (lowerA !== lowerB) {
    return lowerA < lowerB ? -1 : 1;
  }
  if (a === b) {
    return 0;
  }
  return a < b ? -1 : 1;
}

/** The family source and siblings of `library` among `all`. */
function familyOf(
  library: DescribedLibrary,
  all: DescribedLibrary[],
): Pick<LibraryInfo, "familySource" | "siblings"> {
  if (library.familyLabel !== null) {
    const label = library.familyLabel.toLowerCase();
    return {
      familySource: "set",
      siblings: all
        .filter(
          (other) => other !== library && other.familyLabel?.toLowerCase() === label,
        )
        .map((other) => other.name),
    };
  }
  if (library.ruleKey === null) {
    return { familySource: "none", siblings: [] };
  }
  const siblings = all
    .filter(
      (other) =>
        other !== library &&
        other.familyLabel === null &&
        other.ruleKey === library.ruleKey,
    )
    .map((other) => other.name);
  return { familySource: siblings.length > 0 ? "rule" : "none", siblings };
}

/**
 * The key two libraries share when the rule makes them one family: the site of
 * the source URL and the first word of the name. `null` without a valid http or
 * https source URL.
 */
function familyRuleKey(
  name: string,
  sourceUrl: string | null | undefined,
): string | null {
  const site = siteOf(sourceUrl);
  if (site === null) {
    return null;
  }
  return `${site} ${firstWord(name)}`;
}

/**
 * The site of a URL: the host without a leading `www.` or `docs.`; for
 * `github.com`, the host and the owner.
 */
function siteOf(sourceUrl: string | null | undefined): string | null {
  if (!sourceUrl) {
    return null;
  }
  let url: URL;
  try {
    url = new URL(sourceUrl);
  } catch {
    return null;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    return null;
  }
  const host = url.hostname.toLowerCase().replace(IGNORED_HOST_PREFIX, "");
  if (host === "github.com") {
    const owner = url.pathname.split("/").find((part) => part !== "");
    return owner === undefined ? host : `${host}/${owner.toLowerCase()}`;
  }
  return host;
}

/** The name up to the first separator, lower-cased, without a leading `@`. */
function firstWord(name: string): string {
  const bare = name.trim().replace(/^@/, "");
  return bare.split(WORD_SEPARATOR)[0].toLowerCase();
}

function withoutTrailingSlash(url: string): string {
  return url.endsWith("/") ? url.slice(0, -1) : url;
}

function byDepthThenUrl(
  a: { url: string; depth: number | null },
  b: { url: string; depth: number | null },
): number {
  const depthA = a.depth ?? Number.POSITIVE_INFINITY;
  const depthB = b.depth ?? Number.POSITIVE_INFINITY;
  if (depthA !== depthB) {
    return depthA - depthB;
  }
  if (a.url === b.url) {
    return 0;
  }
  return a.url < b.url ? -1 : 1;
}

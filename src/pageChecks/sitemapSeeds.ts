/**
 * The URLs a crawl took from the site's sitemap, kept per library version until
 * the run's report takes them. The scraper notes them when it seeds the queue;
 * the report states how many of them were indexed.
 */
import { normalizeLibraryName, normalizeVersionLabel } from "../store/types";

/** What the sitemap gave one crawl. */
export interface SitemapSeeds {
  /** URLs the sitemap listed. */
  listed: number;
  /** URLs admitted to the crawl, after the scope and pattern checks. */
  admitted: string[];
}

const seeds = new Map<string, SitemapSeeds>();

/** The key of a library version, matched as library names and versions match elsewhere. */
function keyOf(library: string, version: string): string {
  return `${normalizeLibraryName(library)}\u0000${normalizeVersionLabel(version)}`;
}

/**
 * Notes the sitemap URLs of a crawl. A second note for the same version before
 * it is taken adds to the first.
 * @param library The library being crawled.
 * @param version The version being crawled; `""` for the unversioned one.
 * @param listed URLs the sitemap listed.
 * @param admittedUrls URLs admitted to the crawl.
 */
export function noteSitemapSeeds(
  library: string,
  version: string,
  listed: number,
  admittedUrls: string[],
): void {
  const key = keyOf(library, version);
  const earlier = seeds.get(key);
  seeds.set(key, {
    listed: (earlier?.listed ?? 0) + listed,
    admitted: [...(earlier?.admitted ?? []), ...admittedUrls],
  });
}

/**
 * Takes and forgets the sitemap URLs noted for a library version.
 * @param library The library.
 * @param version The version; `""` for the unversioned one.
 * @returns What was noted, or `null` when nothing was.
 */
export function takeSitemapSeeds(library: string, version: string): SitemapSeeds | null {
  const key = keyOf(library, version);
  const noted = seeds.get(key);
  seeds.delete(key);
  return noted ?? null;
}

/**
 * The comparison of a processed page with its stored copy: the title and, for
 * every chunk in order, the text, the section path, the section level and the
 * types. These are exactly what is embedded and indexed, so a page that is
 * equal to its stored copy needs no write and no embedding.
 */
import type { ScrapeResult } from "../scraper/types";

/** A stored page as the comparison reads it. */
export interface StoredPage {
  /** The stored title. */
  title: string | null;
  /** The stored chunks in their order. */
  chunks: {
    content: string;
    path: string[];
    level: number | undefined;
    types: string[];
  }[];
}

/**
 * Whether a processed page has the title and chunks of the stored page. Titles
 * compare as strings with `null` and `undefined` as `""`; a missing path or
 * type list compares as an empty list. A stored page without chunks is never
 * equal: an empty page is handled by the `Empty` outcome.
 * @param result The processed page.
 * @param stored The stored copy of the page.
 * @returns `true` when the title and every chunk are equal.
 */
export function samePage(
  result: Pick<ScrapeResult, "title" | "chunks">,
  stored: StoredPage,
): boolean {
  if (stored.chunks.length === 0) {
    return false;
  }
  if ((result.title ?? "") !== (stored.title ?? "")) {
    return false;
  }
  if (result.chunks.length !== stored.chunks.length) {
    return false;
  }
  return result.chunks.every((chunk, index) => {
    const other = stored.chunks[index];
    return (
      other !== undefined &&
      chunk.content === other.content &&
      chunk.section.level === other.level &&
      sameList(chunk.section.path, other.path) &&
      sameList(chunk.types, other.types)
    );
  });
}

/** Whether two lists of strings are equal; a missing list is an empty one. */
function sameList(
  left: readonly string[] | undefined,
  right: readonly string[] | undefined,
): boolean {
  const a = left ?? [];
  const b = right ?? [];
  return a.length === b.length && a.every((value, index) => value === b[index]);
}

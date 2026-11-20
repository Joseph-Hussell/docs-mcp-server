/**
 * The text of a `search_docs` response when no library was chosen. The text is
 * contract: callers read it, so it is written here and nowhere else.
 */
import type { LibraryCandidate } from "./LibraryResolver";

/**
 * Formats the no-library response: the mode line, the reason, and the
 * libraries to choose from, or a line saying that nothing is indexed.
 * @param reason Why no library was chosen, without a final period.
 * @param candidates The libraries that may fit, closest first.
 * @returns The response text.
 */
export function noLibraryResponse(
  reason: string,
  candidates: LibraryCandidate[],
): string {
  const header = `MODE: no-library\nNOTE: No library was chosen: ${reason}.\n\n`;
  if (candidates.length === 0) {
    return `${header}No documentation is indexed on this server yet.`;
  }
  const lines = candidates.map((candidate) =>
    candidate.description === ""
      ? `- ${candidate.name}`
      : `- ${candidate.name}: ${candidate.description}`,
  );
  return (
    `${header}Call search_docs again with \`library\` set to one of the indexed libraries. Closest:\n` +
    lines.join("\n")
  );
}

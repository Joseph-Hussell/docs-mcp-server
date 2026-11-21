/**
 * The window of a long text that starts at its matched text, shared by the
 * decision ranker's excerpts and the answer stage's sources.
 */

/**
 * Where a `budget`-long window of a text starts when it is anchored at the
 * matched text: at the match, moved back so the window stays full near the end,
 * and never before the start.
 * @param textLength Characters of the whole text.
 * @param matchAt Index of the matched text in the text, 0 or more.
 * @param budget Characters of the window.
 * @returns The index the window starts at.
 */
export function matchWindowStart(
  textLength: number,
  matchAt: number,
  budget: number,
): number {
  return Math.max(0, Math.min(matchAt, textLength - budget));
}

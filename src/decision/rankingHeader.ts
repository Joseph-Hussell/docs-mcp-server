/**
 * The header lines of a `search_docs` response produced by the keyword
 * fallback and the decision and answer stages. The text is contract: callers read it, so it is written here
 * and nowhere else.
 */
import type { RankingReport } from "./RankedSearchTool";

/** The line after a `no` verdict. */
const CLOSEST_MATCHES_NOTE =
  "NOTE: These are the closest matches; they probably do not answer the question.";

/** What the answer stage did for the response. */
export interface AnswerHeaderState {
  /** Whether the response is a written answer. */
  answered?: boolean;
  /** Why there is no written answer, when one was attempted or the stage is paused. */
  note?: string;
  /** Printed before the decision and answer notes. */
  retrievalNote?: string;
}

/**
 * Formats the header: the mode line, the `ANSWER_IN_SOURCES:` line when the
 * decision model ranked the results, then the notes in pipeline order: the
 * retrieval note, the decision stage's, the answer stage's. Each line ends with
 * a newline.
 * @param report The report of the decision stage, if it ran.
 * @param answerState What the answer stage did, and the retrieval note when the
 *   search fell back to keyword results; omitted when there is neither.
 * @returns The header, or an empty string when there is no report, no answer and no note.
 */
export function rankingHeader(
  report: RankingReport | undefined,
  answerState: AnswerHeaderState = {},
): string {
  const { answered = false, note, retrievalNote } = answerState;
  if (!report && !answered && !note && !retrievalNote) {
    return "";
  }
  const lines: string[] = [];
  if (answered) {
    lines.push("MODE: answer");
  } else if (report) {
    lines.push(`MODE: ${report.mode}`);
  } else {
    lines.push("MODE: search-order");
  }
  if (report?.mode === "ranked") {
    const verdict = report.verdict ?? "no";
    const probability = (report.answerProbability ?? 0).toFixed(2);
    lines.push(`ANSWER_IN_SOURCES: ${verdict} (${probability})`);
    if (verdict === "no") {
      lines.push(CLOSEST_MATCHES_NOTE);
    }
  }
  if (retrievalNote) {
    lines.push(`NOTE: ${retrievalNote}`);
  }
  if (report?.mode !== "ranked" && report?.note) {
    lines.push(`NOTE: ${report.note}`);
  }
  if (note) {
    lines.push(`NOTE: ${note}`);
  }
  return `${lines.join("\n")}\n`;
}

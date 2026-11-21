/**
 * The header lines of a `search_docs` response produced by the keyword
 * fallback, library resolution and the decision and answer stages. The text is contract: callers read it, so it is written here
 * and nowhere else.
 */
import { agentTextNote } from "../pageChecks/agentTextNote";
import { checkedLine } from "../refresh/freshness";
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
  /** The library the server chose from the question, and the probability of the pick. */
  library?: { name: string; probability: number };
  /** The other libraries of the family searched for the ranked pool. */
  alsoSearched?: string[];
  /** The numbers of the results with text addressed to AI agents, as printed; noted last. */
  agentTextResults?: number[];
  /** When the searched library version was last checked; printed only in a header that prints anyway. */
  checkedAt?: Date;
  /** The current time, for the age of the last check; the system clock by default. */
  now?: Date;
}

/**
 * Formats the header: the mode line, the `LIBRARY:` line when the server chose
 * the library, the `ALSO_SEARCHED:` line when other libraries of the family
 * were searched, the `CHECKED:` line when the date of the last check is known,
 * the `ANSWER_IN_SOURCES:` line when the decision model ranked the results, the
 * `BEST_SOURCE:` line after a `yes` verdict when the report names a best source,
 * the `ALL_PARTS_IN_SOURCES:` line after a `yes` verdict when the report says
 * whether every part of the question is answered, then the notes in pipeline
 * order: the retrieval note, the decision stage's, the answer stage's, and last
 * the note naming the results with text addressed to AI agents. Each line ends
 * with a newline.
 * @param report The report of the decision stage, if it ran.
 * @param answerState What the answer stage did, the retrieval note when the
 *   search fell back to keyword results, the chosen library, the other
 *   libraries searched, the marked results and the time of the last check;
 *   omitted when there is none of these.
 * @returns The header, or an empty string when there is no report, no answer,
 *   no note, no chosen library, no other library searched and no marked result
 *   (the time of the last check alone prints no header).
 */
export function rankingHeader(
  report: RankingReport | undefined,
  answerState: AnswerHeaderState = {},
): string {
  const { answered = false, note, retrievalNote, library } = answerState;
  const alsoSearched = answerState.alsoSearched ?? [];
  const agentText = agentTextNote(answerState.agentTextResults ?? []);
  if (
    !report &&
    !answered &&
    !note &&
    !retrievalNote &&
    !library &&
    alsoSearched.length === 0 &&
    !agentText
  ) {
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
  if (library) {
    lines.push(
      `LIBRARY: ${library.name} (chosen from the question, ${library.probability.toFixed(2)})`,
    );
  }
  if (alsoSearched.length > 0) {
    lines.push(`ALSO_SEARCHED: ${alsoSearched.join(", ")}`);
  }
  if (answerState.checkedAt) {
    lines.push(checkedLine(answerState.checkedAt, answerState.now ?? new Date()));
  }
  if (report?.mode === "ranked") {
    const verdict = report.verdict ?? "no";
    const probability = (report.answerProbability ?? 0).toFixed(2);
    lines.push(`ANSWER_IN_SOURCES: ${verdict} (${probability})`);
    if (verdict === "no") {
      lines.push(CLOSEST_MATCHES_NOTE);
    } else {
      if (report.bestSource) {
        const { url, probability: best } = report.bestSource;
        lines.push(`BEST_SOURCE: ${url} (${best.toFixed(2)})`);
      }
      if (report.allParts) {
        const { verdict: allParts, probability: complete } = report.allParts;
        lines.push(`ALL_PARTS_IN_SOURCES: ${allParts} (${complete.toFixed(2)})`);
      }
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
  if (agentText) {
    lines.push(`NOTE: ${agentText}`);
  }
  return `${lines.join("\n")}\n`;
}

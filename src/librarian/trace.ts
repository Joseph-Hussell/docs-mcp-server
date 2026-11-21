/**
 * The answer stage's trace file: one JSON line per lookup that reaches the
 * answer stage's lookup, written when `librarian.traceFile` is set. Writing
 * never fails or slows a lookup; a failed write is logged once per file. The
 * lines hold documentation text and answers, never keys.
 */
import { appendFile, mkdir } from "node:fs/promises";
import path from "node:path";
import { logger } from "../utils/logger";
import type { SourceAnchor } from "./config";
import type { AnswerStatus } from "./types";

/** How a traced lookup ended. */
export type LibrarianTraceOutcome =
  | AnswerStatus
  | "failed"
  | "busy"
  | "skipped-verdict-no"
  | "no-results";

/** One of the first `sourceLimit` results of a traced lookup, as a source. */
export interface LibrarianTraceSource {
  /** Its source number, from 1. */
  n: number;
  url: string;
  /** Characters of the result's whole content. */
  chars: number;
  /**
   * The text the answer model reads (after the character caps; empty when the
   * total cap left it out).
   */
  text: string;
  /** The pick's probability; absent when the pick did not read it. */
  pickProbability?: number;
  /** Whether `text` was cut from a window that does not start at character 0. */
  anchored: boolean;
}

/** One line of the trace file. */
export interface LibrarianTraceRecord {
  /** When the lookup finished, ISO 8601. */
  ts: string;
  query: string;
  library: string;
  /** The requested version; null when none was given. */
  version: string | null;
  outcome: LibrarianTraceOutcome;
  /** The note's reason when the answer failed. */
  error?: string;
  /** The ranked search's verdict; null without one. */
  verdict: "yes" | "no" | null;
  /** The ranked search's answer probability; null without one. */
  answerProbability: number | null;
  /** Wall times (ms); null for a step that did not run. */
  ms: {
    search: number;
    waiting: number | null;
    classify: number | null;
    answerModel: number[];
    check: number | null;
    total: number;
  };
  kind: { fromDecision?: string; final?: string };
  sources: LibrarianTraceSource[];
  /** The answer model's reply that was parsed: the last one when it was asked twice. */
  rawAnswer?: string;
  /** Answer model calls made. */
  modelCalls: number;
  /** The prose statements as split for the statement check, when it ran. */
  statements?: Array<{
    text: string;
    cited: number[];
    probability?: number;
    removed: boolean;
  }>;
  /** Numbers of the sources the statement check read, when it ran. */
  checkedAgainst?: number[];
  /** The answer returned, after the checks. */
  final?: {
    status: AnswerStatus;
    answer: string;
    caveats: string[];
    /** Numbers of the sources it cites. */
    sources: number[];
  };
  settings: {
    sourceLimit: number;
    sourceChars: number;
    totalChars: number;
    supportThreshold: number;
    sourceAnchor: SourceAnchor;
  };
}

/** Files whose write failure was already logged. */
const warned = new Set<string>();

/**
 * Appends one record to the trace file as a JSON line, creating its folder when
 * missing. The record is serialized before the first await, so later changes to
 * it are not written. The returned promise never rejects: a failed write is
 * logged once per file at warn level and otherwise ignored.
 * @param file The trace file.
 * @param record The record to append.
 */
export async function appendLibrarianTrace(
  file: string,
  record: LibrarianTraceRecord,
): Promise<void> {
  try {
    const line = `${JSON.stringify(record)}\n`;
    await mkdir(path.dirname(path.resolve(file)), { recursive: true });
    await appendFile(file, line, "utf8");
  } catch (error) {
    if (!warned.has(file)) {
      warned.add(file);
      logger.warn(
        `⚠️  Could not write the librarian trace file ${file}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
}

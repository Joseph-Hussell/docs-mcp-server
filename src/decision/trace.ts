/**
 * The decision stage's trace file: one JSON line per lookup that reaches the
 * ranker, written when `decision.traceFile` is set. Writing never fails or
 * slows a lookup; a failed write is logged once per file.
 */
import { appendFile, mkdir } from "node:fs/promises";
import path from "node:path";
import { logger } from "../utils/logger";
import type { FirstCutTrace, PickTrace, RankTraceSettings } from "./DecisionRanker";

/** One candidate of a traced lookup. */
export interface DecisionTraceCandidate {
  url: string;
  /** 1-based position in the search order given to the ranker. */
  searchRank: number;
  /** The first cut's expected score; undefined when the first cut did not grade it. */
  firstCutScore?: number;
  /** 1-based position after the first cut's ordering; undefined when the ranker failed. */
  firstCutRank?: number;
  /**
   * 1-based position in the order the pick's candidates were chosen from;
   * undefined when the ranker failed.
   */
  keepRank?: number;
  /** Whether it was read in the pick; undefined when the ranker failed. */
  kept?: boolean;
  /** The pick's probability for its option; undefined when not kept. */
  pickProbability?: number;
  /** Whether its excerpts were cut at the matched text; undefined when the ranker failed. */
  anchored?: boolean;
  /** Characters of its content. */
  contentChars: number;
  /** 1-based position in the results returned to the caller, null when not returned. */
  finalRank: number | null;
}

/** One line of the trace file: one lookup that reached the ranker. */
export interface DecisionTraceRecord {
  /** When the lookup finished, ISO 8601. */
  ts: string;
  query: string;
  library: string;
  /** The requested version; null when none was given. */
  version: string | null;
  /** Candidates given to the ranker. */
  poolSize: number;
  /** The ranker's tuning settings; absent when the ranker failed. */
  settings?: RankTraceSettings;
  /** Wall times (ms); `firstCut` and `pick` are null when the ranker reported none. */
  ms: { search: number; firstCut: number | null; pick: number | null; total: number };
  /** The first cut's requests; absent when the ranker failed. */
  firstCut?: FirstCutTrace;
  /** The pick's requests; absent when none completed. */
  pick?: PickTrace;
  candidates: DecisionTraceCandidate[];
  /** Null when the ranker failed. */
  answerProbability: number | null;
  /** Null when the ranker failed. */
  bestProbability: number | null;
  /** The report's verdict; null when the results are in search order. */
  verdict: "yes" | "no" | null;
  /** The report's mode. */
  mode: "ranked" | "search-order";
  /** The ranker's error message, when it failed. */
  error?: string;
}

/** Files whose write failure was already logged. */
const warned = new Set<string>();

/**
 * Appends one record to the trace file as a JSON line, creating its folder when
 * missing. The returned promise never rejects: a failed write is logged once
 * per file at warn level and otherwise ignored.
 * @param file The trace file.
 * @param record The record to append.
 */
export async function appendDecisionTrace(
  file: string,
  record: DecisionTraceRecord,
): Promise<void> {
  try {
    await mkdir(path.dirname(path.resolve(file)), { recursive: true });
    await appendFile(file, `${JSON.stringify(record)}\n`, "utf8");
  } catch (error) {
    if (!warned.has(file)) {
      warned.add(file);
      logger.warn(
        `⚠️  Could not write the decision trace file ${file}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
}

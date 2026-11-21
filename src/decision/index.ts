/**
 * The decision stage behind `search_docs`: builds the stage (client, ranker and
 * settings) from the configuration and the wrapper around `SearchTool` that
 * uses it.
 */
import type { SearchTool } from "../tools/SearchTool";
import { logger } from "../utils/logger";
import type { DecisionConfig } from "./config";
import { DecisionRanker } from "./DecisionRanker";
import {
  type DecisionStage,
  RankedSearchTool,
  type StageOutcomeListener,
} from "./RankedSearchTool";
import { SystemOneClient } from "./SystemOneClient";

export type {
  AttentionSetting,
  DecisionConfig,
  ExcerptAnchor,
  KeepRule,
} from "./config";
export type {
  CandidateTrace,
  FirstCutTrace,
  PickTrace,
  RankerSettings,
  RankOutcome,
  RankTrace,
  RankTraceSettings,
} from "./DecisionRanker";
export { DecisionRanker } from "./DecisionRanker";
export type {
  DecisionStage,
  RankedSearchOptions,
  RankedSearchResult,
  RankedSearchSettings,
  RankingReport,
  StageOutcome,
  StageOutcomeListener,
} from "./RankedSearchTool";
export { RankedSearchTool } from "./RankedSearchTool";
export { rankingHeader } from "./rankingHeader";
export { SystemOneClient } from "./SystemOneClient";
export type { DecisionTraceCandidate, DecisionTraceRecord } from "./trace";
export { appendDecisionTrace } from "./trace";
export * from "./types";

/** A configuration holding the `decision` section, such as `AppConfig`. */
export interface DecisionConfigSource {
  decision: DecisionConfig;
}

/**
 * Builds a decision stage from a configuration: the client, the ranker on it
 * and the wrapper's settings, all from the `decision` section. Called at start
 * and by the connection registry whenever the decision connection changes.
 * @param config The configuration, or one whose `decision` section is the
 *   effective one.
 * @returns The stage, or `null` when `decision.baseUrl` is empty.
 */
export function createDecisionStage(config: DecisionConfigSource): DecisionStage | null {
  const {
    baseUrl,
    apiKey,
    keep,
    firstCutChars,
    excerptChars,
    maxConcurrency,
    poolSize,
    answerThreshold,
    timeoutMs,
    retryAfterMs,
    traceFile,
    excerptAnchor,
    includeHeadings,
    keepRule,
    firstCutAttention,
    pickAttention,
    verdictAttention,
  } = config.decision;
  if (baseUrl === "") {
    return null;
  }
  logger.info("🧭 Decision model configured: search_docs results are ranked");
  const client = new SystemOneClient({ baseUrl, apiKey });
  return {
    client,
    ranker: new DecisionRanker(client, {
      keep,
      firstCutChars,
      excerptChars,
      maxConcurrency,
      excerptAnchor,
      includeHeadings,
      keepRule,
      firstCutAttention,
      pickAttention,
      verdictAttention,
    }),
    settings: { poolSize, answerThreshold, timeoutMs, retryAfterMs, traceFile },
  };
}

/**
 * Wraps the search tool with the decision stage.
 * @param search The search tool.
 * @param getStage Returns the current decision stage, or `null` when no decision
 *   model is configured; called once per search.
 * @param onOutcome Told whether each ranking attempt worked; see {@link RankedSearchTool}.
 * @returns The wrapper the `search_docs` tool calls.
 */
export function createRankedSearch(
  search: SearchTool,
  getStage: () => DecisionStage | null,
  onOutcome?: StageOutcomeListener<DecisionStage>,
): RankedSearchTool {
  return new RankedSearchTool(search, getStage, onOutcome);
}

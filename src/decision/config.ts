/**
 * The `decision` configuration section: defaults and schema of the decision
 * stage behind `search_docs`. `src/fork/config.ts` collects it and
 * `src/utils/config.ts` spreads it into the application configuration, so this
 * file must not import from `src/utils/config.ts`.
 */
import { z } from "zod";

/** Default settings of the decision stage. An empty `baseUrl` turns it off. */
export const DECISION_DEFAULT_CONFIG = {
  /** Decision model server; empty disables the stage. */
  baseUrl: "",
  /** Bearer key for that server. */
  apiKey: "",
  /** Results retrieved for ranking. */
  poolSize: 50,
  /** Results read together in the pick. */
  keep: 8,
  /** Characters of each result the first cut reads; 0 reads all of it. */
  firstCutChars: 1200,
  /** Characters of each result the pick reads. */
  excerptChars: 8000,
  /** Probability at or above which the verdict is yes. */
  answerThreshold: 0.5,
  /** First-cut requests in flight. */
  maxConcurrency: 16,
  /** Deadline for the whole stage (ms). */
  timeoutMs: 20_000,
  /** Pause after a failure (ms). */
  retryAfterMs: 30_000,
};

/**
 * Schema of the `decision` section. `keep` stays below 16 so the pick's choice
 * question, which adds a `none` option, has at most 16 options.
 */
export const decisionConfigSchema = z
  .object({
    baseUrl: z.string().trim().default(DECISION_DEFAULT_CONFIG.baseUrl),
    apiKey: z.string().trim().default(DECISION_DEFAULT_CONFIG.apiKey),
    poolSize: z.coerce
      .number()
      .int()
      .min(1)
      .max(100)
      .default(DECISION_DEFAULT_CONFIG.poolSize),
    keep: z.coerce.number().int().min(1).max(15).default(DECISION_DEFAULT_CONFIG.keep),
    firstCutChars: z.coerce
      .number()
      .int()
      .min(0)
      .default(DECISION_DEFAULT_CONFIG.firstCutChars),
    excerptChars: z.coerce
      .number()
      .int()
      .min(1)
      .default(DECISION_DEFAULT_CONFIG.excerptChars),
    answerThreshold: z.coerce
      .number()
      .min(0)
      .max(1)
      .default(DECISION_DEFAULT_CONFIG.answerThreshold),
    maxConcurrency: z.coerce
      .number()
      .int()
      .min(1)
      .default(DECISION_DEFAULT_CONFIG.maxConcurrency),
    timeoutMs: z.coerce
      .number()
      .int()
      .positive()
      .default(DECISION_DEFAULT_CONFIG.timeoutMs),
    retryAfterMs: z.coerce
      .number()
      .int()
      .min(0)
      .default(DECISION_DEFAULT_CONFIG.retryAfterMs),
  })
  .default(DECISION_DEFAULT_CONFIG);

/** The `decision` section as loaded. */
export type DecisionConfig = z.infer<typeof decisionConfigSchema>;

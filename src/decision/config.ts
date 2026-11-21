/**
 * The `decision` configuration section: defaults and schema of the decision
 * stage behind `search_docs`. `src/fork/config.ts` collects it and
 * `src/utils/config.ts` spreads it into the application configuration, so this
 * file must not import from `src/utils/config.ts`.
 */
import { z } from "zod";

/** Where the first-cut and pick excerpts are cut from; see {@link DECISION_DEFAULT_CONFIG}. */
export const EXCERPT_ANCHORS = ["start", "match"] as const;
/** Where an excerpt is cut from: the start of the result or the matched chunk. */
export type ExcerptAnchor = (typeof EXCERPT_ANCHORS)[number];
/** Which candidates the pick reads and how the rest are ordered. */
export const KEEP_RULES = ["first-cut", "fused", "search"] as const;
/** Which candidates the pick reads and how the rest are ordered. */
export type KeepRule = (typeof KEEP_RULES)[number];

/** Reading mode asked for in a step's requests; `""` asks for none. */
export const ATTENTION_SETTINGS = ["", "causal", "bidirectional"] as const;
/** Reading mode asked for in a step's requests; `""` asks for none. */
export type AttentionSetting = (typeof ATTENTION_SETTINGS)[number];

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
  /** File the stage appends one JSON line per ranked lookup to; empty writes none. */
  traceFile: "",
  /** Where excerpts are cut from; `start` reads from the start. */
  excerptAnchor: "start" as ExcerptAnchor,
  /** Put the page title and heading path in front of each excerpt. */
  includeHeadings: false,
  /** Which candidates the pick reads; `first-cut` keeps the best graded. */
  keepRule: "first-cut" as KeepRule,
  /** Reading mode asked for in first-cut requests; empty asks for none. */
  firstCutAttention: "" as AttentionSetting,
  /** Reading mode asked for in pick requests; empty asks for none. */
  pickAttention: "" as AttentionSetting,
  /**
   * Reading mode of the pick's yes/no questions, asked in their own request;
   * empty asks them with the choice in one request.
   */
  verdictAttention: "" as AttentionSetting,
};

/**
 * A boolean that reads "false", "0", "no", "off" and blank strings as false,
 * like the booleans of `src/utils/config.ts`, which this file must not import.
 */
const flag = z
  .union([z.boolean(), z.string()])
  .transform((value) => {
    if (typeof value === "boolean") return value;
    const lower = value.toLowerCase().trim();
    return !["false", "0", "no", "off", ""].includes(lower);
  })
  .pipe(z.boolean());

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
    traceFile: z.string().trim().default(DECISION_DEFAULT_CONFIG.traceFile),
    excerptAnchor: z.enum(EXCERPT_ANCHORS).default(DECISION_DEFAULT_CONFIG.excerptAnchor),
    includeHeadings: flag.default(DECISION_DEFAULT_CONFIG.includeHeadings),
    keepRule: z.enum(KEEP_RULES).default(DECISION_DEFAULT_CONFIG.keepRule),
    firstCutAttention: z
      .enum(ATTENTION_SETTINGS)
      .default(DECISION_DEFAULT_CONFIG.firstCutAttention),
    pickAttention: z
      .enum(ATTENTION_SETTINGS)
      .default(DECISION_DEFAULT_CONFIG.pickAttention),
    verdictAttention: z
      .enum(ATTENTION_SETTINGS)
      .default(DECISION_DEFAULT_CONFIG.verdictAttention),
  })
  .default(DECISION_DEFAULT_CONFIG);

/** The `decision` section as loaded. */
export type DecisionConfig = z.infer<typeof decisionConfigSchema>;

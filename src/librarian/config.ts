/**
 * The `librarian` configuration section: defaults and schema of the answer stage
 * behind `search_docs`. `src/fork/config.ts` collects it and `src/utils/config.ts`
 * spreads it into the application configuration, so this file must not import
 * from `src/utils/config.ts`.
 */
import { z } from "zod";

/** Where a long source is cut for the answer model; see {@link LIBRARIAN_DEFAULT_CONFIG}. */
export const SOURCE_ANCHORS = ["start", "match"] as const;
/** Where a long source is cut: from its start or at its matched text. */
export type SourceAnchor = (typeof SOURCE_ANCHORS)[number];

/** Default settings of the answer stage. An empty `model` turns it off. */
export const LIBRARIAN_DEFAULT_CONFIG = {
  /** `provider:model`; empty disables the stage. */
  model: "",
  /** Endpoint of an OpenAI-compatible server; empty uses the provider's default. */
  baseUrl: "",
  /** Key for the model; for `anthropic`, empty falls back to `ANTHROPIC_API_KEY`. */
  apiKey: "",
  /** Results given to the model. */
  sourceLimit: 5,
  /** Characters of each result given to the model. */
  sourceChars: 8000,
  /** Cap on all sources together (characters). */
  totalChars: 40_000,
  /** Sampling temperature; not sent to `anthropic` models. */
  temperature: 0.3,
  /** Most tokens in a reply. */
  maxOutputTokens: 1500,
  /** JSON object merged into the model request; empty for none. */
  requestOptions: "",
  /** File whose text replaces the built-in prompt; empty for the built-in one. */
  promptFile: "",
  /** Probability of support under which a statement is removed. */
  supportThreshold: 0.5,
  /** Deadline for the stage (ms). */
  timeoutMs: 60_000,
  /** Pause after the model was unreachable or too slow (ms). */
  retryAfterMs: 30_000,
  /** Answers written at once; the others wait in line. */
  maxConcurrency: 2,
  /** Longest wait in line before a lookup returns its results with a busy note (ms). */
  maxWaitMs: 30_000,
  /** File to append one trace line to per answer-stage lookup; empty writes none. */
  traceFile: "",
  /**
   * Where a result longer than `sourceChars` is cut: from its `start`, or
   * starting at its `match`ed text, moved back near the end so it stays full.
   */
  sourceAnchor: "start" as SourceAnchor,
};

/**
 * `requestOptions` as a JSON string. A config file may also hold it as a YAML
 * mapping, which is turned into the same JSON, so writing it unquoted does not
 * make the whole file invalid.
 */
const requestOptionsSchema = z
  .union([z.string(), z.record(z.string(), z.unknown())])
  .transform((value) =>
    typeof value === "string" ? value.trim() : JSON.stringify(value),
  );

/** Schema of the `librarian` section. */
export const librarianConfigSchema = z
  .object({
    model: z.string().trim().default(LIBRARIAN_DEFAULT_CONFIG.model),
    baseUrl: z.string().trim().default(LIBRARIAN_DEFAULT_CONFIG.baseUrl),
    apiKey: z.string().trim().default(LIBRARIAN_DEFAULT_CONFIG.apiKey),
    sourceLimit: z.coerce
      .number()
      .int()
      .min(1)
      .max(20)
      .default(LIBRARIAN_DEFAULT_CONFIG.sourceLimit),
    sourceChars: z.coerce
      .number()
      .int()
      .min(200)
      .default(LIBRARIAN_DEFAULT_CONFIG.sourceChars),
    totalChars: z.coerce
      .number()
      .int()
      .min(200)
      .default(LIBRARIAN_DEFAULT_CONFIG.totalChars),
    temperature: z.coerce
      .number()
      .min(0)
      .max(2)
      .default(LIBRARIAN_DEFAULT_CONFIG.temperature),
    maxOutputTokens: z.coerce
      .number()
      .int()
      .min(100)
      .default(LIBRARIAN_DEFAULT_CONFIG.maxOutputTokens),
    requestOptions: requestOptionsSchema.default(LIBRARIAN_DEFAULT_CONFIG.requestOptions),
    promptFile: z.string().trim().default(LIBRARIAN_DEFAULT_CONFIG.promptFile),
    supportThreshold: z.coerce
      .number()
      .min(0)
      .max(1)
      .default(LIBRARIAN_DEFAULT_CONFIG.supportThreshold),
    timeoutMs: z.coerce
      .number()
      .int()
      .positive()
      .default(LIBRARIAN_DEFAULT_CONFIG.timeoutMs),
    retryAfterMs: z.coerce
      .number()
      .int()
      .min(0)
      .default(LIBRARIAN_DEFAULT_CONFIG.retryAfterMs),
    maxConcurrency: z.coerce
      .number()
      .int()
      .min(1)
      .max(64)
      .default(LIBRARIAN_DEFAULT_CONFIG.maxConcurrency),
    maxWaitMs: z.coerce
      .number()
      .int()
      .min(0)
      .max(600_000)
      .default(LIBRARIAN_DEFAULT_CONFIG.maxWaitMs),
    traceFile: z.string().trim().default(LIBRARIAN_DEFAULT_CONFIG.traceFile),
    sourceAnchor: z.enum(SOURCE_ANCHORS).default(LIBRARIAN_DEFAULT_CONFIG.sourceAnchor),
  })
  .default(LIBRARIAN_DEFAULT_CONFIG);

/** The `librarian` section as loaded. */
export type LibrarianConfig = z.infer<typeof librarianConfigSchema>;

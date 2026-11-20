/**
 * The `pageChecks` configuration section: the checks a decision model makes of
 * each page and chunk while a library is indexed, and where the index reports
 * are written. `src/fork/config.ts` collects it and `src/utils/config.ts`
 * spreads it into the application configuration, so this file must not import
 * from `src/utils/config.ts`.
 */
import { z } from "zod";

/** Default settings of the page checks and the index reports. */
export const PAGE_CHECKS_DEFAULT_CONFIG = {
  /** A no-content page is skipped below this worth-indexing probability; 0 never skips. */
  skipThreshold: 0.2,
  /** A kept page below this worth-indexing probability is listed as low value. */
  lowValueThreshold: 0.5,
  /** A chunk at or above this probability of text addressed to AI agents is marked. */
  agentTextThreshold: 0.5,
  /** Characters of a page read by the page check. */
  pageChars: 6_000,
  /** Requests to the decision model in flight. */
  maxConcurrency: 16,
  /** Deadline of one request (ms). */
  timeoutMs: 10_000,
  /** Pause after a failed request (ms). */
  retryAfterMs: 30_000,
  /** Entries per list in a report. */
  listLimit: 200,
  /** Directory of the report files; empty puts it beside connections.json. */
  reportDir: "",
};

/** A probability setting, from 0 to 1. */
function probability(defaultValue: number) {
  return z.coerce.number().min(0).max(1).default(defaultValue);
}

/** Schema of the `pageChecks` section. */
export const pageChecksConfigSchema = z
  .object({
    skipThreshold: probability(PAGE_CHECKS_DEFAULT_CONFIG.skipThreshold),
    lowValueThreshold: probability(PAGE_CHECKS_DEFAULT_CONFIG.lowValueThreshold),
    agentTextThreshold: probability(PAGE_CHECKS_DEFAULT_CONFIG.agentTextThreshold),
    pageChars: z.coerce
      .number()
      .int()
      .min(500)
      .max(40_000)
      .default(PAGE_CHECKS_DEFAULT_CONFIG.pageChars),
    maxConcurrency: z.coerce
      .number()
      .int()
      .min(1)
      .max(64)
      .default(PAGE_CHECKS_DEFAULT_CONFIG.maxConcurrency),
    timeoutMs: z.coerce
      .number()
      .int()
      .min(500)
      .max(120_000)
      .default(PAGE_CHECKS_DEFAULT_CONFIG.timeoutMs),
    retryAfterMs: z.coerce
      .number()
      .int()
      .min(0)
      .max(3_600_000)
      .default(PAGE_CHECKS_DEFAULT_CONFIG.retryAfterMs),
    listLimit: z.coerce
      .number()
      .int()
      .min(10)
      .max(5_000)
      .default(PAGE_CHECKS_DEFAULT_CONFIG.listLimit),
    reportDir: z.string().trim().default(PAGE_CHECKS_DEFAULT_CONFIG.reportDir),
  })
  .default(PAGE_CHECKS_DEFAULT_CONFIG);

/** The `pageChecks` section as loaded. */
export type PageChecksConfig = z.infer<typeof pageChecksConfigSchema>;

/** The settings the checker, the run and the report read: the `pageChecks` section. */
export type PageCheckSettings = PageChecksConfig;

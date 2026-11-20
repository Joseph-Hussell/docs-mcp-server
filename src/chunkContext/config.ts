/**
 * The `chunkContext` configuration section: the background pass that writes a
 * line of context for each stored chunk with the answer model.
 * `src/fork/config.ts` collects it and `src/utils/config.ts` spreads it into
 * the application configuration, so this file must not import from
 * `src/utils/config.ts`.
 */
import { z } from "zod";

/** Default settings of the context-line pass. */
export const CHUNK_CONTEXT_DEFAULT_CONFIG = {
  /** Requests to the answer model in flight; 0 turns the pass off. */
  maxConcurrency: 2,
  /** Deadline of one request (ms). */
  timeoutMs: 300_000,
  /** Pause after a failed request (ms). */
  retryAfterMs: 60_000,
  /** Most tokens in one reply. */
  maxOutputTokens: 4000,
  /** Wait after the server starts before older versions are queued (minutes). */
  startupDelayMinutes: 5,
};

/** A whole-number setting from `min` to `max`. */
function wholeRange(min: number, max: number, defaultValue: number) {
  return z.coerce.number().int().min(min).max(max).default(defaultValue);
}

/** Schema of the `chunkContext` section. */
export const chunkContextConfigSchema = z
  .object({
    maxConcurrency: wholeRange(0, 16, CHUNK_CONTEXT_DEFAULT_CONFIG.maxConcurrency),
    timeoutMs: wholeRange(5000, 1_800_000, CHUNK_CONTEXT_DEFAULT_CONFIG.timeoutMs),
    retryAfterMs: wholeRange(0, 3_600_000, CHUNK_CONTEXT_DEFAULT_CONFIG.retryAfterMs),
    maxOutputTokens: wholeRange(
      500,
      32_000,
      CHUNK_CONTEXT_DEFAULT_CONFIG.maxOutputTokens,
    ),
    startupDelayMinutes: z.coerce
      .number()
      .min(0)
      .max(1440)
      .default(CHUNK_CONTEXT_DEFAULT_CONFIG.startupDelayMinutes),
  })
  .default(CHUNK_CONTEXT_DEFAULT_CONFIG);

/** The `chunkContext` section as loaded. */
export type ChunkContextConfig = z.infer<typeof chunkContextConfigSchema>;

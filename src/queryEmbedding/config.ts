/**
 * The `queryEmbedding` configuration section: the deadline and the pause of the
 * embedding of a search query. `src/fork/config.ts` collects it and
 * `src/utils/config.ts` spreads it into the application configuration, so this
 * file must not import from `src/utils/config.ts`.
 */
import { z } from "zod";

/** Default settings of the query embedding. */
export const QUERY_EMBEDDING_DEFAULT_CONFIG = {
  /** Deadline for embedding a search query (ms). */
  timeoutMs: 10_000,
  /** Time without embedding requests after a failure (ms). */
  retryAfterMs: 30_000,
};

/** Schema of the `queryEmbedding` section. A `retryAfterMs` of 0 means no pause. */
export const queryEmbeddingConfigSchema = z
  .object({
    timeoutMs: z.coerce
      .number()
      .int()
      .positive()
      .default(QUERY_EMBEDDING_DEFAULT_CONFIG.timeoutMs),
    retryAfterMs: z.coerce
      .number()
      .int()
      .min(0)
      .default(QUERY_EMBEDDING_DEFAULT_CONFIG.retryAfterMs),
  })
  .default(QUERY_EMBEDDING_DEFAULT_CONFIG);

/** The `queryEmbedding` section as loaded. */
export type QueryEmbeddingConfig = z.infer<typeof queryEmbeddingConfigSchema>;

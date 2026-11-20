/**
 * The `libraries` configuration section: how `search_docs` chooses the library
 * for a query that names none and which libraries it searches together.
 * `src/fork/config.ts` collects it and `src/utils/config.ts` spreads it into the
 * application configuration, so this file must not import from
 * `src/utils/config.ts`.
 */
import { z } from "zod";

/** Default settings of library resolution and family search. */
export const LIBRARIES_DEFAULT_CONFIG = {
  /** Probability at or above which the picked library is searched. */
  confidenceThreshold: 0.8,
  /** Indexed libraries offered in one question, beside the reference names. */
  optionsPerQuestion: 100,
  /** Libraries searched together: the searched one and its siblings. */
  familyLimit: 3,
  /** Candidates listed when no library is chosen. */
  candidateLimit: 8,
  /** Deadline for choosing the library (ms). */
  timeoutMs: 5_000,
  /** Path of the catalog file; empty puts it beside connections.json. */
  catalogFile: "",
};

/** Schema of the `libraries` section. A `familyLimit` of 1 searches no siblings. */
export const librariesConfigSchema = z
  .object({
    confidenceThreshold: z.coerce
      .number()
      .min(0)
      .max(1)
      .default(LIBRARIES_DEFAULT_CONFIG.confidenceThreshold),
    optionsPerQuestion: z.coerce
      .number()
      .int()
      .min(2)
      .max(200)
      .default(LIBRARIES_DEFAULT_CONFIG.optionsPerQuestion),
    familyLimit: z.coerce
      .number()
      .int()
      .min(1)
      .max(10)
      .default(LIBRARIES_DEFAULT_CONFIG.familyLimit),
    candidateLimit: z.coerce
      .number()
      .int()
      .min(1)
      .max(50)
      .default(LIBRARIES_DEFAULT_CONFIG.candidateLimit),
    timeoutMs: z.coerce
      .number()
      .int()
      .positive()
      .default(LIBRARIES_DEFAULT_CONFIG.timeoutMs),
    catalogFile: z.string().trim().default(LIBRARIES_DEFAULT_CONFIG.catalogFile),
  })
  .default(LIBRARIES_DEFAULT_CONFIG);

/** The `libraries` section as loaded. */
export type LibrariesConfig = z.infer<typeof librariesConfigSchema>;

/** The settings the resolver and the wrapper read: the `libraries` section. */
export type LibrariesSettings = LibrariesConfig;

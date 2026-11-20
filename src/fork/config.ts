/**
 * Every configuration section the fork adds, collected in one place.
 * `src/utils/config.ts` spreads {@link FORK_DEFAULT_CONFIG} into `DEFAULT_CONFIG`
 * and {@link forkConfigShape} into `AppConfigSchema`, so each fork section gets
 * its defaults, its validation, a place in the generated config file and
 * environment variables named after its paths (`DOCS_MCP_DECISION_BASE_URL`).
 * A new section is added here and in its feature's directory, not in
 * `src/utils/config.ts`, which this file must not import.
 */
import {
  CHUNK_CONTEXT_DEFAULT_CONFIG,
  chunkContextConfigSchema,
} from "../chunkContext/config";
import {
  CONNECTIONS_DEFAULT_CONFIG,
  connectionsConfigSchema,
} from "../connections/config";
import { DECISION_DEFAULT_CONFIG, decisionConfigSchema } from "../decision/config";
import { LIBRARIAN_DEFAULT_CONFIG, librarianConfigSchema } from "../librarian/config";
import { LIBRARIES_DEFAULT_CONFIG, librariesConfigSchema } from "../libraries/config";
import { PAGE_CHECKS_DEFAULT_CONFIG, pageChecksConfigSchema } from "../pageChecks/config";
import {
  QUERY_EMBEDDING_DEFAULT_CONFIG,
  queryEmbeddingConfigSchema,
} from "../queryEmbedding/config";
import { REFRESH_DEFAULT_CONFIG, refreshConfigSchema } from "../refresh/config";

/** The defaults of every fork section, keyed by section. */
export const FORK_DEFAULT_CONFIG = {
  chunkContext: CHUNK_CONTEXT_DEFAULT_CONFIG,
  connections: CONNECTIONS_DEFAULT_CONFIG,
  decision: DECISION_DEFAULT_CONFIG,
  librarian: LIBRARIAN_DEFAULT_CONFIG,
  libraries: LIBRARIES_DEFAULT_CONFIG,
  pageChecks: PAGE_CHECKS_DEFAULT_CONFIG,
  queryEmbedding: QUERY_EMBEDDING_DEFAULT_CONFIG,
  refresh: REFRESH_DEFAULT_CONFIG,
};

/** The schema of every fork section, keyed by section, for `z.object()`. */
export const forkConfigShape = {
  chunkContext: chunkContextConfigSchema,
  connections: connectionsConfigSchema,
  decision: decisionConfigSchema,
  librarian: librarianConfigSchema,
  libraries: librariesConfigSchema,
  pageChecks: pageChecksConfigSchema,
  queryEmbedding: queryEmbeddingConfigSchema,
  refresh: refreshConfigSchema,
};

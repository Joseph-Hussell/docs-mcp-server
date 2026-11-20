/**
 * The query embedding: a deadline and a pause around the embedding of a search
 * query, the per-search record of a keyword fallback, and the `queryEmbedding`
 * configuration section.
 */
export {
  QUERY_EMBEDDING_DEFAULT_CONFIG,
  type QueryEmbeddingConfig,
  queryEmbeddingConfigSchema,
} from "./config";
export {
  QueryEmbedder,
  type QueryEmbedding,
  type QueryEmbeddingListener,
  type QueryEmbeddingOutcome,
  type QueryEmbeddingSettings,
  setQueryEmbeddingListener,
} from "./QueryEmbedder";
export {
  keywordFallbackNote,
  recordKeywordFallback,
  withRetrievalScope,
} from "./retrievalScope";

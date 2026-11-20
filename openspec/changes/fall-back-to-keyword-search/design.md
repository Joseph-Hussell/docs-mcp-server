## Context

`DocumentStore.findByContent` has two branches: hybrid search (vector and full text, fused by rank) when the store has an embedding model, and full-text search when it has none. The hybrid branch starts with `embeddings.embedQuery`. If that call rejects, the surrounding `catch` turns it into a `ConnectionError` and the search fails.

The embedding client retries a failed request several times with growing waits. Measured on 2026-11-19 against a closed port, a single `embedQuery` had not returned after 45 seconds. The only timeout that applies is `embeddings.requestTimeoutMs`, which is sized for indexing batches (30 s by default, 120 s in the deployment) and applies per attempt.

The fork already has two stages that fail open with a pause (`RankedSearchTool`, `LibrarianSearchTool`), a header for `search_docs` responses (`rankingHeader`), and a registry that shows each model connection's state (`ConnectionRegistry`).

## Goals / Non-Goals

**Goals**

- A search returns keyword results, quickly, when the query cannot be embedded.
- The caller is told, in the response, that the results are keyword-only and why.
- The Models page shows the embedding connection failing and recovering without a manual test.
- The edit to upstream files stays a few lines.

**Non-Goals**

- Indexing with the embedding model down. It fails as before.
- A note in the CLI `search` command and the web UI search. They get keyword results and the log line.
- Telling a remote caller about the fallback when the store runs in a separate worker process. The results arrive; the note and the Models page state do not (see Decision 3).
- A switch to turn the fallback off.

## Decisions

### Decision 1: Catch at the query embedding, nowhere else

Only the `embedQuery` call is guarded. A failure of the vector query itself, or of anything after it, is a defect in the store and still fails the search. Every rejection of `embedQuery` counts, including a refused key and a vector of the wrong size: in each case keyword results with a stated reason serve the caller better than an error, and the reason reaches the Models page.

### Decision 2: A deadline and a pause of the query embedding's own

The query embedding races a deadline (`queryEmbedding.timeoutMs`, default 10 s). Ten seconds leaves room for a model server that loads the model on the first request, and is far below the retry time of the client. `embedQuery` takes no abort signal, so a request that lost the race keeps running in the background and its result is discarded; the pause keeps such requests from piling up.

After a failure the embedder skips requests for `queryEmbedding.retryAfterMs` (default 30 s, as for the other stages) and answers `{ ok: false }` at once. The pause is kept per embeddings object in a `WeakMap`, so a store that is re-initialized with a new client starts without one.

Alternative considered: lowering `embeddings.requestTimeoutMs`. Rejected: indexing needs the long timeout, and it does not bound the retries.

### Decision 3: The fallback is recorded in an asynchronous scope, not in return types

The store sits five calls below the `search_docs` handler (`DocumentStore`, `DocumentRetrieverService`, `DocumentManagementService`, `SearchTool`, `RankedSearchTool`), all through upstream signatures that return result arrays. Carrying a flag through them means changing every one. Instead, `RankedSearchTool.execute` runs the search inside an `AsyncLocalStorage` scope, and the query embedder writes the reason into the scope that is current when it falls back. Outside a scope the write does nothing.

This is exact per search under concurrency, needs one line in the store and no signature change. Its limit: the scope does not cross a process boundary, so with a remote worker the note is missing. That is acceptable: the results are still returned, and the worker logs the fallback.

Alternative considered: a process-wide "currently paused" flag read by the handler. Rejected: it mislabels a search that ran just before or after the pause.

### Decision 4: One note line, in the existing header

`rankingHeader` gains a retrieval note, printed after the mode and verdict lines and before the decision and answer notes (pipeline order). With no decision or answer stage the header is otherwise empty, so a fallback alone produces `MODE: search-order` and the note. The text is fixed apart from the reason:

```
NOTE: Keyword search only: <reason>. Results can miss pages that use other words than the query.
```

Reasons are written by the fork, never copied from the server: `the embedding model did not answer within <n> ms`, `the embedding model's server answered with HTTP <status>`, `the embedding model could not be reached`. The raw error goes to the debug log only.

A search that falls back and finds nothing returns the header followed by the usual "No results found" line: a caller must not read an empty keyword result as "the documentation has nothing".

### Decision 5: Outcomes reach the registry through one listener slot

`src/queryEmbedding` exposes `setQueryEmbeddingListener`. `getConnectionRegistry` sets it when it creates the registry: `{ ok: true }` after an obtained embedding, `{ ok: false, reason }` after a failed request. Searches answered during a pause report nothing, so the state keeps the time of the real failure. One slot is enough: a process has one registry.

### Decision 6: The decision and answer stages are unchanged

They work on whatever the search returns. On keyword results the decision model's ranking and verdict matter more, not less.

## Program Design

```
src/
  queryEmbedding/                 # fork-owned
+   config.ts                     # the `queryEmbedding` section: defaults and schema
+   QueryEmbedder.ts              # deadline, pause, failure reasons, listener slot
+   QueryEmbedder.test.ts
+   retrievalScope.ts             # AsyncLocalStorage scope that records a fallback
+   retrievalScope.test.ts
+   index.ts
  fork/
~   config.ts                     # lists the `queryEmbedding` section
  store/
~   DocumentStore.ts              # findByContent: embed through QueryEmbedder; full-text branch when it fails
~   DocumentStore.test.ts         # fallback, pause, unchanged hybrid and no-model paths
  decision/
~   RankedSearchTool.ts           # runs execute inside a retrieval scope; RankedSearchResult.retrievalNote
~   RankedSearchTool.test.ts
~   rankingHeader.ts              # retrieval note line
~   rankingHeader.test.ts
  librarian/
~   LibrarianSearchTool.test.ts   # retrievalNote survives every path (code changes only if a path drops it)
  mcp/
~   mcpServer.ts                  # search_docs passes retrievalNote to the header, also when nothing was found
  connections/
~   index.ts                      # sets the listener that reports to the registry
docs/
  setup/
~   configuration.md              # the `queryEmbedding` rows
  guides/
~   model-connections.md          # the embedding state follows searches; what a fallback looks like
```

`src/queryEmbedding/config.ts`

```ts
export const QUERY_EMBEDDING_DEFAULT_CONFIG = {
  /** Deadline for embedding a search query (ms). */
  timeoutMs: 10_000,
  /** Time without embedding requests after a failure (ms). */
  retryAfterMs: 30_000,
};
export const queryEmbeddingConfigSchema; // timeoutMs: positive int; retryAfterMs: int >= 0
```

Environment variables follow from the paths: `DOCS_MCP_QUERY_EMBEDDING_TIMEOUT_MS`, `DOCS_MCP_QUERY_EMBEDDING_RETRY_AFTER_MS`.

`src/queryEmbedding/QueryEmbedder.ts`

```ts
export interface QueryEmbeddingSettings { timeoutMs: number; retryAfterMs: number }

export type QueryEmbedding =
  | { ok: true; vector: number[] }
  | { ok: false; reason: string };

export type QueryEmbeddingOutcome = { ok: true } | { ok: false; reason: string };

/** Sets or clears the process's listener. A throwing listener is logged at debug and ignored. */
export function setQueryEmbeddingListener(
  listener: ((outcome: QueryEmbeddingOutcome) => void) | null,
): void;

export class QueryEmbedder {
  constructor(settings: QueryEmbeddingSettings);
  /**
   * Never rejects. On failure: starts the pause, logs one warning, tells the
   * listener, records the reason in the current retrieval scope. During a
   * pause: no request, no warning, no listener call; records the reason in the scope.
   */
  embed(embeddings: Embeddings, text: string): Promise<QueryEmbedding>;
}
```

`src/queryEmbedding/retrievalScope.ts`

```ts
/** Runs `fn` in a new scope and returns its value with the fallback reason recorded in it, if any. */
export function withRetrievalScope<T>(
  fn: () => Promise<T>,
): Promise<{ value: T; keywordFallback: string | null }>;

/** Records a fallback in the current scope; does nothing outside one. The first reason is kept. */
export function recordKeywordFallback(reason: string): void;

/** The note text for a reason (Decision 4), without the `NOTE: ` prefix. */
export function keywordFallbackNote(reason: string): string;
```

`withRetrievalScope` rethrows what `fn` throws.

Changed signatures

```ts
// src/decision/RankedSearchTool.ts
export interface RankedSearchResult extends SearchToolResult {
  report?: RankingReport;
  /** Set when the search fell back to keyword results: the note text. */
  retrievalNote?: string;
}

// src/decision/rankingHeader.ts
export interface AnswerHeaderState {
  answered?: boolean;
  note?: string;
  /** Printed before the decision and answer notes. */
  retrievalNote?: string;
}
```

Call tree

```
search_docs handler (mcpServer.ts)
├─ LibrarianSearchTool.execute                 # carries retrievalNote through unchanged
│  └─ RankedSearchTool.execute
│     ├─ withRetrievalScope(...)               # scope covers every path: no stage, paused, pool search
│     │  └─ SearchTool.execute → … → DocumentStore.findByContent
│     │     ├─ store has no embedding model → full-text branch, nothing recorded
│     │     └─ QueryEmbedder.embed(embeddings, templated query)
│     │        ├─ ok     → hybrid branch (unchanged)
│     │        └─ not ok → recordKeywordFallback(reason); full-text branch (unchanged)
│     └─ keywordFallback !== null → result.retrievalNote = keywordFallbackNote(reason)
└─ rankingHeader(report, { answered | note, retrievalNote })   # also before "No results found"
```

The edit in `findByContent` keeps both branches where they are: the query vector is obtained before the `if`, the condition becomes "a vector was obtained", and the hybrid branch uses that vector instead of calling `embedQuery`.

## Risks / Trade-offs

- **Keyword results are weaker than hybrid results** → the note says so in every response, and the decision stage still ranks them and gives its verdict.
- **A slow first request after a model server wakes takes the deadline, then falls back** → the request is not cancelled, so the model loads meanwhile, and the search after the pause succeeds. The deadline and pause are settings.
- **An abandoned request keeps a connection open until the client gives up** → bounded by the pause: at most one new request per pause.
- **The scope is an implicit channel** → it is set in one place and read in one place, both in fork-owned files, and is covered by a test that runs two concurrent searches.

## Open Questions

None.

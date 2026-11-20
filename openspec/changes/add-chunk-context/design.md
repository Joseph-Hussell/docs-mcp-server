## Context

`DocumentStore.addDocuments` embeds each chunk as `<title>T</title>\n<url>U</url>\n<path>A / B</path>\n` followed by the chunk text, with the configured document template applied in `embedDocumentsWithRetry`. The `documents` row keeps the text, the JSON metadata (`types`, `level`, `path`, and the fork's `agentText`) and the embedding; triggers keep `documents_vec` and `documents_fts` in step on insert, update and delete. A refresh replaces a changed page's chunks with new rows (new ids); since `refresh-cheaply-on-schedule`, an unchanged page keeps its rows.

The answer model is configured in the `librarian` section and can be changed on the Models page; the connection registry (`src/connections/`) holds the effective values. The design (`reference/pipeline-design.md`) puts the context line "in the background after the library is searchable" and asks to measure it on one library first.

Measured on 2026-11-19 with the tool `librarian/chunk_context.ts` (the prompt, windows and reply parser below are the ones it uses), on the Neon test index:

- `qwen3.5-4b` (fits the measuring machine's 12 GB graphics card): 8,336 of 8,361 lines in 46 minutes at 4 requests in flight, 3.9 M input and 0.18 M output tokens, 25 chunks without a line, no failed request. Lines are on topic, for example "Neon Postgres connection methods including drivers, pooling, and serverless environment integration."
- `Qwen3.6-35B-A3B` (about 22 GB, half of it in system memory on that machine): 1.1 lines per second at 4 and at 8 requests in flight; the server has 4 slots, so 8 in flight only queued.
- Re-embedding all 8,361 chunks with their lines took 73 s on the embedding server.
- Quality: see the proposal's table; the 35B results are added when measured.

## Goals / Non-Goals

**Goals:**

- Every chunk of a library gets a line without delaying when the library becomes searchable.
- The answer model keeps capacity for live answers while lines are written.
- A library indexed before this change gets its lines without being indexed again.
- No database migration; the stored text and every response unchanged.

**Non-Goals:**

- A separate model setting for the lines.
- Rewriting existing lines when the answer model changes (a new index run does it).
- The line in the keyword index: measured with the small model, it moved one question up and another down; it would also need a change to the trigger that rebuilds the keyword entry from the text on every update, which is upstream schema.

## Decisions

### 1. The answer model writes the lines

The pass uses the answer connection's effective settings (model, address, key, request options), with its own `maxOutputTokens` (4,000: one request carries up to 40 lines). A change on the Models page applies from the next request. The request options pass through unchanged, so a model's own thinking default applies; an explicit "thinking disabled" is rejected by several current Claude models. `librarian.requestOptions` is where an operator changes thinking or effort, for answers and context lines alike.

Alternative considered: a fourth connection kind for context. Joe configured his local model as the answer model for this purpose; one more connection is more to set up for every user and is not needed until someone wants different models for the two jobs.

### 2. A background pass per version, driven by job completion and server start

`ChunkContextWriter` runs in the process that runs indexing jobs (where the refresh scheduler runs: `AppServer` with no worker URL and not read-only). It keeps a queue of library versions:

- It subscribes to `JOB_STATUS_CHANGE` on the event bus and queues the job's version when a job completes.
- `startupDelayMinutes` after it starts, it queues every completed version that has chunks without a line.
- It works on one version at a time, in queue order; a version already queued is not queued twice.

For a version, the pass reads the chunks that have no `context` key, page by page, builds the windows, and sends them with at most `maxConcurrency` requests in flight. Each window's lines are written as soon as its reply arrives, so a stopped server loses at most the requests in flight.

Why not a step of the indexing job: the job would end hours later on a slow model, and the library is searchable as soon as its chunks are stored.

### 3. Windows and prompt

As measured (`librarian/chunk_context.ts`):

- A page's chunks in `sort_order`, cut into windows of consecutive chunks of at most 36,000 characters of text and 40 chunks.
- A page in more than one window that has section paths: each request also carries the page's section outline (the distinct section paths, at most 4,000 characters) and the start of its first chunk (1,500 characters).
- System prompt: the `SYSTEM` text of the tool, unchanged.
- User message: `Library:`, `Page title:`, `Page URL:`, the outline and start when present, `Chunks (n):`, then each chunk as `[i] (section: A / B)` and its text.
- Reply: lines matching `^\s*\[?(\d+)\]?\s*[:.)-]\s*(.+?)\s*$`, the first line per number from 1 to n, whitespace collapsed.
- A window whose reply misses lines is sent once more; the reply with more lines is used.
- A line longer than 60 words is cut to its first 60 words.

### 4. Where the line goes

- `DbChunkMetadata.context?: string`. An empty string marks a chunk the model left without a line after two requests ("tried"); the pass skips it. A new row (a changed page) has no key and is sent again.
- One function builds a chunk's embedding input for both writers in the store: `chunkEmbeddingText(title, url, path, content, context?)` returns the header, then `<context>${context}</context>\n` when the line is non-empty, then the text. `addDocuments` calls it without a line (a new chunk has none). The same function is used wherever the store embeds stored chunks again, so a re-embedding keeps the line.
- Writing a line: one transaction per window that runs `UPDATE documents SET embedding = ?, metadata = json_set(metadata, '$.context', ?) WHERE id = ? AND content = ?`. The `content` condition makes a write to a chunk that a refresh replaced or changed a no-op. The `documents_fts` row is rebuilt by the existing update trigger from the unchanged text, so the keyword index is unaffected.
- The embedding of a window's chunks is requested in one call through `embedDocumentsWithRetry` and padded with `padVector`, as `addDocuments` does. With vector search disabled the writer is not started (the line would have no effect).

### 5. Capacity for live answers

`maxConcurrency` defaults to 2. A llama.cpp server started with 4 slots keeps 2 for `search_docs` answers. A request has its own deadline (`timeoutMs`, 300,000: a 13,000-token prompt on a model partly in system memory takes minutes). After a failed or timed-out request the pass pauses `retryAfterMs` (60,000) and continues with the next window; the failed window's chunks keep no line and are retried in a later pass of the version (the next job completion or server start). After three failed windows in a row the pass stops: found on the running server, a model that is down otherwise fails every window of the version, one pause each (about 1,240 windows for Neon).

### 6. Report

`get_index_report` adds after the `Page check:` line: `Context lines: 8,336 of 8,361 chunks` when an answer model is configured or any chunk of the version has a line. Chunks marked as tried count as without a line. The numbers are read from the store when the report is requested (the pass runs after the run's report file is written).

### 7. Settings

Section `chunkContext` (`DOCS_MCP_CHUNK_CONTEXT_*`):

| Key | Default | Range | Meaning |
|---|---|---|---|
| `maxConcurrency` | 2 | 0 to 16 | Requests in flight; 0 turns the pass off |
| `timeoutMs` | 300000 | 5000 to 1800000 | Deadline of one request |
| `retryAfterMs` | 60000 | 0 to 3600000 | Pause after a failed request |
| `maxOutputTokens` | 4000 | 500 to 32000 | Most tokens in one reply |
| `startupDelayMinutes` | 5 | 0 to 1440, decimals allowed | Wait after the server starts before older versions are queued |

## Program Design

### Fork-owned: `src/chunkContext/`

`config.ts`: `CHUNK_CONTEXT_DEFAULT_CONFIG`, `chunkContextConfigSchema`, `type ChunkContextConfig`; listed in `src/fork/config.ts`.

`prompt.ts`

```ts
export const CONTEXT_SYSTEM_PROMPT: string
export interface ContextChunk { id: number; content: string; path: string[] }
export interface ContextWindow { library: string; title: string; url: string; outline: string; intro: string; chunks: ContextChunk[] }
export function windowsOfPage(library: string, page: { title: string; url: string; chunks: ContextChunk[] }): ContextWindow[]
export function contextPrompt(window: ContextWindow): string
export function parseContextLines(reply: string, count: number): Map<number, string>
```

`ChunkContextPass.ts`

```ts
export interface ContextStore {
  pagesWithoutContext(library: string, version: string): Promise<{ title: string; url: string; chunks: ContextChunk[] }[]>
  writeContexts(library: string, version: string, page: { title: string; url: string }, lines: { id: number; content: string; path: string[]; context: string }[]): Promise<number>   // rows written
}
export class ChunkContextPass {
  constructor(deps: { store: ContextStore; model: () => Promise<BaseChatModel | null>; settings: ChunkContextConfig; sleep?: (ms: number) => Promise<void> })
  run(library: string, version: string, signal: AbortSignal): Promise<{ windows: number; written: number; tried: number; failed: number }>
}
```

- `model()` gives the current answer model or `null` (no answer model): `null` ends the pass without a request.
- A reply's text is the message content as a string, or its text blocks joined.
- Logs `🧩 Context lines for <library>@<version or latest>: <written> written, <failed> windows failed` at info level when a pass with work ends; errors are logged with their kind and status only, never the model's address (`https?://…` replaced).

`ChunkContextWriter.ts`

```ts
export class ChunkContextWriter {
  constructor(deps: { pass: Pick<ChunkContextPass, "run">; docService: Pick<IDocumentManagement, "listLibraries">; eventBus: Pick<EventBusService, "on">; settings: ChunkContextConfig; hasModel: () => boolean })
  start(): void      // subscribes, arms the startup timer (unref'd)
  stop(): void       // unsubscribes, clears the timer, aborts the running pass
  enqueue(library: string, version: string): void
}
```

- `hasModel()` false: `enqueue` does nothing and the startup scan is skipped (checked again at each event).
- The startup scan queues completed versions from `listLibraries` that `countContexts` reports as having chunks without a key (one store call per version, see below).

`index.ts`: exports, and

```ts
export function startChunkContextWriter(config: AppConfig-like, deps: { docService: IDocumentManagement; eventBus: EventBusService; enabled: boolean }): ChunkContextWriter | null
```

It returns `null` when not `enabled`, when `maxConcurrency` is 0, or when vector search is off. The model is built with `createLibrarianModel` from the answer connection's effective settings, rebuilt when those settings change, and `null` when no answer model is configured.

### Fork-owned changes elsewhere

- `src/connections/ConnectionRegistry.ts`: a public read of the effective `librarian` section (the private `effectiveLibrarianSection` exists), if the registry offers none.
- `src/pageChecks/GetIndexReportTool.ts`, `formatIndexReport.ts`: the `Context lines:` line from `docService.countChunkContexts(library, version)`; `formatIndexReport` takes the counts as an optional argument.

### Hooks in upstream files

| File | Change |
|---|---|
| `src/store/types.ts` | `DbChunkMetadata.context?: string` |
| `src/store/DocumentStore.ts` | `chunkEmbeddingText` used by `addDocuments` (no change in its output for a chunk without a line); `findChunksWithoutContext(library, version)`; `writeChunkContexts(...)` (embeds and updates as in decision 4); `countChunkContexts(library, version)` returning `{ chunks, withContext }` |
| `src/store/DocumentManagementService.ts` | Passthroughs of the three methods |
| `src/app/AppServer.ts` | Starts the writer next to the refresh scheduler; stops it first in `stop` |
| `test/setup-env.ts` | `DOCS_MCP_CHUNK_CONTEXT_MAX_CONCURRENCY=0` |

Each hook is marked with a `// Fork:` comment.

## Risks / Trade-offs

- [Lines slow down live answers on a local model] → 2 requests in flight by default; `maxConcurrency: 0` turns the pass off. Measured in the check on a running server.
- [A wrong line makes a chunk easier to find for the wrong question] → The prompt asks for what the page says only; the line never reaches the caller. Measured by the questions, not by reading lines.
- [Cost with a cloud model] → About 4.4 M input tokens for a library the size of Neon, once per library and again only for changed pages.
- [Lines written by one model stay after the answer model changes] → Stated in the guide; a new index run writes new ones.
- [The pass and a refresh write the same rows] → The `content` condition; replaced rows have new ids.

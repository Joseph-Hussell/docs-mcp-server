## Why

A search embeds the query before it looks anything up. When the embedding model does not answer, the search fails: with nothing listening on the embedding address, a `search_docs` call waits more than 45 seconds while the request is retried and then returns an error. The index holds a full-text index of the same chunks, which needs no model, so the caller gets nothing although a usable answer is on disk.

The embedding model is the one model every search depends on, and in a self-hosted installation it runs on a machine that is sometimes off or restarting.

## What Changes

- A search whose query cannot be embedded returns full-text (keyword) results instead of failing. The query embedding has a deadline of its own, separate from the request timeout used while indexing.
- After a failed query embedding the server skips the embedding for a short time, so the searches that follow answer at once from the full-text index.
- A `search_docs` response built from keyword results says so in its header, with the reason. The decision and answer stages run on keyword results as on any others.
- The embedding connection on the Models page shows the failure and its reason, and shows working again after the next search that used the embedding model.
- Add a `queryEmbedding` configuration section with the deadline and the pause.

Out of scope: indexing while the embedding model is down still fails as before. An index without an embedding model is not a fallback: it searches full text as before and its responses carry no note.

## Capabilities

### New Capabilities

- `keyword-fallback`: full-text results when the query cannot be embedded, the deadline and pause, the note in `search_docs` responses, and the embedding connection's state.

### Modified Capabilities

_None._ Hybrid search and full-text search rank as before; this change chooses between them at search time.

## Impact

- New code: `src/queryEmbedding/` (deadline and pause around the query embedding, the per-search record of a fallback, the `queryEmbedding` section) with tests beside each file.
- Affected code: `src/store/DocumentStore.ts` (`findByContent` embeds through the new module and takes the full-text branch on failure), `src/decision/RankedSearchTool.ts` and `src/decision/rankingHeader.ts` (the note), `src/mcp/mcpServer.ts` (passes the note to the header), `src/connections/index.ts` (records outcomes), `src/fork/config.ts`.
- Affected docs: `docs/setup/configuration.md`, `docs/guides/model-connections.md`.
- No dependency changes, no database migration, no change to indexing.

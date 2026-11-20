## 1. Query embedding module

- [x] 1.1 Add `src/queryEmbedding/config.ts` (the `queryEmbedding` section with the defaults and ranges in design.md) and list it in `src/fork/config.ts`; verify the defaults and both environment variables in a config test
- [x] 1.2 Add `src/queryEmbedding/retrievalScope.ts`; verify in `retrievalScope.test.ts`: a reason recorded inside a scope is returned, nothing is returned when none was recorded, a record outside a scope does nothing, two concurrent scopes keep their own reasons, the first reason is kept, an error thrown by the function is rethrown
- [x] 1.3 Add `src/queryEmbedding/QueryEmbedder.ts` and `index.ts`; verify in `QueryEmbedder.test.ts` with fake embeddings and fake timers: a vector returned, a rejection and a missed deadline give `ok: false` with the reasons of design.md and never reject, an HTTP status is named, no request during the pause and a request after it, a new embeddings object has no pause, the listener is told once per real attempt and not during a pause, a throwing listener is ignored, a late rejection of an abandoned request causes no unhandled rejection

## 2. Store

- [x] 2.1 In `DocumentStore.findByContent` embed the query through `QueryEmbedder` and take the full-text branch when it fails; verify in `DocumentStore.test.ts`: with failing embeddings a search returns the full-text match and does not throw, a second search during the pause makes no embedding request, hybrid results are unchanged when the embedding works, a store without an embedding model records no fallback

## 3. Response and connection state

- [x] 3.1 Run `RankedSearchTool.execute` inside a retrieval scope and set `retrievalNote`; verify in `RankedSearchTool.test.ts` for the paths with no stage, a paused stage, a ranked result and a failed stage, and that the note is absent without a fallback
- [x] 3.2 Add the retrieval note to `rankingHeader.ts`; verify the line order with a ranked report, a search-order report, an answer, and with no report (mode line `search-order`)
- [x] 3.3 Verify in `LibrarianSearchTool.test.ts` that `retrievalNote` is present in the result on every path (pass-through, paused, answered, failed); change the code only where a path drops it
- [x] 3.4 In `src/mcp/mcpServer.ts` pass `retrievalNote` to the header for results, for a written answer and before the "No results found" line; verify in the MCP server tests, including that a response without a fallback and without stages is unchanged
- [x] 3.5 Set the query embedding listener in `getConnectionRegistry` so outcomes are reported as the embedding connection's state; verify that a failure shows failing with the reason and a later success shows working

## 4. Documentation

- [x] 4.1 Add the `queryEmbedding` rows to `docs/setup/configuration.md`
- [x] 4.2 In `docs/guides/model-connections.md` describe that the embedding state follows searches and what a `search_docs` response looks like after a fallback

## 5. Check on a running server

- [x] 5.1 Start the built server with an embedding address where nothing listens and an indexed library; record the time of the first search and of a search during the pause, and the response text (2026-11-19, Neon index, closed port: first search 10.06 s, the deadline; searches during the pause 0.02 s and under 0.01 s; header `MODE: search-order` and `NOTE: Keyword search only: the embedding model did not answer within 10000 ms. Results can miss pages that use other words than the query.`, also before "No results found"; the Models page showed the embedding connection as not working with that reason)
- [x] 5.2 With the embedding server running, confirm a search returns hybrid results with no note (2026-11-19: `MODE: ranked`, no keyword note, 1.1 s with the decision stage)

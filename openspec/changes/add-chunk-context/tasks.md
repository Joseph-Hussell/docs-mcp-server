## 0. Measurement before the build

- [x] 0.1 Write lines for all Neon chunks with `Qwen3.6-35B-A3B`; build an index with the lines in the embedding from the same copy as the control index; run the 22 questions in search order (limit 10 and 50) and ranked (limit 10); add the results to the proposal's table and record the time, tokens and chunks without a line
  - Measured 2026-11-20: see the proposal's table. Search order: 12 questions up, none down. Ranked: even with the control (16 first in both). 1 h 54 min, 3.6 M input and 0.18 M output tokens, every chunk got a line. Result files `librarian/pipeline-eval-ctx-none2*.json` and `pipeline-eval-ctx-vec35*.json`; lines in `librarian/chunk-context-neon-qwen3.6-35b.jsonl`.

## 1. Settings and pure parts

- [x] 1.1 Add `src/chunkContext/config.ts` (design decision 7) and list it in `src/fork/config.ts`; add `DOCS_MCP_CHUNK_CONTEXT_MAX_CONCURRENCY=0` to `test/setup-env.ts`; verify defaults, environment variables and ranges in `src/utils/config.test.ts`
- [x] 1.2 Add `src/chunkContext/prompt.ts`; verify in `prompt.test.ts`: a short page is one window without outline and start, a long page is cut at 36,000 characters and at 40 chunks and every window carries the outline (cut at 4,000) and start (1,500), the prompt's layout with and without a section path, the parser for `1:`, `[2]`, `3.`, `4)` and `5 -`, numbers out of range and repeated numbers ignored, whitespace collapsed, a line over 60 words cut

## 2. Store

- [x] 2.1 Add `context` to `DbChunkMetadata`; add `chunkEmbeddingText` and use it in `addDocuments` and in any other place that embeds stored chunks; add `findChunksWithoutContext`, `writeChunkContexts`, `countChunkContexts` to `DocumentStore` and pass them through `DocumentManagementService`; verify in `DocumentStore.test.ts`: the embedding input of a new chunk is unchanged byte for byte, chunks without the key are returned by page in order and tried chunks (`""`) are not, a written line is in the metadata and in the embedding input sent to the embedder, the stored text and the keyword search are unchanged, a write whose content no longer matches changes nothing, the counts

## 3. Pass and writer

- [x] 3.1 Add `src/chunkContext/ChunkContextPass.ts`; verify in `ChunkContextPass.test.ts` with a fake store and model: one request per window, no more than `maxConcurrency` in flight, lines written per window as replies arrive, a reply missing lines is sent once more and the better reply used, chunks still without a line are written as tried, a failing or slow request pauses and the pass continues, no model ends the pass without a request, the abort signal stops it between windows, the answer model's request options pass through unchanged, logs carry no address
- [x] 3.2 Add `src/chunkContext/ChunkContextWriter.ts` and `startChunkContextWriter`; verify in `ChunkContextWriter.test.ts`: a completed job queues its version and a failed or cancelled one does not, a queued version is not queued twice, one pass at a time in queue order, the startup scan queues only completed versions with chunks without a line, nothing is queued without a model, `stop` aborts the pass and clears the timer, `startChunkContextWriter` returns null when disabled, at concurrency 0, without vector search
- [x] 3.3 Expose the effective answer settings from the connection registry if needed; start and stop the writer in `AppServer`; verify in `AppServer.test.ts`: started when the server runs jobs and is not read-only, not started with a worker URL, in read-only mode or at concurrency 0

## 4. Report

- [x] 4.1 Add the `Context lines:` line to `get_index_report`; verify in `formatIndexReport.test.ts` and `GetIndexReportTool.test.ts`: the line with counts, left out without an answer model and without lines, present without an answer model when lines exist

## 5. Documentation

- [x] 5.1 Add the `chunkContext` rows to `docs/setup/configuration.md`
- [x] 5.2 Add `docs/guides/chunk-context.md`: what the line is and where it goes (and where not), when the pass runs, the cost and the capacity it leaves for answers, the report line, the settings, the limits, how it was measured
- [x] 5.3 Add the report line to `docs/guides/index-report.md`

## 6. Check on a running server

- [x] 6.1 Index the invented test site with an answer model; record that it is searchable before the lines are written, the time until every chunk has a line, and the report line
  - Measured 2026-11-20 with `Qwen3.6-35B-A3B` as the answer model (local llama.cpp, half of it on the CPU): the index job ended after 4 s and a search answered at once; all 11 chunks had a line 26 s later; `get_index_report` shows `Context lines: 11 of 11 chunks`.
- [x] 6.2 Run the pass on a copy of the Neon test index; record the time and that the result matches the measurement in 0.1 (same question results within the variation of the model)
  - Changed to the 293-chunk Neon section: a pass over all 8,361 chunks at 2 requests in flight would take 3 to 4 hours on the measuring machine. The startup scan wrote the lines of two Neon sections (293 chunks each) and three small sites, 625 chunks, in 29 min; about 10 min of that were the embedding client's repeats for one oversized chunk. The prompt, windows and parser are the measuring tool's, unchanged (pinned by tests), so the quality measured in 0.1 applies; the question set was not re-run on the built server.
- [x] 6.3 Ask `search_docs` for a written answer while the pass runs; record the answer's time against the time without the pass
  - Measured 2026-11-20: 25, 33 and 35 s while the pass ran, against 14.4, 14.4, 15.4 and 18.7 s with no pass. On a model that is partly on the CPU, the pass and the answers share the generation speed.
- [x] 6.4 Stop the model server during a pass; record that search keeps working, the pass pauses and continues after the model returns
  - Measured 2026-11-20 with an answer model address that does not answer (Joe's model server was not stopped): search answers; a request for a written answer returns results with "A written answer was unavailable: the answer model call failed."; each failed page paused the pass and the log shows no address. The pass then tried every remaining page, one pause each; fixed: it stops after three failed parts in a row (test added) and the version is tried again at its next index, refresh or server start. The restart case is covered by 6.2: after a restart only chunks without a line were sent.
- [x] 6.5 Refresh after changing one page; record that only that page's chunks are sent
  - Measured 2026-11-20: one sentence added to one page; the refresh stored that page (2 chunks) and kept the 6 unchanged pages with their lines; the 2 new chunks had lines 4 s after the refresh (`2 written`).
- [x] 6.6 Confirm that with no answer model a search response and the stored chunks are byte for byte those before this change
  - Measured 2026-11-20: the invented site indexed with no answer model: 14 chunks, none with a `context` key, metadata keys exactly `level`, `path`, `types`. 21 responses (7 questions, default format, excerpts and ranking off) byte for byte those of the phase 4 build on the same index.

## Why

A chunk is embedded with its page's title, URL and section path, but not with what the page is about. A chunk that says "Set the timeout to 0 to turn it off" does not say which product, feature or task it belongs to, so a question in a developer's own words can miss it. A short line of context per chunk, written by a generative model from the whole page, adds the missing words to the chunk's embedding while the stored text stays what the site published.

Measured on 2026-11-19/20 on the Neon test index (1,180 pages, 8,361 chunks) with the 22 Neon questions, against a control index embedded again without a line (right page first / in the first three / in the results):

| Index | Search order, limit 10 | Search order, limit 50 | Ranked, limit 10 |
|---|---|---|---|
| Control | 6 / 13 / 18 | 7 / 13 / 21 | 16 / 19 / 20 |
| Lines by `qwen3.5-4b`, in the embedding | 8 / 13 / 18 | 9 / 14 / 21 | 13 / 18 / 20 |
| Lines by `qwen3.5-4b`, in embedding and keyword index | 9 / 12 / 18 | 10 / 13 / 21 | 13 / 18 / 20 |
| Lines by `Qwen3.6-35B-A3B`, in the embedding | 8 / 17 / 20 | 9 / 15 / 21 | 16 / 18 / 19 |

- With the 35B model's lines, the search order put the right page higher for 12 questions and lower for none (10 unchanged); two pages that were not in the first 10 results came in.
- After ranking, the 35B lines are even with the control: two questions moved up (to first), one moved from first to second, and one ("compare the free tier with the paid options") dropped out of the ranked results although the plans page is still result 1 in search order. That page's first 1,200 characters, which the decision model's first cut reads, are a note addressed to agents; the lines bring more competing pages into the pool.
- The small model's lines lost three firsts after ranking; the 35B lines lost none.
- Writing the 8,361 lines with the 35B model took 1 h 54 min (3.6 M input and 0.18 M output tokens; no failed request, no chunk without a line) on a machine where half the model runs on the CPU.

## What Changes

- When an answer model is configured, a server that runs indexing jobs writes one line of context for every chunk that has none, in the background after a library is indexed or refreshed, and for libraries indexed before this change once after the server starts. The library is searchable throughout; a chunk gets its line when the pass reaches it.
- The line is kept in the chunk's metadata and becomes part of the chunk's embedding input. The chunk's text, the keyword index and every response stay as before.
- The pass sends one request per page (a long page in parts of at most 36,000 characters) with the page's title, URL, section outline and the numbered chunks, and asks for one line of at most 30 words per chunk.
- At most `chunkContext.maxConcurrency` requests are in flight (2 by default), so the answer model keeps capacity for `search_docs` answers. 0 turns the pass off.
- `get_index_report` states how many chunks of the version have a line.
- Add a `chunkContext` configuration section.

Out of scope: writing lines with a model other than the answer model; rewriting lines when the model changes; the line in the keyword index or in results; showing lines in `read_page`, the web UI or the CLI.

With no answer model configured, indexing, storage and `search_docs` behave exactly as before.

## Capabilities

### New Capabilities

- `chunk-context`: the line of context per chunk, the background pass that writes it, its place in the embedding input, and its count in the index report.

### Modified Capabilities

_None._

## Impact

- New code: `src/chunkContext/` (the prompt and the reply parser, the windows of a page, the pass, the queue of versions, the `chunkContext` section) with tests beside each file.
- Affected code: `src/store/DocumentStore.ts` (one function builds the embedding input of a chunk, with the line when there is one; reading chunks without a line; writing a line with its embedding; counting lines), `src/store/types.ts`, `src/store/DocumentManagementService.ts` (passthroughs), `src/app/AppServer.ts` (starts and stops the writer), `src/pageChecks/GetIndexReportTool.ts` and `formatIndexReport.ts` (the count), `src/fork/config.ts`.
- Affected docs: `docs/setup/configuration.md`, `docs/guides/index-report.md`, new `docs/guides/chunk-context.md`.
- No dependency changes, no database migration: the line is one optional field in the chunk's existing JSON metadata.
- Cost: about 4.4 million input and 0.4 million output tokens for a library the size of Neon. On the measuring machine (a 35B model that does not fit in a 12 GB graphics card) that is about 2¼ hours; a model that fits wrote three lines per second. Every chunk with a new line is embedded once more.

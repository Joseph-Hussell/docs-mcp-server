## Why

The index is used as a source of truth, and libraries will be added without a person looking at each crawl. Today nothing says what a crawl kept and what it lost. The test index shows why that matters: 6 of 693 Supabase pages hold only the text "Skip to content" (the page's content was never rendered), and nothing reports them. A site that answers a refresh with a browser check or an error page at HTTP 200 would replace good pages with that text.

Documentation also carries text addressed to AI agents. In the test index, 902 of 1,180 Neon pages and 683 of 693 Supabase pages contain such a note (for example a request to append a feedback report to the final reply). A caller that receives the text has no sign that it is not an instruction.

Measured on 2026-11-19 against the decision model (H2O-Lightning-4B on vLLM), over all 1,874 pages of the test index and 26 invented pages:

- Page kind: of 18 invented pages without content (error pages, sign-in walls, consent notices, browser checks), 16 were named as such with a "worth indexing" probability of 0.16 or less; the other two were not caught. The 5 invented documentation pages about errors, sign-in and cookies scored 0.85 or more. No real page with content met the skip rule; the 6 "Skip to content" pages did.
- Text addressed to AI agents, per chunk (2,237 chunks of 301 pages): 269 of 271 known notes found; of 147 further chunks flagged, 116 mention agents or language models (a second note that the test pattern did not know, and API descriptions written for agents); 19 of 24 planted instructions found.

## What Changes

- While a library is indexed and a decision model is configured, each fetched page is checked. A page without content (error page, sign-in wall, consent notice, browser check) is not stored and is listed in the report. On a refresh, the stored copy of such a page is kept.
- Each chunk of a kept page is checked for text addressed to AI agents. The chunk is stored unchanged and marked.
- A `search_docs` response that returns result text says which results contain marked text.
- Every index and refresh run writes a report for the version: pages by outcome, pages skipped by the check with the reason, failed and empty pages, kept pages of low value, pages with text addressed to AI agents, URLs left unfetched by the page limit, and how many of the sitemap's URLs were indexed. The report is written without a decision model too, without the parts that need one.
- Add a `get_index_report` tool that returns the report.
- Add a `pageChecks` configuration section.

Out of scope: rewriting or removing text inside a page; checks of pages that are already indexed (they are checked when next indexed or refreshed); marks in `read_page`, the web UI and the CLI; reports in a process that delegates indexing to a separate worker.

With no decision model configured, indexing stores the same pages and chunks as before and `search_docs` responds as before.

## Capabilities

### New Capabilities

- `ingestion-page-checks`: the page check and the agent-text check at indexing, the mark on `search_docs` results, the index report and the `get_index_report` tool.

### Modified Capabilities

_None._

## Impact

- New code: `src/pageChecks/` (checker, run and report, report files, the tool, the note, the `pageChecks` section) with tests beside each file.
- Affected code: `src/pipeline/PipelineManager.ts` and `src/pipeline/PipelineWorker.ts` (the run reviews each page event), `src/splitter/types.ts`, `src/store/types.ts`, `src/store/DocumentStore.ts` (the chunk mark is written), `src/store/DocumentRetrieverService.ts` (a result built from a marked chunk is marked), `src/scraper/strategies/WebScraperStrategy.ts` (the sitemap's URLs are noted for the report), `src/decision/rankingHeader.ts`, `src/mcp/mcpServer.ts`, `src/mcp/tools.ts`, `src/mcp/defaultInstructions.ts`, `src/libraries/LibraryDirectory.ts` (the root page's title when the root page was skipped), `src/fork/config.ts`.
- Affected docs: `docs/setup/configuration.md`, new `docs/guides/index-report.md`.
- No dependency changes, no database migration. The chunk mark is one optional field in the existing JSON metadata of a chunk.
- Indexing makes one request to the decision model per page and one per chunk. Measured with 16 requests in flight: 172 s for the page checks of 1,874 pages and 50 s per 2,237 chunks.

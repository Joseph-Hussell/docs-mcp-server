## Why

The decision stage ranks `search_docs` results in two steps: a first cut grades each result alone on its first 1,200 characters and keeps the best 8, and the pick reads those 8 together. On the 263-question set v1 (219 questions with a known right page, 44 the documentation cannot answer), with the server reading two-way, this put the right page first for 166 questions and in the top 3 for 186, in a median of 2.01 s.

The first cut was the weak stage. It dropped a right page that search had already found in 18 of 207 traced lookups, because the answer sat further down the page than the part it read. The pick read each kept result from its top, and the answer model read each source from its top too, so a long page's matching passage was often outside what either model saw.

Measured on 2026-11-21 (reports "Pipeline run 3" and "Pipeline run 4"), four changes to what the decision model reads put the right page first for 179 of 219 and in the top 3 for 212, in a median of 1.90 s. Against the setting in use that morning (157 first, 181 top 3) this wins 32 questions and loses 10 (sign test p = 0.0009). Starting the answer model's sources at the matching passage raised answers citing the right page from 34 to 37 of 42, at no cost in time.

The settings that make this possible exist in the worktree as experiments. This change keeps the ones that earned their place, removes the ones that did not, and records the values to deploy.

## What Changes

- The decision model can read each result from the passage that matched the query instead of from its top (`decision.excerptAnchor`).
- Each excerpt the decision model reads can carry its page title and heading path (`decision.includeHeadings`).
- A setting chooses which results the pick reads (`decision.keepRule`): the best graded (today), an order that fuses grading with search order, or search order with no grading at all. `decision.keep` (1 to 15) stays the number read.
- Each kind of request to the decision model can ask the server for a reading mode (`decision.firstCutAttention`, `decision.pickAttention`, `decision.verdictAttention`). Setting `verdictAttention` sends the pick's yes/no questions in their own request.
- The answer model can read a long source from the passage that matched the query (`librarian.sourceAnchor`).
- Each stage can append one JSON line per lookup to a trace file for evaluation (`decision.traceFile`, `librarian.traceFile`).
- Every new setting defaults to today's behaviour. The measured values are deployed through environment variables; the code defaults do not change in this change.
- Before merge, the experimental settings that showed no gain are removed: the second reading of close picks (`decision.pickReread`, `decision.pickRereadBelow`), the reranker as first cut (`decision.firstCutBackend`, `decision.rerankUrl`, `decision.rerankModel`, `decision.rerankApiKey`, `decision.rerankBatchSize`), one result per page in the pick (`decision.onePerPage`), and source pruning by pick probability (`librarian.sourceMinProbability`, `librarian.sourceMinCount`).

## Capabilities

### New Capabilities

_None._

### Modified Capabilities

- `decision-ranked-search` (added by `add-decision-ranked-search`): what the decision model reads of each result, which results the pick reads, the reading mode of each request, and the trace file.
- `librarian-answers` (added by `add-librarian-answers`): where a long source is cut for the answer model, and the trace file.

## Impact

- Affected code: `src/store/types.ts` and `src/store/DocumentRetrieverService.ts` (each result carries its best-matching passage, page title and heading path), `src/cli/commands/search.ts` (leaves those out of its output), `src/decision/` (`config.ts`, `types.ts`, `SystemOneClient.ts`, `DecisionRanker.ts`, `RankedSearchTool.ts`, `index.ts`, new `matchWindow.ts` and `trace.ts`), `src/librarian/` (`config.ts`, `types.ts`, `prompt.ts`, `LibrarianAnswerer.ts`, `LibrarianSearchTool.ts`, `index.ts`, new `trace.ts`), tests beside each.
- Affected docs: the `decision` and `librarian` rows of `docs/setup/configuration.md`.
- No dependency change, no database migration, no change to indexing.
- With every setting at its default, requests and responses are unchanged.
- The recommended `decision.verdictAttention=causal` assumes a decision model server that honours a per-request reading mode, as H2O's vLLM build does.
- A trace file holds queries, and the librarian's also documentation text and answers. Both are off by default and written only on the local disk.

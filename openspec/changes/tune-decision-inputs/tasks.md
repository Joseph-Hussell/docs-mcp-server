## 1. What matched, on each result

- [x] 1.1 Give `StoreSearchResult` the best-scoring chunk's text, the page title and the chunk's heading path in `DocumentRetrieverService`; verify in `DocumentRetrieverService.test.ts`: the best hit's text and heading path and the page title, the earliest hit in page order on a tie, title and heading path left out when the page has none
- [x] 1.2 Leave the three fields out of the CLI `search` output (`src/cli/commands/search.ts`)

## 2. Decision stage settings

- [x] 2.1 Cut excerpts at the matching passage and put the heading line in front with `excerptAnchor` and `includeHeadings` (Decisions 1 and 2), with `matchWindowStart` in `matchWindow.ts`; verify in `DecisionRanker.test.ts`: both excerpts cut at the match and kept full near the end, the whole content read when it fits, the title and heading path in front of both excerpts
- [x] 2.2 Add `keepRule` (Decision 3); verify in `DecisionRanker.test.ts`: the fused order with ties by search rank, no first-cut request and search order with `search`
- [x] 2.3 Add the three reading-mode settings and the split pick (Decision 4), and send `attention_mode` from `SystemOneClient`; verify in `DecisionRanker.test.ts`: one request by default, the split over the same state with each mode, both requests started before either answers, the same outcome as one request with the same answers, the pick failing when either request fails, a mode sent only for the step whose setting is set; and in `SystemOneClient.test.ts`: `attention_mode` sent only when asked for
- [x] 2.4 Verify that the defaults send byte-identical requests whatever the results carry (`DecisionRanker.test.ts`)
- [x] 2.5 Declare the settings in `src/decision/config.ts` and pass them in `createDecisionStage`; verify in `src/utils/config.test.ts`: the defaults, each environment variable, and rejected values

## 3. Decision trace file

- [x] 3.1 Report token counts, shortening, reading mode and latency through `onMeta` in `SystemOneClient`; verify in `SystemOneClient.test.ts`: reported once per successful request, a top-level `attention_mode` preferred, shortening from `state_selection` or fewer processed tokens, malformed extras ignored, no report for a failed request, answers returned when the listener throws
- [x] 3.2 Build `RankTrace` in `DecisionRanker`; verify in `DecisionRanker.test.ts`: the scripted answers of both steps, search order and no first-cut requests when the first cut is skipped, a client that reports no metadata
- [x] 3.3 Add `trace.ts` and write one line per lookup from `RankedSearchTool` (Decision 7); verify in `trace.test.ts`: one JSON line per record, the folder created, no rejection on a failed write; and in `RankedSearchTool.test.ts`: a record per lookup, a record with the error when the ranker fails, nothing with the setting empty, pick probabilities beside ranked results and none in search order

## 4. Answer stage settings

- [x] 4.1 Cut long sources at the matching passage with `sourceAnchor` (Decision 5), with `sourceWindowStart` in `prompt.ts` and `matchedText` on each source; verify in `prompt.test.ts`: start by default, the window at the match and moved back near the end, start when the passage is missing or not found, a short source whole, the total cap on the windowed texts; in `LibrarianAnswerer.test.ts`: the same requests without the setting as with `start`, the model and the statement check given the window; in `LibrarianSearchTool.test.ts`: each result's matched text passed on with its source
- [x] 4.2 Add the librarian trace file (Decision 7): `AnswerTrace` in `LibrarianAnswerer`, `trace.ts`, one line per lookup from `LibrarianSearchTool`; verify in `LibrarianAnswerer.test.ts`: kind, times, reply, statements and what the check read recorded, both calls after a malformed reply, the record kept when every statement is removed, the same requests and answer with and without a trace; in `LibrarianSearchTool.test.ts`: a line for an answered lookup, a failed lookup and a `no` verdict, nothing with the setting empty, the same requests and response with the setting on and off, the window and anchor recorded
- [x] 4.3 Declare `sourceAnchor` and `traceFile` in `src/librarian/config.ts` and pass them in `createAnswerStage`; verify in `src/utils/config.test.ts` and `src/librarian/index.test.ts`

## 5. Documentation

- [x] 5.1 Add the rows of the new settings to the `decision` and `librarian` tables of `docs/setup/configuration.md`

## 6. Remove the settings measured without gain (Decision 8)

- [x] 6.1 Remove `decision.pickReread` and `decision.pickRereadBelow`: config and schema, `RankerSettings`, the re-read in `DecisionRanker.pick`, `RankTraceSettings.pickReread`, `PickTrace.reread` and `.firstReadTop`, their tests and docs rows, and the mention in the `verdictAttention` and `traceFile` rows
- [x] 6.2 Remove `decision.firstCutBackend`, `rerankUrl`, `rerankModel`, `rerankApiKey` and `rerankBatchSize`: config, schema and its refinement, `RankerSettings`, the rerank path in `DecisionRanker`, the rerank client in `createDecisionStage` and the `index.ts` exports, `src/decision/RerankClient.ts` and `RerankClient.test.ts`, `RankTraceSettings.firstCutBackend`, their tests (the rerank suite in `DecisionRanker.test.ts`, the rerank cases in `config.test.ts`) and docs rows
- [x] 6.3 Remove `decision.onePerPage`: config and schema, `RankerSettings`, the per-page choice in `DecisionRanker`, `RankTraceSettings.onePerPage`, its test and docs row
- [x] 6.4 Remove `librarian.sourceMinProbability` and `librarian.sourceMinCount`: config and schema, `LibrarianSearchSettings`, the pruning in `chooseSources`, `LibrarianTraceSource.passed` and the two trace settings, their tests (the source-rule suite in `LibrarianSearchTool.test.ts`, the cases in `config.test.ts` and `index.test.ts`) and docs rows; keep `RankedSearchResult.pickProbabilities` for the librarian trace
- [x] 6.5 Run `npm run lint`, `npm run typecheck` (after deleting `.tsbuildinfo`) and `npm test`

## 7. Deployment

- [ ] 7.1 Set the recommended values in the deployment's environment (design.md, Program Design), with the fused fallback noted beside them
- [x] 7.2 Re-run the 263-question set v1 and the 60-question answer subset after the removal with the recommended values and both trace files on; compare with 179 first and 212 top 3, and with 36 to 37 answers citing the right page
  - Done 2026-11-21 on the build after the removal (`dist-final`): 179 first, 212 top 3, 213 top 10 at a median of 1.90 s, no question changing its first-place outcome against the earlier run; 41 of 42 answers written, 37 citing the right page, 16 of 18 unanswerable questions turned down (`decision-eval/results/z2-clean-build.*`, `z3-clean-answer.*`)
- [ ] 7.3 Decide whether the code defaults move to the measured values (Open Question 1)

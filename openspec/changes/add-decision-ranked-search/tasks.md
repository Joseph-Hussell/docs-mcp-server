## 1. Decision client

- [x] 1.1 Add `src/decision/types.ts` with `DecisionQuestion`, `DecisionAnswer`, `DecisionClient`, `DecisionUnavailableError` and `DecisionResponseError`
- [x] 1.2 Add `src/decision/SystemOneClient.ts`; verify in `SystemOneClient.test.ts` against a local HTTP stub: the request body for each question type, the bearer header, each answer type parsed, a non-2xx status and an aborted request raising `DecisionUnavailableError`, a missing or malformed answer raising `DecisionResponseError`

## 2. Ranker

- [x] 2.1 Add `src/decision/DecisionRanker.ts` with the first cut and the pick as written in design.md; verify in `DecisionRanker.test.ts` with a fake `DecisionClient`: a lower-ranked candidate moved first, ties keeping search order, the first cut skipped when candidates do not exceed `keep`, candidates outside the pick following in first-cut order, `firstCutChars` and `excerptChars` applied, no more than `maxConcurrency` requests in flight

## 3. Wrapper

- [x] 3.1 Add `src/decision/RankedSearchTool.ts` and `src/decision/index.ts`; verify in `RankedSearchTool.test.ts`: a `null` ranker and `ranking: "off"` pass through with the caller's limit and no report, the pool limit used when ranking, results sliced to `limit`, `SearchTool` errors rethrown with no model call, no results returning no report, each failure kind falling back to search order with a note, the pause after a failure and the retry after it, and a different stage returned by `getStage` used on the next call with its own settings and without a pause
- [x] 3.2 Add `src/decision/rankingHeader.ts`; verify in `rankingHeader.test.ts` the exact text for yes, no and search-order reports, and an empty string for no report

## 4. Configuration and wiring

- [x] 4.1 Add `src/decision/config.ts` (the `decision` section with the defaults and ranges in design.md), `src/fork/config.ts`, and the two spreads in `src/utils/config.ts`; verify in `src/utils/config.test.ts` the environment-variable cases, and that a config file generated before this change still loads and is rewritten with the new section
- [x] 4.2 Build `rankedSearch` in `src/mcp/tools.ts`; in `src/mcp/mcpServer.ts` add `ranking` to `schemas.searchDocs`, call `tools.rankedSearch.execute` and prepend the header; verify that with `decision.baseUrl` empty the `search_docs` response is identical to the one before this change

## 5. Documentation

- [x] 5.1 Add the `decision` rows to `docs/setup/configuration.md`
- [x] 5.2 Add `docs/guides/decision-model.md`: what the stage does, serving a model behind `/v1/systemone` with llama.cpp and with vLLM, the header lines, the context constraint on `keep`, sizing `poolSize` for a slower server

## 6. Measurement before deployment

- [ ] 6.1 Run the 22 Neon questions (`gd-questions-neon.json` in the fork's project test folder) through `search_docs` on a development server with `ranking` off and auto; record right-page-first, in-top-three and added time, and compare with the figures in design.md, which were measured outside the server on results de-duplicated by page
- [ ] 6.2 Run the eight unanswerable questions from the capability test and record the verdicts
- [ ] 6.3 Repeat 6.1 with the decision model served by llama.cpp (the vLLM server must be stopped first to free the card; ask Joe), at `poolSize` 50 and 20; record the same figures and whether any lookup exceeded the deadline

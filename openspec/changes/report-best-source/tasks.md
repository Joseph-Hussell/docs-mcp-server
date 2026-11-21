## 1. Ranker and report

- [x] 1.1 Return `bestProbability` from `DecisionRanker.rank` (Decision 1); verify in `DecisionRanker.test.ts`: it is the choice probability of the source placed first, with and without a first cut, and 0 with no candidates
- [x] 1.2 Set `bestSource` in the report of `RankedSearchTool` (Decision 2); verify in `RankedSearchTool.test.ts`: present with the first result's URL when ranked, absent in search order, after a fallback and with no results

## 2. Header and instructions

- [x] 2.1 Print the `BEST_SOURCE` line in `rankingHeader.ts` (Decision 3); verify in its test: the line and its place after a `yes`, for results and for an answer; no line after a `no`, without a report, and in search order; two decimals
- [x] 2.2 Add the sentence to the header-lines instruction (Decision 4); update `instructions.test.ts` and any test of the instructions the server sends
- [x] 2.3 Verify that nothing reads it (Decision 5) with the two tests named there, and that the MCP server tests' responses without a decision model are unchanged

## 3. Documentation

- [x] 3.1 Add the line to the guide that describes the `search_docs` response header

## 4. Check on a running server

- [x] 4.1 On the Neon test index with the decision model, record `BEST_SOURCE` for the 22 questions and the 8 the documentation does not answer, next to the rank of the expected page

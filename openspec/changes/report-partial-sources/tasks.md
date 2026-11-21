## 1. Ranker and report

- [x] 1.1 Add `COMPLETE_QUESTION` and send it as `complete` in the pick (Decision 1); return `completeProbability` (Decision 2); verify in `DecisionRanker.test.ts`: the pick is one request with the three questions, the probability is returned, it is undefined with no candidates, and a response without a usable `complete` answer still ranks
- [x] 1.2 Set `allParts` in the report of `RankedSearchTool` with `ALL_PARTS_THRESHOLD` (Decision 3); verify in `RankedSearchTool.test.ts`: `yes` at 0.5 and over, `no` under it, absent in search order, after a fallback and when the ranker returned no probability

## 2. Header and instructions

- [x] 2.1 Print the `ALL_PARTS_IN_SOURCES` line in `rankingHeader.ts` (Decision 4); verify in its test: the line and its place with and without a best source, for results and for an answer; no line after `ANSWER_IN_SOURCES: no`, without a report, and in search order; two decimals
- [x] 2.2 Add the sentence to the header-lines instruction (Decision 5); update `instructions.test.ts` and any test of the instructions the server sends
- [x] 2.3 Verify that nothing reads it (Decision 6) with the two tests named there, and that the MCP server tests' responses without a decision model are unchanged

## 3. Documentation

- [x] 3.1 Describe the line in the guide that describes the `search_docs` response header, and add it to the header examples in the other guides that show a `BEST_SOURCE` line

## 4. Check on a running server

- [x] 4.1 On the Neon test index with the decision model, record `ALL_PARTS_IN_SOURCES` for the 22 questions and the 8 the documentation does not answer, and confirm the ranking counts (right page first, in the top three, verdicts) are those measured before this change within the decision model's variation between runs
- [x] 4.2 With the answer model, confirm a written answer's header carries the line

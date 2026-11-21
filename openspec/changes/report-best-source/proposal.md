## Why

When the decision model ranks results, its second step answers two questions in one request: which source answers the question best, and whether the answer is in the sources at all. The response reports the second as `ANSWER_IN_SOURCES`. The first only shows as the order of the results: how sure the model is of its pick is thrown away.

Measured on 2026-11-21 over 88 ranked lookups: with `ANSWER_IN_SOURCES` at 0.9 or more the expected page was first in 79%, and at 0.8 to 0.9 in 81%. That number says the answer is somewhere in the sources read, not that the first result is it. The pick's own probability is the number that could say so, and it is not recorded anywhere, so it cannot be measured.

## What Changes

- The ranking report carries the source the decision model picked as best and the probability of that pick.
- A `search_docs` response whose verdict is `yes` prints it as a `BEST_SOURCE:` header line, for results and for written answers.
- The server's instructions explain the line.
- Nothing in the server acts on the probability: the order of results, the verdict and the answer stage are as before.

## Capabilities

### New Capabilities

- `best-source-report`: the picked source and its probability in the ranking report and in the response header.

### Modified Capabilities

_None._ Ranking and the verdict are unchanged.

## Impact

- Affected code: `src/decision/DecisionRanker.ts` (returns the probability of the pick), `src/decision/RankedSearchTool.ts` (report field), `src/decision/rankingHeader.ts` (header line), `src/fork/instructions.ts` (the header-lines sentence), tests beside each.
- Affected docs: the guide that describes the response header.
- With no decision model configured nothing changes. With one, a `yes` response has one more header line.

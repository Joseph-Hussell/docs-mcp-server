## Why

A question can ask for two things when the sources found cover only one. The verdict `ANSWER_IN_SOURCES: yes` is true for such a lookup, and the local answer models rarely say that their answer is partial (once in 22 questions, where a stronger model said so 6 times). The caller then has no sign that part of its question is unanswered.

Measured on 2026-11-21: one more yes/no question in the request the pick already makes ("The sources answer every part of the question.") caught 30 of 38 constructed partial cases and flagged 3 of 19 complete ones, with no measurable added time (median 0.415 s with it, 0.535 s without, on 12 fresh questions). On real questions it flagged three, all among the six a stronger answer model called partial, and none that model answered in full.

## What Changes

- The pick asks the decision model one more yes/no question: whether the sources answer every part of the question.
- The ranking report carries the answer and its probability.
- A `search_docs` response whose verdict is `yes` prints it as an `ALL_PARTS_IN_SOURCES:` header line, for results and for written answers.
- The server's instructions explain the line.
- Nothing in the server acts on it: the order of results, the verdict and the answer stage are as before.

## Capabilities

### New Capabilities

- `partial-sources-report`: whether the sources cover every part of the question, in the ranking report and in the response header.

### Modified Capabilities

_None._ Ranking and the verdict are unchanged.

## Impact

- Affected code: `src/decision/DecisionRanker.ts` (the third question and its probability), `src/connections/probes/decisionProbe.ts` (the connection test sends the same pick), `src/decision/RankedSearchTool.ts` (report field), `src/decision/rankingHeader.ts` (header line), `src/fork/instructions.ts` (the header-lines sentence), tests beside each.
- Affected docs: the guides that describe or show the response header.
- With no decision model configured nothing changes. With one, the pick request has one more question and a `yes` response has one more header line.

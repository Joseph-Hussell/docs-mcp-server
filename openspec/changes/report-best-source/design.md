## Context

`DecisionRanker.pick` sends the kept candidates with a choice question (`Which source best answers the question?`, one option per source and `none`) and a yes/no question. It orders the candidates by the choice probabilities and returns the order and the yes/no probability. `RankedSearchTool` puts the verdict and its probability into `RankingReport`, and `rankingHeader` prints `ANSWER_IN_SOURCES: yes (0.92)`.

## Goals / Non-Goals

**Goals**

- The probability of the pick reaches the report and the response, so it can be measured against known questions.

**Non-Goals**

- Any decision from it: no fast path, no change of order, no change to when an answer is written. That waits for a measurement.
- Probabilities of the other sources.

## Decisions

### Decision 1: The ranker returns the probability of its first source

`RankOutcome` gets `bestProbability`: the choice probability of the candidate `pick` places first, 0 when there are no candidates. The `none` option keeps its share, so the number is the probability that this source, of all read together, answers best.

### Decision 2: The report names the source by URL

`RankingReport` gets `bestSource?: { url: string; probability: number }`, set when the mode is `ranked` and there is at least one result: the URL of the first ranked result and `bestProbability`. A URL, not a result number, because a written answer renumbers the sources it cites.

### Decision 3: One header line, only after a `yes`

`rankingHeader` prints `BEST_SOURCE: <url> (<probability with two decimals>)` directly after the `ANSWER_IN_SOURCES` line when the verdict is `yes` and the report has a best source. After a `no` the line is left out: the closest-matches note already says the results probably do not answer the question.

### Decision 4: The instructions' header sentence names the line

The sentence in `src/fork/instructions.ts` that lists the header lines adds: "`BEST_SOURCE` is the page the ranking model judged to answer best, with its probability".

### Decision 5: Nothing reads it

No code path branches on `bestSource` or `bestProbability`. A test of `RankedSearchTool` and one of `LibrarianSearchTool` confirm that two rankings differing only in that probability give the same results, verdict and answer attempt.

## Risks / Trade-offs

- A caller that parses the header by line position sees a new line. The header is read by name, and the instructions say so.

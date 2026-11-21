## Context

`DecisionRanker.pick` sends the kept candidates with two questions in one request: a choice question (`best`) and a yes/no question (`enough`, `ENOUGH_QUESTION`). `RankedSearchTool` turns the yes/no probability into the verdict with `decision.answerThreshold` and puts both into `RankingReport`, with the best source. `rankingHeader` prints `ANSWER_IN_SOURCES: yes (0.92)` and, after a `yes`, `BEST_SOURCE: <url> (0.84)`.

The decision server answers every question of a request from one reading of the sources, so another question adds a few output positions, not another reading.

## Goals / Non-Goals

**Goals**

- The caller sees when the sources probably leave part of its question unanswered.
- The signal can be measured on real lookups before anything depends on it.

**Non-Goals**

- Any decision from it: no second search, no change of order, no change to when or how an answer is written, nothing added to the answer model's prompt. Those wait for a measurement.
- Naming which part is missing.
- A setting for the threshold.

## Decisions

### Decision 1: A third question in the pick request

`DecisionRanker.ts` exports `COMPLETE_QUESTION`, a yes/no question with exactly the wording that was measured:

- instructions: `The sources answer every part of the question.`
- yes: `Every part is answered`
- no: `Some part is not answered`

`pick` sends it under the key `complete`, after `best` and `enough`. The first cut is unchanged. The connection test's pick-sized request (`src/connections/probes/decisionProbe.ts`) sends the same three questions, so its time estimate is of the request the stage makes.

### Decision 2: The ranker returns the probability, and a missing answer is not an error

`RankOutcome` gets `completeProbability?: number`: the probability of `yes` when the `complete` answer is present and of type `yesno`, otherwise undefined. With no candidates it is undefined. The existing check of `best` and `enough` stays as it is; the ranker itself never fails over the `complete` answer. `SystemOneClient` is unchanged: it rejects a response that leaves out an asked question, so a decision server that answers `best` and `enough` and omits `complete` falls back to search order like any broken response. The decision API answers every question of a request, so this does not occur with a working server; loosening the client for one optional question is not worth a second contract.

### Decision 3: The report carries a verdict and the probability

`RankingReport` gets `allParts?: { verdict: "yes" | "no"; probability: number }`, set when the mode is `ranked` and the ranker returned a probability. The verdict is `yes` when the probability is at least `ALL_PARTS_THRESHOLD`, an exported constant of 0.5 in `RankedSearchTool.ts`. A constant, not a setting: the line is report-only, and the best threshold measured on 57 constructed cases (0.485) is too thin a basis for a tunable.

### Decision 4: One header line, only after a `yes` verdict

`rankingHeader` prints `ALL_PARTS_IN_SOURCES: <yes|no> (<probability of yes, two decimals>)` when the verdict of `ANSWER_IN_SOURCES` is `yes` and the report has `allParts`. It comes directly after the `BEST_SOURCE` line, or directly after the `ANSWER_IN_SOURCES` line when there is no best source. After `ANSWER_IN_SOURCES: no` it is left out: the closest-matches note already says the results probably do not answer the question. The number is the probability of `yes` in both cases, as in `ANSWER_IN_SOURCES`.

It is printed for ranked results and for a written answer. A written answer's own `STATUS` is not reconciled with it: both are shown.

### Decision 5: The instructions' header sentence names the line

The header-lines sentence in `src/fork/instructions.ts` adds, after the `BEST_SOURCE` sentence: "`ALL_PARTS_IN_SOURCES: no` means the sources probably leave part of the question unanswered."

### Decision 6: Nothing reads it

No code path branches on `allParts` or `completeProbability`, and the answer stage's prompt does not contain it. A test of `RankedSearchTool` and one of `LibrarianSearchTool` confirm that two rankings differing only in that probability give the same results, verdict and answer attempt.

## Risks / Trade-offs

- The flag does not see a question whose topic is covered while the one detail asked for is absent (measured: a CLI command missing from on-topic pages scored 0.67). The line says "probably", and the instructions do not tell callers to rely on a `yes`.
- About one complete case in six was flagged on the constructed set. A caller that acts on a wrong `no` makes one lookup it did not need.
- A caller that parses the header by line position sees a new line. The header is read by name, and the instructions say so.

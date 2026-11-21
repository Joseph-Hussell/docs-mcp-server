## ADDED Requirements

### Requirement: Where excerpts are cut
The decision stage SHALL accept `decision.excerptAnchor` with the values `start` (default) and `match`. With `start`, every excerpt the decision model reads of a result SHALL begin at the start of the result. With `match`, an excerpt of a result longer than the excerpt's character limit SHALL begin at the passage of that result that best matched the query, or earlier only as far as needed to keep the excerpt at its full length at the end of the result. When that passage cannot be located in the result, the grading of results one by one SHALL read the passage itself, and the pick SHALL read the result from its start.

#### Scenario: Answer deep in a long page
- **WHEN** `decision.excerptAnchor` is `match`
- **AND** a result is 30,000 characters long and its best-matching passage begins at character 20,000
- **THEN** the pick SHALL read that result from character 20,000

#### Scenario: Passage near the end
- **WHEN** `decision.excerptAnchor` is `match`, the pick reads 8,000 characters of each result
- **AND** a result is 10,000 characters long and its best-matching passage begins at character 9,000
- **THEN** the pick SHALL read that result from character 2,000 to its end

### Requirement: Heading path in front of each excerpt
The decision stage SHALL accept `decision.includeHeadings` (default `false`). When it is `true`, each excerpt the decision model reads SHALL be preceded by one line naming the result's page title and the heading path of its best-matching passage, as far as either exists. The line SHALL NOT count against the excerpt's character limit. A result with neither a title nor a heading path SHALL get no line.

#### Scenario: Result with a title and headings
- **WHEN** `decision.includeHeadings` is `true`
- **AND** a result's page is titled `Branching` and its best-matching passage sits under `Create a branch`
- **THEN** its excerpt SHALL begin with the line `[Branching > Create a branch]`

### Requirement: Which results the pick reads
The pick SHALL read together at most `decision.keep` results (default 8, accepted range 1 to 15). The decision stage SHALL accept `decision.keepRule` with these values:

- `first-cut` (default): every result is graded alone, and the pick reads the `keep` best graded.
- `fused`: every result is graded alone, and the pick reads the first `keep` of an order that combines the grading order with the search order, so that a result high in search order can be read despite a low grade.
- `search`: no result is graded, and the pick reads the first `keep` results in search order.

The results the pick does not read SHALL follow the results it read, in the order the rule produced. When there are no more results than `keep`, no result SHALL be graded under any rule.

#### Scenario: Search order without grading
- **WHEN** `decision.keepRule` is `search` and `decision.keep` is 12
- **AND** the search returns 50 results
- **THEN** no grading request SHALL be made to the decision model
- **AND** the pick SHALL read the first 12 results in search order
- **AND** results 13 to 50 SHALL follow in search order

#### Scenario: Fused order keeps a result search ranked first
- **WHEN** `decision.keepRule` is `fused` and `decision.keep` is 2
- **AND** the search returns four results, and the one first in search order is graded third of the four
- **THEN** that result SHALL be one of the two the pick reads, although `first-cut` would not read it

### Requirement: Reading mode per request
The decision stage SHALL accept `decision.firstCutAttention`, `decision.pickAttention` and `decision.verdictAttention`, each empty (default), `causal` or `bidirectional`. A non-empty value SHALL be sent to the decision model server as the reading mode of the requests it governs: `firstCutAttention` the requests that grade results one by one, `pickAttention` the requests that choose among the results read together. An empty value SHALL send no reading mode, and the server uses its own default.

While `decision.verdictAttention` is empty, the choice and the verdict questions SHALL be asked in one request. When it is set, the verdict questions SHALL be asked in a request of their own over the same results, with that reading mode, started together with the choice request. If either request fails, the stage SHALL fail as under "Fail open". The order and the verdict SHALL be the ones the two answers give, as they would be from one request with the same answers.

#### Scenario: Verdict in its own request
- **WHEN** `decision.verdictAttention` is `causal` and `decision.pickAttention` is empty
- **THEN** the pick SHALL send one request holding only the choice, with no reading mode
- **AND** one request holding only the verdict questions, with the reading mode `causal`

#### Scenario: One of the two requests fails
- **WHEN** `decision.verdictAttention` is set
- **AND** the verdict request fails while the choice request succeeds
- **THEN** the response SHALL begin with `MODE: search-order`

### Requirement: Decision trace file
The decision stage SHALL accept `decision.traceFile` (default empty). When it names a file, every lookup the decision stage ranks or tries to rank SHALL append to it one line holding one JSON object, including a lookup in which the stage failed. The line SHALL record the time, the query, the library and the requested version; the wall time of the search, of each step and of the whole lookup; the tuning settings applied; for each result given to the stage its URL, its position in search order, after grading and in the order the pick chose from, whether the pick read it, the pick's probability for it and its position in the response; the token counts the server reported and whether it shortened an input; the answer probability, the verdict and the mode; and the error when the stage failed. A missing folder SHALL be created. A failed write SHALL NOT fail or delay the lookup. While the setting is empty, no file SHALL be written.

#### Scenario: Traced lookup
- **WHEN** `decision.traceFile` is `traces/decision.jsonl`
- **AND** three ranked lookups run
- **THEN** the file SHALL hold three more lines, one JSON object each

#### Scenario: Trace file cannot be written
- **WHEN** `decision.traceFile` names a path that cannot be written
- **THEN** `search_docs` SHALL return the same response as with the setting empty

### Requirement: Tuning settings default to the earlier behaviour
With `decision.excerptAnchor`, `decision.includeHeadings`, `decision.keepRule`, the three reading-mode settings and `decision.traceFile` at their defaults, the requests sent to the decision model and the `search_docs` response SHALL be the same as without these settings.

#### Scenario: Defaults
- **WHEN** none of these settings is given
- **THEN** the decision model SHALL receive the same requests, byte for byte, as before this change

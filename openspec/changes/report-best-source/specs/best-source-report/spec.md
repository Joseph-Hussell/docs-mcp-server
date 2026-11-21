## ADDED Requirements

### Requirement: The ranking report names the best source
When the decision model ranks the results of a search, the ranking report SHALL carry the URL of the source the model picked as answering best and the probability of that pick. A search the decision model did not rank SHALL carry neither.

#### Scenario: Ranked results
- **WHEN** the decision model ranks the results and gives its first source a probability of 0.84
- **THEN** the report SHALL name that source's URL with probability 0.84

#### Scenario: Results in search order
- **WHEN** no decision model is configured or the decision stage fell back
- **THEN** the report SHALL name no best source

### Requirement: The response header prints the best source
A `search_docs` response whose verdict is `yes` SHALL print a `BEST_SOURCE:` line with the URL and the probability to two decimals, directly after the `ANSWER_IN_SOURCES` line, for results and for a written answer. A response whose verdict is `no`, and a response without a ranking, SHALL NOT print it.

#### Scenario: Verdict yes
- **WHEN** the verdict is `yes` and the best source is `https://example.com/docs/a` with probability 0.84
- **THEN** the header SHALL contain `BEST_SOURCE: https://example.com/docs/a (0.84)` after the `ANSWER_IN_SOURCES` line

#### Scenario: Verdict no
- **WHEN** the verdict is `no`
- **THEN** the header SHALL NOT contain a `BEST_SOURCE` line

#### Scenario: No decision model
- **WHEN** no decision model is configured
- **THEN** the response SHALL be byte for byte what it is without this capability

### Requirement: The probability decides nothing
The order of the results, the verdict, whether an answer is written and the answer itself SHALL NOT depend on the best source's probability.

#### Scenario: Two rankings that differ only in that probability
- **WHEN** two searches get the same order and the same verdict from the decision model but different probabilities for the first source
- **THEN** both SHALL return the same results and make the same answer attempt

### Requirement: Instructions explain the line
The server's built-in MCP instructions SHALL state that `BEST_SOURCE` is the page the ranking model judged to answer best, with its probability.

#### Scenario: Instructions of a connection
- **WHEN** a client connects
- **THEN** the instructions SHALL contain that statement

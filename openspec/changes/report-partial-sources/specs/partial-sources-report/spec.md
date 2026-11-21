## ADDED Requirements

### Requirement: The pick asks whether every part is answered
When the decision model ranks the results of a search, the request that picks the best source SHALL also ask one yes/no question: whether the sources answer every part of the question. No additional request SHALL be made for it.

#### Scenario: One request for the pick
- **WHEN** the decision model ranks the results of a search
- **THEN** the pick SHALL be one request that carries the best-source question, the answer-in-sources question and the every-part question

#### Scenario: The answer has the wrong type
- **WHEN** the decision server's response has the other two answers and an every-part answer that is not a yes/no answer
- **THEN** the results SHALL be ranked as before and the report SHALL carry no every-part result

### Requirement: The ranking report says whether every part is answered
The ranking report of a ranked search SHALL carry the probability that the sources answer every part of the question and a verdict that is `yes` when the probability is at least 0.5 and `no` otherwise. A search the decision model did not rank SHALL carry neither.

#### Scenario: Probability over the threshold
- **WHEN** the decision model gives the every-part question a probability of 0.61
- **THEN** the report SHALL carry verdict `yes` with probability 0.61

#### Scenario: Probability under the threshold
- **WHEN** the decision model gives the every-part question a probability of 0.23
- **THEN** the report SHALL carry verdict `no` with probability 0.23

#### Scenario: Results in search order
- **WHEN** no decision model is configured or the decision stage fell back
- **THEN** the report SHALL carry no every-part result

### Requirement: The response header prints the result
A `search_docs` response whose `ANSWER_IN_SOURCES` verdict is `yes` SHALL print an `ALL_PARTS_IN_SOURCES:` line with the verdict and the probability to two decimals, after the `BEST_SOURCE` line when there is one and otherwise after the `ANSWER_IN_SOURCES` line, for results and for a written answer. Other responses SHALL NOT print it.

#### Scenario: Part of the question is not covered
- **WHEN** the `ANSWER_IN_SOURCES` verdict is `yes` and the every-part result is `no` with probability 0.23
- **THEN** the header SHALL contain `ALL_PARTS_IN_SOURCES: no (0.23)` directly after the `BEST_SOURCE` line

#### Scenario: Answer not in the sources
- **WHEN** the `ANSWER_IN_SOURCES` verdict is `no`
- **THEN** the header SHALL NOT contain an `ALL_PARTS_IN_SOURCES` line

#### Scenario: No decision model
- **WHEN** no decision model is configured
- **THEN** the response SHALL be byte for byte what it is without this capability

### Requirement: The result decides nothing
The order of the results, the `ANSWER_IN_SOURCES` verdict, whether an answer is written, the answer model's prompt and the answer itself SHALL NOT depend on the every-part result.

#### Scenario: Two rankings that differ only in that probability
- **WHEN** two searches get the same order and the same verdict from the decision model but different every-part probabilities
- **THEN** both SHALL return the same results and make the same answer attempt

### Requirement: Instructions explain the line
The server's built-in MCP instructions SHALL state that `ALL_PARTS_IN_SOURCES: no` means the sources probably leave part of the question unanswered.

#### Scenario: Instructions of a connection
- **WHEN** a client connects
- **THEN** the instructions SHALL contain that statement

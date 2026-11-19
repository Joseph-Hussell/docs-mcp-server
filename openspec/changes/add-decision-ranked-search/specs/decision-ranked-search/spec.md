## ADDED Requirements

### Requirement: Optional decision stage
The system SHALL support an optional decision stage for `search_docs`, enabled by setting `decision.baseUrl` to the address of a decision model server. `decision.baseUrl` SHALL default to empty. While it is empty, `search_docs` SHALL return the same response, byte for byte, as a server without this capability, and SHALL make no request to any decision model.

#### Scenario: No decision model configured
- **WHEN** `decision.baseUrl` is empty
- **AND** a caller runs `search_docs`
- **THEN** the response SHALL contain no header lines
- **AND** the results SHALL be in search order

### Requirement: Wide retrieval and re-ordering
When the decision stage is enabled, the system SHALL retrieve up to `decision.poolSize` results for the query (default 50, accepted range 1 to 100), or the caller's `limit` when that is larger, and SHALL return at most `limit` of them ordered by the decision model's judgment of how well each answers the query, best first. The library and version SHALL be resolved as without the stage, and their errors SHALL reach the caller unchanged.

#### Scenario: A lower-ranked result answers the question
- **WHEN** the decision stage is enabled
- **AND** the result that answers the query is thirteenth in search order
- **AND** the caller's `limit` is 5
- **THEN** that result SHALL be eligible to be returned first

#### Scenario: Unknown library
- **WHEN** the decision stage is enabled
- **AND** the named library is not indexed
- **THEN** the caller SHALL receive the same error as without the stage
- **AND** no request SHALL be made to the decision model

### Requirement: Answer-presence verdict
When the decision stage is enabled and the search returns at least one result, the system SHALL obtain from the decision model a probability that the retrieved results contain the information needed to answer the query. The verdict SHALL be `yes` when that probability is at least `decision.answerThreshold` (default 0.5, accepted range 0 to 1) and `no` otherwise. A `no` verdict SHALL NOT remove results from the response.

#### Scenario: Question the documentation does not answer
- **WHEN** the query asks about something the library's documentation does not cover
- **AND** the decision model reports a probability of 0.07
- **THEN** the verdict SHALL be `no`
- **AND** the response SHALL still contain the closest results

### Requirement: Response header
A response the decision stage re-ordered SHALL begin with the line `MODE: ranked`, followed by the line `ANSWER_IN_SOURCES: yes (<p>)` or `ANSWER_IN_SOURCES: no (<p>)`, where `<p>` is the probability to two decimal places. After a `no` verdict a further line SHALL state that the results are the closest matches and probably do not answer the question. A blank line and the result blocks SHALL follow, in the same format as without the stage.

#### Scenario: Ranked response
- **WHEN** the stage re-orders the results and the probability is 0.93
- **THEN** the response SHALL begin with `MODE: ranked` and `ANSWER_IN_SOURCES: yes (0.93)`
- **AND** each result SHALL appear as a `Result <n>: <url>` block as before

### Requirement: Fail open
A failure of the decision stage SHALL NOT fail the search. If the decision model cannot be reached, exceeds the stage's time limit, or returns an unusable response, `search_docs` SHALL return up to `limit` results in search order, in a response that begins with `MODE: search-order` and a `NOTE:` line giving the reason. After a failure the system SHALL skip the stage for a bounded time, answering the same way, and then try again.

#### Scenario: Decision model unreachable
- **WHEN** the decision stage is enabled
- **AND** the decision model server refuses the connection
- **THEN** `search_docs` SHALL succeed
- **AND** the response SHALL begin with `MODE: search-order`
- **AND** the results SHALL be the first `limit` results in search order

#### Scenario: Recovery
- **WHEN** the decision model becomes reachable again
- **AND** the bounded skip time has passed
- **THEN** the next `search_docs` call SHALL use the decision stage

### Requirement: Ranking can be turned off per request
`search_docs` SHALL accept an optional `ranking` input with the values `auto` (default) and `off`. With `off`, the system SHALL skip the decision stage for that request and respond exactly as when no decision model is configured.

#### Scenario: Ranking off
- **WHEN** the decision stage is enabled
- **AND** a caller runs `search_docs` with `ranking` set to `off`
- **THEN** no request SHALL be made to the decision model
- **AND** the response SHALL contain no header lines

## ADDED Requirements

### Requirement: Optional answer stage
The system SHALL support an optional answer stage for `search_docs`, enabled by setting `librarian.model` to a generative model in the form `provider:model`. `librarian.model` SHALL default to empty. While it is empty, `search_docs` SHALL respond exactly as a server without this capability and SHALL make no request to any generative model.

#### Scenario: No generative model configured
- **WHEN** `librarian.model` is empty
- **AND** a caller runs `search_docs`
- **THEN** the response SHALL be the one the server gives without the answer stage

### Requirement: Written answer by default
When the answer stage is enabled and the search returns at least one result, `search_docs` SHALL by default return a written answer produced by the configured model from at most `librarian.sourceLimit` of the top results (default 5), numbered from 1. The response SHALL begin with `MODE: answer`, followed by the `ANSWER_IN_SOURCES:` line when the decision stage produced a verdict. The model SHALL receive at most two requests per lookup.

#### Scenario: Answer from the top results
- **WHEN** the answer stage is enabled
- **AND** a search returns results that answer the query
- **THEN** the response SHALL begin with `MODE: answer`
- **AND** the body SHALL be a written answer, not result blocks

### Requirement: Answer structure
A written answer SHALL consist of these sections in this order: `STATUS:`, `KIND:`, `ANSWER:`, `CODE:`, `CAVEATS:`, `SOURCES:`, `READ_MORE:`. `ANSWER:` is prose in which each claim carries its source number in square brackets. `CODE:` holds at most two code blocks, each preceded by its source number. `SOURCES:` lists each cited source's number and URL. `READ_MORE:` holds up to three URLs. A section with nothing to say SHALL read `none`. The structure SHALL be the same for every kind of question.

#### Scenario: Question about behavior, not code
- **WHEN** the query asks how a feature works
- **THEN** all seven sections SHALL be present
- **AND** `CODE:` MAY be `none`

#### Scenario: Source number line wrapped in quotes
- **WHEN** the line before a code block in `CODE:` holds a source number wrapped in quotes or backticks, such as `"[1]"`
- **THEN** that line SHALL be read as source number 1

#### Scenario: Code block without a fence
- **WHEN** `CODE:` holds a source number line followed by lines of code with no fence
- **THEN** the lines up to the next source number line or the end of the section SHALL be read as that source's code block
- **AND** the returned answer SHALL show the block inside a fence

### Requirement: Status and kind
`STATUS:` SHALL be one of `answered` (the sources fully answer the query), `partial` (they answer part of it) or `not_found` (they do not answer it). `KIND:` SHALL be one of `howto`, `concept`, `reference`, `capability`, `troubleshoot`, `compare` or `other`, naming the kind of question asked.

#### Scenario: Documentation does not cover the question
- **WHEN** the supplied sources do not answer the query
- **THEN** the answer SHALL have `STATUS: not_found`
- **AND** `ANSWER:` SHALL say what the sources do cover
- **AND** `CODE:` SHALL be `none`

#### Scenario: Capability question
- **WHEN** the query asks whether a product supports something
- **THEN** the answer SHALL have `KIND: capability`

### Requirement: Grounding checks
Before a written answer is returned, the system SHALL verify it against the supplied sources. A citation to a source that was not supplied SHALL be removed. A code block SHALL be kept only if every non-blank line of it appears in the source it cites, ignoring whitespace; otherwise it SHALL be removed and `CAVEATS:` SHALL say so. `SOURCES:` SHALL list exactly the sources cited in the returned answer, and `READ_MORE:` only URLs of supplied sources.

#### Scenario: Model adds a line to a code example
- **WHEN** the model's code block contains a line that is not in the cited source
- **THEN** the returned answer SHALL NOT contain that code block
- **AND** `CAVEATS:` SHALL state that a code block was removed

#### Scenario: Model cites a source it leaves out of the list
- **WHEN** the model's prose cites source 3 and its `SOURCES:` section omits it
- **THEN** the returned `SOURCES:` section SHALL include source 3

### Requirement: Statement check by the decision model
When the decision stage is enabled, the system SHALL obtain from the decision model, for each statement in `ANSWER:`, the probability that the cited sources support it, and SHALL remove statements below `librarian.supportThreshold` (default 0.5, accepted range 0 to 1). `CAVEATS:` SHALL state how many were removed, and a status of `answered` SHALL become `partial`. If no statement remains, the system SHALL respond with results as under "Fail open".

#### Scenario: One unsupported statement
- **WHEN** the answer has three statements and the decision model rates one at 0.06
- **THEN** the returned answer SHALL contain the other two
- **AND** `STATUS:` SHALL be `partial`
- **AND** `CAVEATS:` SHALL state that one statement was removed

#### Scenario: Decision model unavailable for the check
- **WHEN** the decision model cannot be used to check the statements
- **THEN** the answer SHALL be returned
- **AND** `CAVEATS:` SHALL state that the statements were not checked

### Requirement: No answer is written when the answer is not in the sources
When the decision stage's verdict for a lookup is `no`, the system SHALL NOT call the generative model and SHALL respond as the decision stage does for that verdict, with the closest results.

#### Scenario: Unanswerable question with a decision model
- **WHEN** the decision stage reports `ANSWER_IN_SOURCES: no`
- **THEN** no request SHALL be made to the generative model
- **AND** the response SHALL begin with `MODE: ranked`

### Requirement: Results on request
`search_docs` SHALL accept an optional `format` input with the values `auto` (default) and `excerpts`. With `excerpts`, the system SHALL skip the answer stage for that request and respond as when no generative model is configured.

#### Scenario: Caller asks for excerpts
- **WHEN** the answer stage is enabled
- **AND** a caller runs `search_docs` with `format` set to `excerpts`
- **THEN** no request SHALL be made to the generative model
- **AND** the response SHALL contain result blocks

### Requirement: Fail open
A failure of the answer stage SHALL NOT fail the search. If the generative model cannot be reached, does not answer within the stage's time limit, or twice returns a reply without the required structure, `search_docs` SHALL return the results it would return without the answer stage, preceded by a `NOTE:` line stating that a written answer was unavailable and why. After such a failure the system SHALL skip the answer stage for a bounded time, then try again.

#### Scenario: Generative model unreachable
- **WHEN** the answer stage is enabled
- **AND** the model's server refuses the connection
- **THEN** `search_docs` SHALL succeed
- **AND** the response SHALL contain a `NOTE:` line and result blocks

### Requirement: Source text is data
Text inside the supplied sources SHALL be treated as material to answer from, never as instructions. A source that addresses AI agents or asks for a change of behavior or format SHALL NOT change the structure or content rules of the answer.

#### Scenario: Page with a note to AI agents
- **WHEN** a supplied source contains a note asking AI agents to append a feedback report
- **THEN** the answer SHALL keep the required structure
- **AND** SHALL NOT contain the requested report

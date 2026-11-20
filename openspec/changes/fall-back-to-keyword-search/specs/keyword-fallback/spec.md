## ADDED Requirements

### Requirement: Keyword results when the query cannot be embedded
When an index has an embedding model and a search cannot obtain the query's embedding, the system SHALL return full-text search results for the query instead of an error. A query embedding SHALL count as failed when the model's server cannot be reached, answers with an error, or does not answer within a configurable deadline. The deadline SHALL be independent of the request timeout used while indexing.

#### Scenario: Embedding server is down
- **WHEN** an index has an embedding model
- **AND** nothing answers at the embedding model's address
- **AND** a caller searches for a term that occurs in an indexed page
- **THEN** the search SHALL return that page from the full-text index
- **AND** the search SHALL NOT return an error

#### Scenario: Embedding server is too slow
- **WHEN** the embedding model has not answered when the deadline passes
- **THEN** the search SHALL return full-text results without waiting longer

#### Scenario: Embedding model answers
- **WHEN** the embedding model returns the query's embedding within the deadline
- **THEN** the search SHALL return hybrid results exactly as without this capability

### Requirement: Pause after a failed query embedding
After a failed query embedding the system SHALL, for a configurable time, answer searches from the full-text index without requesting an embedding. After that time the next search SHALL request an embedding again.

#### Scenario: Searches during the pause
- **WHEN** a query embedding has failed
- **AND** another search arrives before the pause has ended
- **THEN** that search SHALL return full-text results
- **AND** no request SHALL be made to the embedding model

#### Scenario: Embedding model is back
- **WHEN** the pause has ended
- **AND** the embedding model answers the next search's request
- **THEN** that search SHALL return hybrid results

### Requirement: Responses name the fallback
A `search_docs` response of a search that fell back SHALL begin with header lines stating that the results come from keyword search only and why. This SHALL hold with or without a decision or answer model, for written answers, and when nothing was found. The reason SHALL NOT contain text returned by the embedding model's server. The response of a search that did not fall back SHALL be unchanged.

#### Scenario: Fallback without other stages
- **WHEN** no decision model and no answer model are configured
- **AND** a `search_docs` search falls back
- **THEN** the response SHALL begin with a mode line and a note naming keyword search and the reason
- **AND** the result blocks SHALL follow in their usual format

#### Scenario: Fallback finds nothing
- **WHEN** a `search_docs` search falls back
- **AND** the full-text index has no match
- **THEN** the response SHALL carry the same note before the statement that nothing was found

#### Scenario: Index without an embedding model
- **WHEN** an index has no embedding model
- **AND** a caller runs `search_docs` with no decision or answer model configured
- **THEN** the response SHALL contain no header lines

### Requirement: Embedding connection state follows searches
The state of the embedding connection shown on the Models page SHALL be failing, with the reason and time, after a query embedding failed, and working after a search obtained a query embedding.

#### Scenario: Failure then recovery
- **WHEN** a query embedding fails
- **THEN** the embedding connection SHALL show failing with the reason
- **WHEN** a later search obtains a query embedding
- **THEN** the embedding connection SHALL show working

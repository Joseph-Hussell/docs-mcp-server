## ADDED Requirements

### Requirement: Chunks get a line of context in the background
When an answer model is configured and `chunkContext.maxConcurrency` is above 0, a server that runs indexing jobs and is not read-only SHALL write one line of context for each chunk of a completed library version that has none: after each index or refresh job of the version completes, and once for every completed version after the server starts. The pass SHALL run while the version stays searchable and SHALL handle one version at a time.

#### Scenario: Library indexed
- **WHEN** an index job of a library completes and an answer model is configured
- **THEN** the server SHALL start writing lines for the library's chunks
- **AND** searches of the library SHALL be answered while the lines are written

#### Scenario: Library indexed before this capability
- **WHEN** the server starts with a completed library whose chunks have no lines
- **THEN** the server SHALL write lines for those chunks

#### Scenario: Refresh changed some pages
- **WHEN** a refresh stores new chunks for two changed pages and leaves the other pages unchanged
- **THEN** only the new chunks SHALL be sent to the model

#### Scenario: No answer model
- **WHEN** no answer model is configured
- **THEN** no line SHALL be written and indexing, storage and search SHALL behave as without this capability

#### Scenario: Turned off
- **WHEN** `chunkContext.maxConcurrency` is 0
- **THEN** no line SHALL be written

### Requirement: Lines are written from the whole page
The system SHALL send one request per page, or per part of a page of at most 36,000 characters and 40 chunks, with the page's title, URL and numbered chunks, and with the page's outline and start when it is sent in parts and has section paths. It SHALL ask for one line of at most 30 words per chunk, stating only what the page says, and SHALL match reply lines to chunks by number.

#### Scenario: Long page
- **WHEN** a page with section headings has chunks of 90,000 characters
- **THEN** the page SHALL be sent in three or more requests
- **AND** each request SHALL carry the page's section outline and start

#### Scenario: Reply misses a chunk
- **WHEN** the reply has lines for chunks 1, 2 and 4 of four chunks
- **THEN** chunks 1, 2 and 4 SHALL get their lines
- **AND** the request SHALL be sent once more for chunk 3's line

### Requirement: The line is part of the embedding input only
A chunk's line SHALL be kept in the chunk's metadata and SHALL be placed between the metadata header and the chunk text in the chunk's embedding input; the chunk SHALL be embedded again when its line is written. The chunk's stored text, its keyword-index entry and the text of every search result SHALL stay unchanged. Every embedding of the chunk, including one made by a later change of the embedding model, SHALL include its line.

#### Scenario: Line written
- **WHEN** the line "Neon Postgres connection pooling with PgBouncer for serverless functions." is written for a chunk
- **THEN** the chunk's embedding input SHALL be its header, then `<context>` with the line `</context>`, then its text
- **AND** a search result built from the chunk SHALL show the chunk text without the line

#### Scenario: Chunk replaced while its line is written
- **WHEN** a refresh replaces a page's chunks while their lines are being written
- **THEN** no line SHALL be written to a chunk whose text is no longer the text the line was written for

### Requirement: The pass never harms search or indexing
A request that fails or misses its deadline SHALL leave its chunks without a line; after a failure the pass SHALL pause for a configurable time and then continue, and after three failed parts in a row it SHALL stop until the version's next pass. No failure of the pass SHALL fail a job, stop the server or change a search response. A chunk the model leaves without a line after two requests SHALL be marked as tried and SHALL NOT be sent again until its page is stored anew.

#### Scenario: Model unreachable
- **WHEN** the answer model does not answer
- **THEN** the chunks SHALL keep their current embeddings
- **AND** the pass SHALL pause `chunkContext.retryAfterMs` after each failed part and stop after three in a row
- **AND** the chunks SHALL be sent again after the version's next index or refresh run, or the next server start

#### Scenario: Server stops during a pass
- **WHEN** the server stops while lines are written
- **THEN** the lines written so far SHALL stay, and after a restart only chunks without a line SHALL be sent

### Requirement: The report counts the lines
`get_index_report` SHALL state how many chunks of the version have a line of context, out of all its chunks, when an answer model is configured or any chunk has a line.

#### Scenario: Pass half done
- **WHEN** 4,000 of 8,361 chunks have a line
- **THEN** the report SHALL contain `Context lines: 4,000 of 8,361 chunks`

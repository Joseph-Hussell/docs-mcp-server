## ADDED Requirements

### Requirement: Written answers wait in a line
The system SHALL write at most `librarian.maxConcurrency` answers at the same time. A lookup that needs a written answer while that many are being written SHALL wait until one finishes, and waiting lookups SHALL be served in the order they arrived. The limit SHALL default to 2.

#### Scenario: More lookups than the limit
- **WHEN** `librarian.maxConcurrency` is 1
- **AND** three lookups that need a written answer arrive together
- **THEN** the answer model SHALL receive one answer request at a time
- **AND** all three lookups SHALL return a written answer, in the order they arrived

#### Scenario: A free place
- **WHEN** fewer answers are being written than the limit
- **THEN** a lookup SHALL start writing without waiting

### Requirement: The deadline runs while writing
The answer stage's deadline (`librarian.timeoutMs`) SHALL start when a lookup starts writing its answer. Time spent waiting in the line SHALL NOT count toward it.

#### Scenario: A lookup that waited
- **WHEN** a lookup waits 20 seconds in the line and its answer is then written in 50 seconds
- **AND** the deadline is 60 seconds
- **THEN** the lookup SHALL return the written answer

### Requirement: Busy response instead of a long wait
A lookup SHALL wait in the line for at most `librarian.maxWaitMs` (default 30,000). When that time passes, or when the system estimates at arrival that the wait would be longer, the lookup SHALL return its ranked results with a note that the answer model is busy and how many lookups are ahead. With `maxWaitMs` 0 a lookup SHALL never wait.

#### Scenario: The wait limit passes
- **WHEN** a lookup has waited `librarian.maxWaitMs` without starting to write
- **THEN** it SHALL return its ranked results and a note that the answer model is busy
- **AND** it SHALL leave the line

#### Scenario: The line is too long at arrival
- **WHEN** recent answers took 13 seconds each, the limit is 1, one answer is being written and two lookups wait
- **AND** `librarian.maxWaitMs` is 30,000
- **THEN** a fourth lookup SHALL return its ranked results with the busy note without waiting

#### Scenario: No estimate yet
- **WHEN** no answer has been written since the server started
- **THEN** a lookup SHALL wait in the line up to `librarian.maxWaitMs`

### Requirement: Busy is not a failure
A busy response SHALL NOT pause the answer stage, SHALL NOT be reported as a failure of the answer connection, and SHALL NOT send a request to the answer model. Lookups that arrive after it SHALL be treated as if it had not happened.

#### Scenario: Lookup after a busy response
- **WHEN** a lookup returned the busy note
- **AND** a later lookup arrives when a place is free
- **THEN** the later lookup SHALL return a written answer

### Requirement: Identical lookups share one response
A lookup whose library, version, question and search options equal those of a lookup still in progress on the same answer connection SHALL return that lookup's response and SHALL NOT start a search or an answer of its own. Once the first lookup has returned, an equal lookup SHALL run on its own.

#### Scenario: The same question twice at once
- **WHEN** two equal lookups arrive while neither has returned
- **THEN** the answer model SHALL receive the requests of one answer
- **AND** both lookups SHALL return the same response

#### Scenario: A different limit
- **WHEN** two lookups differ only in `limit`
- **THEN** each SHALL run on its own

### Requirement: Context lines go behind answers
On a server that writes context lines itself, each request of the context-line pass SHALL take a place in the same line and count toward `librarian.maxConcurrency`. A waiting lookup SHALL get a free place before a waiting context-line request. A context-line request SHALL wait as long as it takes, and its own deadline SHALL start when it gets its place.

#### Scenario: A lookup arrives during a pass
- **WHEN** the limit is 1 and the pass has one request in flight and more waiting
- **AND** a lookup that needs a written answer arrives
- **THEN** the lookup SHALL start writing when the request in flight finishes
- **AND** the pass SHALL continue after the answer is written

#### Scenario: Limit below the pass's own
- **WHEN** `librarian.maxConcurrency` is 1 and `chunkContext.maxConcurrency` is 2
- **THEN** the pass SHALL have one request to the answer model in flight at a time

### Requirement: Progress messages for a waiting call
While a `search_docs` call runs, the system SHALL send MCP progress notifications to a client whose request carries a progress token: when the call starts waiting in the line (with the number of lookups ahead), when writing starts, and at least every 10 seconds until the call returns. A request without a progress token SHALL get none. A failure to send one SHALL NOT affect the call.

#### Scenario: Client asked for progress
- **WHEN** a `search_docs` request carries a progress token and waits in the line
- **THEN** the client SHALL receive a progress notification naming the wait

#### Scenario: Client did not ask
- **WHEN** a `search_docs` request carries no progress token
- **THEN** no progress notification SHALL be sent

### Requirement: Instructions tell agents to wait
The server's built-in MCP instructions SHALL state that a written answer takes longer than a search, that the agent waits for the response instead of sending the call again, and that a busy answer model gives results with a `NOTE`.

#### Scenario: Instructions of a connection
- **WHEN** a client connects
- **THEN** the instructions SHALL contain that statement, in read-only mode too

### Requirement: Instructions say when to skip the written answer
The server's built-in MCP instructions SHALL state that a call with `format` set to `excerpts` skips the written answer, that this fits a lookup for a page or an exact code sample, and that the default fits a question needing an explanation or facts from several pages.

#### Scenario: Instructions of a connection
- **WHEN** a client connects
- **THEN** the instructions SHALL contain that statement, in read-only mode too

### Requirement: Nothing changes without an answer model
With no answer model configured, or with `format: "excerpts"`, a lookup SHALL NOT enter the line and its `search_docs` response SHALL be byte for byte what it is without this capability.

#### Scenario: No answer model
- **WHEN** no answer model is configured
- **AND** many lookups arrive together
- **THEN** each SHALL run at once, as before

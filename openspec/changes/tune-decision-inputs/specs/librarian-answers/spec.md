## ADDED Requirements

### Requirement: Where a long source is cut
The answer stage SHALL accept `librarian.sourceAnchor` with the values `start` (default) and `match`. With `start`, the answer model SHALL read the first `librarian.sourceChars` characters of a source. With `match`, it SHALL read the `librarian.sourceChars` characters of a longer source that begin at the passage of that source that best matched the query, or earlier only as far as needed to keep the text at its full length at the end of the source. A source whose matching passage is unknown or cannot be located in it SHALL be read from its start. The grounding checks and the statement check SHALL use the same text the answer model read, and `librarian.totalChars` SHALL apply to that text.

#### Scenario: Matching passage beyond the first characters
- **WHEN** `librarian.sourceAnchor` is `match` and `librarian.sourceChars` is 8,000
- **AND** a source is 20,000 characters long and its best-matching passage begins at character 15,000
- **THEN** the answer model SHALL read characters 12,000 to 20,000 of that source
- **AND** a code block citing that source SHALL be checked against those characters

#### Scenario: Short source
- **WHEN** `librarian.sourceAnchor` is `match`
- **AND** a source is shorter than `librarian.sourceChars`
- **THEN** the answer model SHALL read the whole source

#### Scenario: Default
- **WHEN** `librarian.sourceAnchor` is not given
- **THEN** the answer model SHALL receive the same request, byte for byte, as before this change

### Requirement: Librarian trace file
The answer stage SHALL accept `librarian.traceFile` (default empty). When it names a file, every lookup that asks for a written answer while the answer stage is enabled and not paused after a failure SHALL append to it one line holding one JSON object, whether or not an answer was written. The line SHALL record the time, the query, the library and the requested version; how the lookup ended (the answer's status, a failure with its reason, or why no answer was attempted); the verdict and answer probability when there is one; the wall time of the search, the kind question, each answer model call, the checks and the whole lookup; for each result considered as a source its URL, its length, the pick's probability for it, the text the answer model read of it and whether that text was cut away from the start; the answer model's reply; each statement put to the statement check with its probability and whether it was removed; the answer returned; and the settings applied. A missing folder SHALL be created. A failed write SHALL NOT fail or delay the lookup. Writing the trace SHALL NOT change any request or response. While the setting is empty, no file SHALL be written.

#### Scenario: Unanswerable question
- **WHEN** `librarian.traceFile` is set
- **AND** the decision stage's verdict is `no`
- **THEN** the file SHALL gain one line stating that no answer was attempted because of the verdict
- **AND** no request SHALL be made to the generative model

#### Scenario: Same response with and without the trace
- **WHEN** the same lookup runs once with `librarian.traceFile` set and once with it empty
- **THEN** both SHALL make the same requests and return the same response

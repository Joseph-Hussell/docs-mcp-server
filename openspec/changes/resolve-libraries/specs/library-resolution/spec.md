## ADDED Requirements

### Requirement: Library is optional in search_docs
`search_docs` SHALL accept a query without `library`. A query with `library` and no decision model configured SHALL return the same response, byte for byte, as before this capability. A `version` without `library` SHALL be rejected with an error that says `version` needs `library`.

#### Scenario: Named library, no decision model
- **WHEN** no decision model is configured
- **AND** a caller runs `search_docs` with `library`
- **THEN** the response SHALL be the same as before this capability

#### Scenario: Version without library
- **WHEN** a caller runs `search_docs` with `version` and without `library`
- **THEN** the response SHALL be an error naming both inputs

### Requirement: The server picks the library from the question
When `library` is omitted and a decision model is configured, the system SHALL ask the decision model which indexed library the question is about, offering each library by name and description, together with names of well-known libraries that are not indexed and the option that none fits. When the model picks a library with a probability at or above a configurable threshold, the system SHALL search that library and SHALL state in the response header the library and the probability.

#### Scenario: The question names a product
- **WHEN** `neon` and `supabase` are indexed
- **AND** a caller asks "create a branch with the Neon CLI" without `library`
- **AND** the decision model picks `neon` with probability 0.97
- **THEN** the results SHALL come from `neon`
- **AND** the header SHALL name `neon` and 0.97

#### Scenario: More libraries than fit one question
- **WHEN** more libraries are indexed than the configured number of options per question
- **THEN** every library SHALL be offered to the decision model in some question
- **AND** the stated probability SHALL be the one of the final question

#### Scenario: The question is about a library that is not indexed
- **WHEN** a caller asks "useEffect cleanup function in React" without `library`
- **AND** `react` is not indexed
- **AND** the decision model picks the well-known name `react`
- **THEN** the system SHALL NOT search
- **AND** the response SHALL say that the question appears to be about `react`, which is not indexed

### Requirement: No guess when the library is unclear
When `library` is omitted and no library is picked, the system SHALL NOT search. The response SHALL state that no library was chosen and why, and SHALL list indexed libraries that may fit with their descriptions, so the caller can repeat the call with `library`. This applies when no decision model is configured, when the model picks none, when its probability is below the threshold, when the model fails or misses its deadline, and when no library is indexed.

#### Scenario: Question names no product
- **WHEN** a caller asks "how do I configure a custom domain" without `library`
- **AND** the decision model's best pick has probability 0.47
- **THEN** the response SHALL say that no library was chosen
- **AND** SHALL list candidate libraries, the model's most probable first

#### Scenario: No decision model
- **WHEN** no decision model is configured
- **AND** a caller runs `search_docs` without `library`
- **THEN** the response SHALL say that no library was chosen and list indexed libraries

#### Scenario: Decision model down
- **WHEN** the decision model does not answer
- **THEN** the response SHALL say so and list indexed libraries
- **AND** the caller SHALL NOT receive an error

### Requirement: Library descriptions and families
Each indexed library SHALL have a description and a family. The description SHALL be the one set for the library, otherwise the title of the library's root page, otherwise empty. The family SHALL be the one set for the library; otherwise two libraries SHALL belong to one family when they were indexed from the same site and their names begin with the same word. Set values SHALL persist across restarts and SHALL survive re-indexing the library.

#### Scenario: Family by rule
- **WHEN** `supabase` was indexed from `https://supabase.com/docs/guides/` and `supabase-js` from `https://supabase.com/llms/js.txt`
- **AND** neither has a family set
- **THEN** they SHALL be one family

#### Scenario: Same first word, different sites
- **WHEN** `react` was indexed from `react.dev` and `react-native` from `reactnative.dev`
- **THEN** they SHALL NOT be one family

#### Scenario: Family set by hand
- **WHEN** a family is set for a library
- **THEN** the library's family SHALL be exactly the libraries with that family set, whatever the rule says

### Requirement: A family is searched together
When a decision model ranks the results of a search, the system SHALL also search the other libraries of the searched library's family, up to a configurable number of libraries, at their newest versions, and SHALL rank the results of all of them together. The response header SHALL name the other libraries searched. Without ranking, only the named library SHALL be searched. A failure to search another family member SHALL NOT fail the search.

#### Scenario: Sibling holds the answer
- **WHEN** a decision model is configured
- **AND** a caller searches `supabase` for a question answered in `supabase-js`
- **THEN** results from `supabase-js` SHALL be eligible to be returned first
- **AND** the header SHALL name `supabase-js` as also searched

#### Scenario: Ranking off
- **WHEN** a caller searches with `ranking` set to `off`
- **THEN** only the named library SHALL be searched

### Requirement: describe_library tool
The system SHALL provide a `describe_library` tool that returns a library's description and family and where each comes from, and sets either when given. An empty value SHALL remove what was set. The tool SHALL reject an unknown library and SHALL NOT be available in read-only mode.

#### Scenario: Set a description
- **WHEN** a caller sets a description for an indexed library
- **THEN** later library picks SHALL offer the library with that description
- **AND** the description SHALL still be set after a restart

#### Scenario: Unknown library
- **WHEN** a caller describes a library that is not indexed
- **THEN** the tool SHALL return the same error as a search of that library

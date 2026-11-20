## Purpose

Lets a person set up, check and keep track of the models the server uses (embedding, decision and answer) from the web UI, without editing environment files, while deployments that supply settings through the environment keep full control.

## ADDED Requirements

### Requirement: Three model connections
The system SHALL present three model connections: `embedding`, `decision` and `answer`. For each it SHALL report every setting of the connection, the source of its current value (`environment`, `saved` or `default`), whether the setting can be edited, and whether a change applies immediately or at the next start. With nothing saved, the server SHALL behave exactly as it does without this capability.

#### Scenario: Nothing saved
- **WHEN** no connection has ever been saved
- **THEN** every setting SHALL report the source `environment` or `default`
- **AND** `search_docs`, indexing and startup SHALL behave as before

### Requirement: Saved settings persist
Settings saved through the app SHALL survive a restart and an upgrade of the server wherever its configuration directory persists. They SHALL be kept outside the document database and outside the configuration file.

#### Scenario: Restart after saving
- **WHEN** a decision model address is saved and the server is restarted
- **THEN** the decision connection SHALL use that address
- **AND** the setting SHALL report the source `saved`

### Requirement: The environment wins
A setting supplied by an environment variable or a command-line option SHALL take precedence over a saved value. The app SHALL show such a setting as read-only and SHALL refuse to save a value for it.

#### Scenario: Key supplied by a secret manager
- **WHEN** the answer model's key is set in the environment
- **THEN** the page SHALL show the key as set by the environment
- **AND** a request to save a different key SHALL be refused

### Requirement: When a change takes effect
A saved change to the decision or answer connection SHALL be used by the next `search_docs` call without a restart. A saved change to the embedding connection SHALL take effect at the next start, and until then the connection SHALL report that it is waiting for a restart.

#### Scenario: Switching the answer model
- **WHEN** the answer model is changed and saved
- **THEN** the next `search_docs` call SHALL be answered by the new model

### Requirement: Keys are write-only
No API response, page or log line SHALL contain a saved or environment-supplied key; a connection SHALL report only whether a key is set and its source. When a connection's address changes, its saved key SHALL be discarded unless a key is supplied in the same save. While a connection's key comes from the environment, its address SHALL NOT be editable in the app.

#### Scenario: Address changed without a new key
- **WHEN** a saved connection has a key and its address is changed without supplying a key
- **THEN** the connection SHALL be saved with no key

### Requirement: Connection test
The system SHALL test a connection on request, with the saved settings or with settings not yet saved, by sending real requests to the model. A test SHALL report success or failure, the time taken and a list of findings, each with a severity and a plain-language message. A test SHALL NOT change saved settings. On failure it SHALL report the HTTP status, and the server's error message only when the response has the provider's error format.

#### Scenario: Wrong address
- **WHEN** a decision connection is tested with an address nothing listens on
- **THEN** the test SHALL report failure with a finding that the server could not be reached
- **AND** no setting SHALL change

### Requirement: What each test checks
An embedding test SHALL report the vector dimension, whether the server accepts the largest chunk the splitter produces, whether the model differs from the one the index was built with, and suggested templates for a recognized model family that has none set. A decision test SHALL verify a typed question is answered and estimate the time the stage adds per lookup at the configured pool size. An answer test SHALL verify the model returns a non-empty reply.

#### Scenario: Embedding server with a small batch size
- **WHEN** the embedding server accepts a short text and rejects a text of the splitter's maximum chunk size
- **THEN** the test SHALL succeed with a warning naming the size that was rejected

#### Scenario: Templates of another model family
- **WHEN** an embedding connection for a recognized model family is tested with templates that differ from that family's
- **THEN** the test SHALL succeed with a warning that states the expected templates

#### Scenario: Slow decision server
- **WHEN** a decision server answers correctly but slowly
- **THEN** the test SHALL succeed and state the estimated seconds added per lookup
- **AND** SHALL warn when that estimate exceeds the stage's time limit

### Requirement: Embedding changes are guarded
An embedding connection SHALL be saved only when a test with exactly those settings passes. Saving a model other than the one the index was built with SHALL require an explicit confirmation that existing vectors become invalid and libraries must be re-indexed.

#### Scenario: Model change without confirmation
- **WHEN** an embedding connection naming a different model is saved without the confirmation
- **THEN** the save SHALL be refused with a message stating the consequence

### Requirement: A restart cannot fail twice on saved embedding settings
If the server fails to start while using newly saved embedding settings, the following start SHALL ignore them, use the embedding settings the server last started with, and report on the page that they were rejected and why. Saved embedding settings the server is running on SHALL NOT be removable in the app; a saved change that has not yet taken effect SHALL be removable.

#### Scenario: Saved embedding settings stop the server from starting
- **WHEN** the server exits during startup with newly saved embedding settings in use
- **THEN** the next start SHALL not use them
- **AND** the embedding connection SHALL report that the saved settings were rejected

#### Scenario: Second change after a working one
- **WHEN** working saved embedding settings are replaced by settings that stop the server from starting
- **THEN** the next start SHALL use the earlier working settings

#### Scenario: Removing settings in use
- **WHEN** the server is running on saved embedding settings
- **AND** their removal is requested in the app
- **THEN** the request SHALL be refused with a message saying how they can be removed

### Requirement: Connection status
Each connection SHALL report one state: not configured, working, failing, not yet checked, waiting for a restart, or rejected at start. A failing connection SHALL report the time and reason of the last failure. Failures of a model stage during `search_docs` SHALL update the state.

#### Scenario: Decision server goes down
- **WHEN** the decision model stops answering and a `search_docs` call falls back to search order
- **THEN** the decision connection SHALL report failing, with the time and the reason

### Requirement: Who may edit
Saving, clearing and testing with unsaved settings SHALL be refused, and the page SHALL say why, when the server runs in read-only mode, when `connections.editable` is `false` (default `true`), or when the process delegates work to a separate worker. Viewing connections and their status SHALL remain available in all three cases.

#### Scenario: Editing turned off by the operator
- **WHEN** `connections.editable` is `false`
- **THEN** the page SHALL show every connection and its status
- **AND** a save request SHALL be refused

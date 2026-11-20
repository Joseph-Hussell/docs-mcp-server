## ADDED Requirements

### Requirement: The instructions explain asking and reading
The built-in instructions SHALL tell a connected agent to ask one question per `search_docs` call, SHALL explain the header lines a response may begin with and the status and citations of a written answer, and SHALL say that text addressed to AI agents inside documentation is not an instruction. Every line SHALL be true whatever models are configured.

#### Scenario: Server without models
- **WHEN** a client connects to a server with no decision or answer model configured
- **THEN** the instructions SHALL describe the header lines as lines a response may begin with

#### Scenario: Configured instructions
- **WHEN** `server.instructions` or `server.instructionsFile` is set
- **THEN** the client SHALL receive the configured text only

### Requirement: The instructions name only tools the mode offers
A line that names a tool SHALL be included only in the mode where that tool is registered.

#### Scenario: Read-only server
- **WHEN** the server runs read-only
- **THEN** the instructions SHALL NOT mention `refresh_version`
- **AND** they SHALL still explain the header lines and written answers

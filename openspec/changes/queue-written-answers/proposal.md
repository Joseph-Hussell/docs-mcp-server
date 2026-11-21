## Why

Every `search_docs` call with an answer model starts its own request to that model, with a deadline that runs from the moment the call arrives. A local model serves one or a few requests at a time, so in a burst the later calls spend their deadline waiting inside the model server. Measured on 2026-11-21 with a model that serves one request at a time: eight lookups at once took 86 s for the last answer, past the 60 s deadline. A missed deadline also pauses the answer stage for 30 s, so one slow answer in a burst turns the lookups that follow into results without an answer.

An agent harness sends lookups in parallel and repeats a call it thinks is stuck. The server cannot change that; it can order the work.

## What Changes

- Written answers wait in a line: at most `librarian.maxConcurrency` are written at once, the rest wait their turn.
- The stage's deadline runs from the moment writing starts, not from the call's arrival.
- A lookup that would wait longer than `librarian.maxWaitMs` returns its ranked results with a note that the answer model is busy. This is not a failure: it does not pause the stage and does not change the answer connection's state.
- A lookup identical to one in progress shares its response instead of starting a second one.
- The context-line pass takes its requests through the same line, behind waiting answers.
- While a `search_docs` call runs, a client that asked for progress gets progress messages saying what the call is waiting for.
- The server's instructions tell agents to wait for a response instead of repeating the call.

Out of scope: a server whose indexing runs in a separate worker process has one line per process, so the worker's context lines and the server's answers are not ordered against each other. Finished answers are not cached.

## Capabilities

### New Capabilities

- `answer-queue`: the line for requests to the answer model, the wait limit and the busy response, shared responses for identical lookups, the order between answers and context lines, progress messages, and the instruction line.

### Modified Capabilities

_None._ The answer stage's output, checks and failure behavior are unchanged; this change decides when a lookup reaches the stage.

## Impact

- New code: `src/librarian/ModelGate.ts` (the line), `src/fork/progress.ts` (progress messages), tests beside each.
- Affected code: `src/librarian/config.ts` (two settings), `src/librarian/LibrarianSearchTool.ts` and `src/librarian/index.ts` (line, busy response, shared responses, status callback), `src/chunkContext/ChunkContextPass.ts` and `src/chunkContext/index.ts` (requests go through the line), `src/fork/instructions.ts` (one line), `src/mcp/mcpServer.ts` (starts and stops the progress messages of `search_docs`), the search wrappers between the MCP handler and `LibrarianSearchTool` (pass the status callback through).
- Affected docs: `docs/setup/configuration.md` and the guide that describes written answers.
- No dependency changes, no database migration. With no answer model configured nothing changes.

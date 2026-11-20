## Why

The fork's `search_docs` responses can begin with header lines (`MODE`, `LIBRARY`, `ALSO_SEARCHED`, `CHECKED`, `ANSWER_IN_SOURCES`, `NOTE`) and can be a written answer with a fixed layout (`STATUS`, citations `[n]`, `SOURCES`). Routing and ranking work per question. Nothing tells a connected agent any of this: the built-in instructions describe the tools, not how to ask or how to read what comes back. Joe decided on 2026-11-20 that part of the usage guidance comes from the instructions every connected client receives, so an agent gets it without installing a skill (`reference/12-skills-plan.md`).

## What Changes

- The built-in instructions gain short lines on asking one question per call and on reading a response: the header lines, a written answer's status and citations, text addressed to AI agents, and (when the server can index) refreshing a library whose `CHECKED` date is old.
- The lines are phrased so they are true in every mode: with no model configured a response has no header, and the lines say "may begin with".
- Configured instructions (`server.instructions`, `server.instructionsFile`) still replace the built-in ones entirely.

Out of scope: tool descriptions; instructions that change with the configured models (instructions are sent once when a client connects, and models can change on the Models page); `search_docs` output, which stays as it is.

## Capabilities

### New Capabilities

- `agent-instructions`: the built-in instructions' guidance on asking and on reading `search_docs` responses.

### Modified Capabilities

_None._

## Impact

- New code: `src/fork/instructions.ts` (the lines) with its test.
- Affected code: `src/mcp/defaultInstructions.ts` (one hook that appends the lines), `src/mcp/defaultInstructions.test.ts`.
- No setting, dependency or database change. Every connected client receives about 170 more words once per connection.

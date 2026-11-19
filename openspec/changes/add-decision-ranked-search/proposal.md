## Why

`search_docs` returns results in the order hybrid search scores them, and says nothing about whether any of them answers the question. On 22 questions against the Neon documentation the right page was first for 13 and missing from the top ten for 2. A caller that is a coding agent then reads several thousand tokens of the wrong page, or acts on it.

A decision model answers typed questions (pick one, yes/no, graded score) with a probability for every option in one forward pass, and writes no text. Used after retrieval, on a pool of 50 results, it put the right page first for 16 to 18 of the same 22 questions and in the top three for 21 to 22, in about two seconds. Asked whether the results contain the answer, it scored eight unanswerable questions at 0.05 to 0.19 and 20 of 22 answerable ones at 0.81 or more. The model tested was H2O-Lightning-4B, served by vLLM and by llama.cpp; the measurements are in the fork's project notes (`reference/librarian-plan.md`).

## What Changes

- Add an optional decision stage behind `search_docs`. When a decision model is configured, the server retrieves a wider pool of results than the caller asked for, has the model grade each result, has it read the best ones together to choose the order, and returns the caller's `limit` in that order.
- The same request to the model asks whether the results contain the answer. The response states the verdict. When the verdict is "no", the response says so and still returns the closest results.
- Responses produced by the stage begin with header lines naming the mode and the verdict. The result blocks that follow keep their present format.
- The stage fails open: if the decision model is unreachable, slow or returns something unusable, the caller gets the results in search order with a note, and the server stops calling the model for a short time.
- Add an optional `ranking` input to `search_docs` (`auto`, the default, or `off`) so a caller or an evaluation can get search order on request.
- Add a `decision` configuration section. With no decision model configured, `search_docs` behaves and responds exactly as before.
- The stage is written against a small typed-question interface, with one adapter for the `/v1/systemone` route that H2O-Lightning's serving shim and llama.cpp expose. Other decision models need another adapter only.

Out of scope, each planned as its own change: written answers (`add-librarian-answers`, which builds on this one), choosing the library when the caller names none, searching several libraries, checks at ingestion, keyword fallback when the embedding server is down. The CLI `search` command and the web UI keep search order.

## Capabilities

### New Capabilities

- `decision-ranked-search`: re-ordering of `search_docs` results by a decision model, the answer-presence verdict, the response header, and fail-open behavior.

### Modified Capabilities

_None._ Hybrid search, result assembly and the store are untouched; the stage works on what they return.

## Impact

- New code: `src/decision/` (typed-question interface, `/v1/systemone` client, ranker, the wrapper around `SearchTool`, header formatting) with tests beside each file.
- Affected code: `src/mcp/tools.ts` (builds the wrapper), `src/mcp/mcpServer.ts` (`search_docs` calls the wrapper, accepts `ranking`, prepends the header), `src/utils/config.ts` (`decision` section).
- Affected docs: `docs/setup/configuration.md` (settings), new `docs/guides/decision-model.md`.
- No dependency changes: the client uses the platform `fetch`. No database migration. No change to the embedding or indexing path.
- A lookup with the stage enabled makes more requests to a second model server and takes about two seconds longer (measured on an RTX 4070).

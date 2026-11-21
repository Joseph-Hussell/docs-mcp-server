## 1. Gate

- [x] 1.1 Add `src/librarian/ModelGate.ts` (Decisions 1 and 4) with `GateBusyError` and the shared `answerModelGate`; verify in `ModelGate.test.ts` with fake timers: a place is given at once below capacity; waiters are served in arrival order; an `answer` waiter is served before an earlier `background` waiter; `maxWaitMs` rejects with `GateBusyError` and removes the waiter; `maxWaitMs` 0 rejects at once when no place is free; an aborted signal rejects and removes the waiter; `release` twice frees one place; a waiter with a larger capacity gets a place while one with a smaller capacity waits; the estimate is undefined without durations, 0 with a free place, and follows the formula; only the last five durations count

## 2. Settings

- [x] 2.1 Add `maxConcurrency` and `maxWaitMs` to `src/librarian/config.ts` (Decision 3) and to `LibrarianSearchSettings`, set from the configuration in `createAnswerStage`; verify the defaults, the ranges and both environment variables in the existing config tests

## 3. Answer stage

- [x] 3.1 In `LibrarianSearchTool.execute` take a place before `answerWithDeadline` and release it after (Decisions 2 and 5); record the duration of a successful answer; verify in `LibrarianSearchTool.test.ts` with fake timers and a controllable answerer: with capacity 1 three lookups are answered one at a time in order; a lookup that waited 20 s and writes for 50 s under a 60 s deadline returns its answer; a lookup past `maxWaitMs` returns results with the busy note, sets no pause, calls no `onOutcome` and makes no answerer call; a lookup after a busy one is answered; the estimate returns busy at once (the scenario of the spec); a failed or late answer still frees its place; the note names the lookups ahead with the singular for one
- [x] 3.2 Share the response of equal lookups in progress (Decision 6); verify: two equal lookups make one ranked search and one answerer call and return the same response; a different limit, ranking, library or version runs on its own; an equal lookup after the first returned runs on its own; a rejected first lookup rejects both and is removed
- [x] 3.3 Add `onStatus` (Decision 8) and call it for waiting, writing and a shared response; verify the three texts, that a lookup with a free place gets only `writing the answer`, that it is not part of the key of 3.2, and that an error it throws is ignored
- [x] 3.4 Verify that with no stage, with `format: "excerpts"` and with an invalid limit the gate is not used and the result is the ranked tool's own object

## 4. Context-line pass

- [x] 4.1 Take a place per request in `ChunkContextPass.ask` (Decision 7) and pass the shared gate and the capacity in `startChunkContextWriter`; verify in `ChunkContextPass.test.ts`: with a gate of capacity 1 and `maxConcurrency` 2 one request is in flight at a time; an `answer` waiter gets the place before the pass's next request; the request's deadline starts after the place is given; an aborted pass leaves the line; a failed request frees its place; without a gate the pass behaves as before

## 5. Progress and instructions

- [x] 5.1 Add `src/fork/progress.ts` (Decision 8), reading the handler argument and the notification call from the installed MCP SDK's types; verify in `progress.test.ts` with fake timers: no token sends nothing; with a token a status sends one notification with the text, the heartbeat repeats the last text every 10 s with a growing number, `stop` ends it, a rejected send is swallowed
- [x] 5.2 Call it from the `search_docs` handler in `src/mcp/mcpServer.ts` and pass `onStatus` through the wrappers to `LibrarianSearchTool`; verify in the MCP server tests that a response without an answer model is unchanged and that `stop` runs when the search throws
- [x] 5.3 Add the two instruction lines (Decision 9), in the order given, to `src/fork/instructions.ts`; update `instructions.test.ts` and any test of the instructions the server sends

## 6. Documentation

- [x] 6.1 Add the two `librarian` rows to `docs/setup/configuration.md`
- [x] 6.2 In the guide that describes written answers, describe the line, the busy response, shared responses, the order with context lines, and the setting for a model server that serves one request at a time

## 7. Check on a running server

- [x] 7.1 Start the built server on the Neon test index with a local answer model and `maxConcurrency` 1; send 1, 2, 4 and 8 different lookups at once and record seconds, written answers and busy notes; send the same lookup four times at once and record the number of answer requests
- [x] 7.2 With no answer model configured, confirm the responses of the recorded questions are byte for byte those of the build before this change

## Context

`LibrarianSearchTool.execute` runs the ranked search, then calls the stage's `LibrarianAnswerer` under one deadline (`librarian.timeoutMs`, 60 s) and, after an unreachable or too slow model, pauses the stage for `librarian.retryAfterMs` (30 s). Nothing limits how many answers are written at once. `ChunkContextPass` sends up to `chunkContext.maxConcurrency` requests to the same model for context lines, with its own deadline and pause.

Measured on 2026-11-21 (`reference/06-librarian-answers.md` in the project notes): a local model that serves one request at a time writes an answer in about 13 s; 1, 2, 4 and 8 lookups at once finish in 14, 29, 45 and 86 s. A server with 4 slots that share one card: 22, 28, 58 and 75 s. Written answers took 25 to 35 s while a context-line pass ran, against 14 to 19 s without.

## Goals / Non-Goals

**Goals**

- A burst of lookups never makes the answer stage fail or pause.
- A lookup either gets its written answer or returns its results quickly with the reason.
- Answers go before background work on the same model.
- The edit to upstream files stays a few lines.

**Non-Goals**

- Limiting calls to the decision model or the embedding model. They have their own limits.
- Ordering work between a server and a separate worker process.
- Caching finished answers.
- Cancelling a context-line request in flight when a lookup arrives.

## Decisions

### Decision 1: One gate per process, in `src/librarian/ModelGate.ts`

`ModelGate` holds the number of places in use and two waiting lists, `answer` and `background`. `acquire({ priority, capacity, maxWaitMs?, signal? })` resolves with a ticket whose `release()` is idempotent. A place is given when the places in use are fewer than the waiter's `capacity`; on release the first `answer` waiter is tried before the first `background` waiter. `acquire` rejects with `GateBusyError` when `maxWaitMs` passes and with the signal's reason when the signal aborts; either removes the waiter.

The capacity is passed with each call, not held by the gate, so a changed setting or a replaced connection applies to the next call without rebuilding anything. The module exports one shared instance, `answerModelGate`; `LibrarianSearchTool` and `ChunkContextPass` take a gate as an optional constructor dependency and tests pass their own.

Alternative considered: a limit inside the model client. It cannot tell an answer from a context line, and the deadline would still run while waiting.

### Decision 2: The place is held for the whole answer

The ticket is taken before `answerWithDeadline` and released when it settles. The place therefore also covers the kind question and the statement check, which use the decision model and take about a second. Holding the place only around the model call would need the gate inside `LibrarianAnswerer` and two deadlines for one answer.

### Decision 3: Settings in the `librarian` section

- `maxConcurrency`: whole number, 1 to 64, default 2.
- `maxWaitMs`: whole number, 0 to 600,000, default 30,000.

Default 2 equals `chunkContext.maxConcurrency`'s default, so a default installation writes context lines as fast as before. A model server that serves one request at a time is set to 1. The longest a lookup can take is the search, `maxWaitMs` and `timeoutMs` together.

### Decision 4: Busy at arrival from an estimate

The gate keeps the durations of the last five answers (the time a ticket of priority `answer` was held and the answer succeeded). When no place is free, the estimated wait is `ceil((answers waiting + 1) / capacity) × mean duration`. If it is over `maxWaitMs` the lookup returns busy at once instead of waiting for a timer that would end the same way. With no duration recorded there is no estimate and the lookup waits. Requests of priority `background` in flight are not counted: a context-line request is short and the timer still applies.

The estimate is pessimistic by up to one answer (the one in flight may be nearly done). That errs toward returning results at once rather than waiting and then returning results.

### Decision 5: Busy is an outcome of its own

A busy lookup returns `{ ...results, answerNote }` with `A written answer was unavailable: the answer model is busy with N other lookups; ask again for a written answer.` (`1 other lookup` for one, and `A written answer was unavailable: the answer model is busy; ask again for a written answer.` when N is 0). N is the answers in flight plus the answers waiting ahead; a context-line request in flight is not counted. The stage's pause is not set and `onOutcome` is not called, as while paused. `DeadlineExceededError` keeps setting the pause: with the gate it means the model itself was too slow.

### Decision 6: Shared responses by a key of the options

After the pause check, `execute` looks up a map of lookups in progress, kept per stage object in a `WeakMap`. The key is the JSON of the ranked options with their keys sorted (library, version, query, limit, ranking and the rest; functions such as the status callback are left out). A hit returns the first lookup's promise; the entry is removed when it settles, fulfilled or rejected. The response object is shared, so nothing downstream may change it; the MCP handler only reads it.

### Decision 7: The context-line pass asks the gate per request

`ChunkContextPass.ask` acquires with priority `background`, the capacity given by a new dependency `capacity: () => number` (the current `librarian.maxConcurrency`), no `maxWaitMs`, and the pass's signal. Its deadline timer starts after the place is given; the ticket is released when the request settles. Both dependencies are optional: without a gate the pass behaves as before, which is what a script that builds a pass directly relies on. `startChunkContextWriter` passes the shared gate. The pass's worker count stays `chunkContext.maxConcurrency`, so its requests in flight are the smaller of the two settings.

### Decision 8: Progress through one callback and a heartbeat

`LibrarianSearchOptions` gets `onStatus?: (text: string) => void`. The tool calls it with `waiting for the answer model, N lookups ahead` when a lookup has to wait (`1 lookup ahead` for one, and just `waiting for the answer model` when N is 0; N as in Decision 5), `writing the answer` when writing starts, and `waiting for an identical lookup in progress` for a shared response. An error it throws is ignored.

`src/fork/progress.ts` exports `startProgress(extra)`, which returns `{ status(text), stop() }`. When the request has a progress token it sends a `notifications/progress` message on every `status` call and every 10 s with the last text, with a growing `progress` number; otherwise both do nothing. Send failures are swallowed. The `search_docs` handler in `mcpServer.ts` calls `startProgress`, passes `status` as `onStatus` and calls `stop` in a `finally`. The wrappers between the handler and `LibrarianSearchTool` pass `onStatus` through.

The MCP SDK in use is `@modelcontextprotocol/server` 2.x: the names of the handler's second argument and of the notification call are read from the installed package's types, not assumed.

### Decision 9: Two instruction lines

`src/fork/instructions.ts` gets two lines after the written-answer line, in this order:

1. "A written answer takes longer than a search, and lookups wait in line when several arrive together. Wait for the response instead of sending the call again. When the answer model is busy the response is the results with a `NOTE` saying so."
2. "When you only need to find a page or an exact code sample, set format to excerpts on the call: it skips the written answer, which is the slow part. Keep the default for a question that needs an explanation or facts from several pages."

Both are true whatever is configured and name no tool. The second exists because only the input's own description said what `format` does, and nothing said when to choose `excerpts`; a lookup with `excerpts` never enters the line. It does not tell agents to prefer excerpts: the written answer stays the default.

## Risks / Trade-offs

- A client that gives up on a tool call after 60 s can now lose a call that waited 30 s and then wrote for more than 30 s. Before, such a call was cut at 60 s with results. `maxWaitMs` and `timeoutMs` are settings; progress messages keep clients that honor them waiting.
- With `maxConcurrency` 1 a lookup waits for a context-line request in flight (about 7 s for a page-sized one).
- Under constant lookups the context-line pass makes no progress. It is background work and resumes when the line empties.
- The busy estimate uses answers only; a model shared with a slow pass makes it optimistic. The wait timer bounds the error.

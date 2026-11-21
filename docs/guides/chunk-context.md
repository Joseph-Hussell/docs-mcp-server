# Chunk Context

A chunk is embedded with its page's title, URL and section path, but not with what the page is about. A chunk that says "Set the timeout to 0 to turn it off" does not say which product, feature or task it belongs to, so a question in a developer's own words can miss it. When an [answer model](librarian.md) is configured, a server that runs indexing jobs has it write one line of context for every stored chunk, from the whole page, and embeds the chunk again with that line. The stored text stays what the site published.

Without an answer model, indexing, the stored chunks and every `search_docs` response are exactly as without this feature.

## Where the Line Goes

The line is kept in the chunk's metadata (`context` in the JSON of the `documents` row) and becomes part of the chunk's embedding input, between the header and the text:

```
<title>Connection pooling</title>
<url>https://neon.com/docs/connect/connection-pooling</url>
<path>Connection pooling / Limits</path>
<context>Neon Postgres connection pooling with PgBouncer for serverless functions.</context>
Set the timeout to 0 to turn it off.
```

A chunk without a line is embedded exactly as before. The configured document template (`embeddings.documentTemplate`) wraps the whole input as it wraps every chunk.

The line is not in:

- the chunk's stored text, so `search_docs` results, `read_page`, the web UI and the CLI show the text without it;
- the keyword index: writing a line leaves a chunk's keyword entry as it was;
- any response. `get_index_report` states only how many chunks have one.

## When the Pass Runs

The pass runs in the process that runs indexing jobs (not in a server that delegates its jobs to a worker, and not in read-only mode), only with vector search, and only while an answer model is configured. It works on one library version at a time, in the order the versions are queued:

- A version is queued when an index or refresh job of it completes. A refresh that replaced the chunks of two changed pages sends only those chunks: the unchanged pages keep their rows and their lines.
- `chunkContext.startupDelayMinutes` after the server starts (5 minutes by default), every completed version with chunks that have no line is queued once. A library indexed before this feature gets its lines this way, without being indexed again.

The library is searchable throughout; a chunk gets its line when the pass reaches it, and search uses the new embedding from then on.

```mermaid
flowchart TD
    A[Job completes, or startup scan finds chunks without a line] --> B{Answer model configured}
    B -- no --> X[Nothing is queued]
    B -- yes --> Q[Queue the version]
    Q --> P[Read the version's chunks without a line, by page]
    P --> W[Send each part of a page to the answer model]
    W --> R{Reply}
    R -- failure or deadline --> S[Pause retryAfterMs, chunks keep no line] --> W
    R -- lines missing --> W2[Send the part once more, keep the reply with more lines]
    R -- all lines --> E[Embed each chunk with its line and store both]
    W2 --> E
```

## The Request

Each request carries one page, or one part of a long page: consecutive chunks of at most 36,000 characters of text and at most 40 chunks. It holds the library, the page's title and URL, and the chunks numbered from 1 with their section paths. A part of a long page also carries the page's section outline (at most 4,000 characters) and the first 1,500 characters of the page, when the page has section paths.

The model is asked for one line of at most 30 words per chunk that says what the chunk covers and where it belongs (the product, the feature, the task or question), in the words a developer would search for, stating only what the page says. Reply lines are matched to chunks by number (`1: …`, `[2]: …`, `3. …`, `4) …`, `5 - …`); a line over 60 words is cut to its first 60.

- A reply that misses lines is sent once more; the reply with more lines is used. A chunk without a line after two replies is marked as tried (an empty `context`) and is not sent again until its page is stored anew.
- Each part's lines are written as soon as its reply arrives: the chunks with a line are embedded again in one transaction per part. A line written for a chunk that a refresh changed in the meantime is dropped.
- The request uses the answer connection's model, address, key and request options as the Models page has them now, with its own `chunkContext.maxOutputTokens`. The request options are sent unchanged, so a model's own thinking default applies; set thinking or effort in `librarian.requestOptions`, which covers answers and context lines alike.

## Failures and Capacity

The pass never fails a job, stops the server or changes a search response. A request that fails or misses `chunkContext.timeoutMs` (5 minutes by default) leaves its chunks with their current embeddings; the worker that sent it waits `chunkContext.retryAfterMs` (1 minute) and continues with the next part. After three failed parts in a row the pass stops, so a model that is down does not produce a failed request for every page. The failed chunks are sent again at the next pass of the version: after the next job of it completes or the next start of the server. When the server stops during a pass, the lines written so far stay and only chunks without a line are sent after the restart. Errors are logged with their kind and status; the model's address is never logged.

Each request takes a place in the answer model's line, the same line written answers wait in (see [Lookups Waiting in Line](librarian.md#lookups-waiting-in-line)). On a server that writes the lines itself, at most the smaller of `chunkContext.maxConcurrency` (2 by default) and `librarian.maxConcurrency` (2 by default) requests are in flight, and context lines and written answers together never exceed `librarian.maxConcurrency`. A waiting `search_docs` answer gets a free place before the next context-line request, and a request's deadline starts when it gets its place. `0` turns the pass off.

## The Report Line

`get_index_report` adds after the page check lines:

```
Context lines: 8,336 of 8,361 chunks
```

The counts are read from the store when the report is requested, so the line moves while a pass runs. Chunks marked as tried count as without a line. The line is shown when an answer model is configured or any chunk of the version has a line. A report with only a refresh run shows it under `Last checked:`. [Index Report](index-report.md) describes the rest of the report.

## Settings

The `chunkContext` section holds the requests in flight, the deadline, the pause, the reply length and the startup delay. [Configuration](../setup/configuration.md#chunk-context-chunkcontext) lists them with their ranges.

## Cost

About 4.4 million input and 0.4 million output tokens for a library of 1,180 pages and 8,361 chunks, once per library and again only for changed pages. Every chunk with a new line is embedded once more; re-embedding those 8,361 chunks took 73 seconds on the measuring machine's embedding server.

Time depends on the model: with `Qwen3.6-35B-A3B`, which does not fit the measuring machine's 12 GB graphics card, the lines took 1 hour 54 minutes; `qwen3.5-4b`, which fits, wrote about three lines per second.

## Limits

- Lines written by one model stay when the answer model changes. A new index run of the library writes new ones.
- The lines are written with the answer model; there is no separate model setting for them.
- A server that delegates its jobs to a worker does not write lines, and its `get_index_report` does not show the count.
- With vector search off, no line is written: it would have no effect.

## How It Was Measured

On 2026-11-19 and 2026-11-20, on a test index of Neon's documentation (1,180 pages, 8,361 chunks) with 22 questions, against a control index embedded again without a line. The numbers count the questions whose right page came first, in the first three, and anywhere in the results:

| Index | Search order, limit 10 | Search order, limit 50 | Ranked, limit 10 |
|---|---|---|---|
| Control | 6 / 13 / 18 | 7 / 13 / 21 | 16 / 19 / 20 |
| Lines by `qwen3.5-4b` | 8 / 13 / 18 | 9 / 14 / 21 | 13 / 18 / 20 |
| Lines by `Qwen3.6-35B-A3B` | 8 / 17 / 20 | 9 / 15 / 21 | 16 / 18 / 19 |

With the 35B model's lines, search order put the right page higher for 12 questions and lower for none, and two pages that were not in the first 10 results came in. After ranking by a [decision model](decision-model.md), the 35B lines were even with the control; the small model's lines lost three first places. Putting the line in the keyword index as well moved one question up and another down, so it is not done.

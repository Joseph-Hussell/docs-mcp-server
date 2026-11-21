# Librarian

The Librarian is an optional answer stage of the `search_docs` MCP tool. With a generative model configured, `search_docs` reads the top results with that model and returns a short answer that cites them, instead of the result blocks. Code outside the model checks the answer against the results before it is returned.

The stage is off by default. Without it, `search_docs` returns result blocks, and its responses are the same as in a server without the stage. The CLI `search` command and the web UI always return results.

## What the Stage Does

For each `search_docs` call, the stage:

1. retrieves `librarian.sourceLimit` results (5 by default), or the caller's `limit` when that is larger, in the decision model's order when one is configured (see [Decision Model](decision-model.md));
2. stops when there are no results, or when the decision model says the answer is not in them: the model is not asked, and the response is the decision stage's;
3. with a decision model, classifies the kind of question (how-to, concept, reference, capability, troubleshooting, comparison, other) from the question alone;
4. sends the question, the library, the version, the kind when classified, and the first `sourceLimit` results to the answer model in one request, each result cut to `sourceChars` characters (see [Long Sources](#long-sources)) and all of them together to `totalChars`;
5. parses the reply, and asks once more when the reply does not have the required structure;
6. checks the answer against the results (see [What Is Checked](#what-is-checked)) and returns it.

```mermaid
flowchart TD
    A[search_docs] --> B{Answer model configured and format auto}
    B -- no --> C[Respond with results as without the stage]
    B -- yes --> D{Paused after a failure}
    D -- yes --> E[Respond with results and a note]
    D -- no --> S{Identical lookup in progress}
    S -- yes --> T[Respond with the response of that lookup]
    S -- no --> F[Search with sourceLimit results]
    F --> G{Results found and verdict not no}
    G -- no --> H[Respond with results as the decision stage does]
    G -- yes --> W{Place in the line within maxWaitMs}
    W -- no --> X[Respond with results and a busy note]
    W -- yes --> I[Classify the kind with the decision model]
    I --> J[Ask the answer model]
    J --> K[Check citations, code and statements]
    K --> L[Respond with the answer]
    J -- failure or deadline --> M[Respond with results and a note and pause]
    K -- every statement removed --> N[Respond with results and a note]
```

A caller asks for results instead of an answer with `format: "excerpts"` on `search_docs`; the stage is then skipped and the model is not asked. The default is `format: "auto"`.

## Long Sources

By default the model reads the first `librarian.sourceChars` characters of each result. With `librarian.sourceAnchor: match`, a longer result is given as the `sourceChars` characters that start at its best-matching chunk, the chunk that scored highest in the search, moved back near the end of the result so they stay full. A result whose chunk is unknown or not found in it is cut from the start. The code check and the statement check read the same text, and `totalChars` applies to it.

`match` is the measured value: on 42 answerable questions it raised the answers citing the right page from 34 to 37 and the complete answers from 35 to 39, at the same answer model time. The code default stays `start`. [Decision Model](decision-model.md#measured-values) lists the decision values measured with it.

## The Answer

An answer response begins with `MODE: answer`, followed by the `ANSWER_IN_SOURCES:` line when a decision model ranked the results (and after a `yes` the `BEST_SOURCE:` and `ALL_PARTS_IN_SOURCES:` lines, see [Decision Model](decision-model.md#the-response-header)), a blank line and the answer in seven sections:

````
MODE: answer
ANSWER_IN_SOURCES: yes (0.93)
BEST_SOURCE: https://docs.example.com/cli/branches (0.84)
ALL_PARTS_IN_SOURCES: yes (0.81)

STATUS: answered
KIND: howto

ANSWER:
Create a branch with `example branches create` [1]. The command needs a logged-in session [2].

CODE:
[1]
```bash
example branches create --name dev
```

CAVEATS:
- Run `example auth` first to log in [2].

SOURCES:
[1] https://docs.example.com/cli/branches
[2] https://docs.example.com/cli/auth

READ_MORE:
https://docs.example.com/cli/branches
````

- `STATUS:` is `answered` when the results answer the question, `partial` when they answer part of it, and `not_found` when they do not; a `not_found` answer says what the results do cover.
- `KIND:` names the kind of question. The kind decides what a complete answer contains: steps and code for a how-to, the value and where it applies for a reference lookup, yes, no or partly with the conditions for a capability question, cause and fix for troubleshooting, the differences side by side for a comparison.
- `ANSWER:` is prose in which each claim cites its result by number.
- `CODE:` holds up to two code blocks, each copied from the result named on the line before it.
- `CAVEATS:` lists prerequisites, version notes, conflicts between results and what is missing.
- `SOURCES:` lists the cited results with their URLs.
- `READ_MORE:` lists up to three result URLs with more detail.

A section with nothing to say reads `none`. The structure is the same for every kind of question.

Text inside the results is material to answer from. A page that addresses AI agents or asks for another format does not change the answer's structure or rules.

## What Is Checked

Without a decision model, code checks the answer's references and code:

- a citation of a result the model was not given is removed;
- a code block is kept only if each of its non-blank lines appears in the result it cites, ignoring differences in whitespace; otherwise it is removed and `CAVEATS:` says so;
- `SOURCES:` is rebuilt from the citations in the answer, with the URLs of the results;
- `READ_MORE:` keeps only URLs of the results.

The prose itself is not checked without a decision model: a statement that cites a result but misstates it is returned as written.

With a decision model, each statement of `ANSWER:` (each sentence or list item) is also put to the decision model as a yes or no question over the cited results (over all results when the answer cites none), all statements in one request. A statement whose probability of support is under `librarian.supportThreshold` (0.5 by default) is removed with its citations; `CAVEATS:` says how many were removed, and `answered` becomes `partial`. When every statement is removed, the response is the results with a note. A `not_found` answer is not checked, since it claims nothing. When the decision model cannot be used for this check, the answer is returned with the caveat `Statements were not checked by a decision model.`

## When There Is No Answer

The search never fails because of the stage. When the model cannot be reached, answers with an error, does not finish within `librarian.timeoutMs` (60 seconds by default), twice replies without the required structure, or every statement is removed, the response is the results with a `NOTE:` line that gives the reason:

```
MODE: search-order
NOTE: A written answer was unavailable: the answer model did not finish within 60000 ms.

------------------------------------------------------------
Result 1: https://docs.example.com/cli/branches
...
```

When a decision model ranked the results, the mode line is `MODE: ranked` and the `ANSWER_IN_SOURCES:` line comes before the note; when the decision stage fell back to search order, its own note comes first. After an unreachable model or a missed deadline the stage is skipped for `librarian.retryAfterMs` (30 seconds by default), and responses say so in the note. A failed request is retried twice before it counts as a failure.

## Lookups Waiting in Line

Answers wait in a line: at most `librarian.maxConcurrency` (2 by default) are written at the same time, and further lookups wait their turn in the order they arrived. A lookup holds its place from the kind question to the statement check. The deadline (`librarian.timeoutMs`) starts when the lookup starts writing, so time spent waiting does not count toward it. The longest a lookup takes is the search, `librarian.maxWaitMs` and `librarian.timeoutMs` together.

A lookup that waits `librarian.maxWaitMs` (30 seconds by default) without starting to write returns its results with a note that names the lookups ahead of it:

```
MODE: search-order
NOTE: A written answer was unavailable: the answer model is busy with 3 other lookups; ask again for a written answer.
```

The server also returns this response at once when it estimates that the wait would be longer: from the time the last five answers took, the lookups waiting and the places, it computes the wait before the lookup joins the line. Before the first answer has been written there is no estimate and the lookup waits. With `maxWaitMs: 0` a lookup never waits. A busy response is not a failure: it does not pause the stage, does not change the state of the answer connection on the Models page and sends nothing to the answer model.

A lookup whose library, version, question and search options equal those of a lookup still in progress gets that lookup's response instead of starting a search and an answer of its own. Once the first lookup has returned, an equal lookup runs on its own. Answers are not cached.

On a server that writes [context lines](chunk-context.md) itself, each context-line request takes a place in the same line and counts toward `librarian.maxConcurrency`. A waiting lookup gets a free place before a waiting context-line request; a context-line request waits as long as it takes, and its own deadline starts when it gets its place. The pass therefore has at most the smaller of `librarian.maxConcurrency` and `chunkContext.maxConcurrency` requests in flight. Under constant lookups the pass makes no progress and resumes when the line empties. A server whose indexing runs in a separate worker process has one line per process, so the worker's context lines and the server's answers are not ordered against each other.

While a `search_docs` call runs, a client whose request carries a progress token receives MCP progress notifications: when the call starts waiting (with the number of lookups ahead), when writing starts, when it waits for an identical lookup, and every 10 seconds until the call returns. The server's instructions tell agents to wait for the response instead of sending the call again.

For a model server that serves one request at a time, such as llama.cpp with one slot, set `maxConcurrency` to 1:

```yaml
librarian:
  maxConcurrency: 1
```

With `maxConcurrency: 1` a lookup that arrives during a context-line request waits for that request to finish.

## Local Models

Any server with an OpenAI-compatible chat completions route works with the `openai` provider. For llama.cpp:

```yaml
librarian:
  model: openai:Qwen3.6-35B-A3B-UD-Q4_K_XL
  baseUrl: http://127.0.0.1:8080/v1
  requestOptions: '{"chat_template_kwargs":{"enable_thinking":false}}'
```

`requestOptions` is merged into the request body. The example turns thinking off for a Qwen model on llama.cpp, which is how the prompt was tested; with thinking on, the reply takes longer and can exceed `maxOutputTokens`. Without `apiKey`, the request carries the placeholder key `not-needed`, which local servers accept; set `apiKey` when the server checks keys.

The `openai` provider uses only `librarian.baseUrl` and `librarian.apiKey`. It never reads `OPENAI_API_KEY`, `OPENAI_API_BASE` or `OPENAI_BASE_URL`, which the embedding model uses and which often hold a different server's key. With neither `baseUrl` nor `apiKey` set, the model counts as not configured: each lookup returns results with a note naming the missing setting. With only `apiKey`, requests go to OpenAI's own address.

In the prompt test, the model read 7,000 to 15,000 tokens of results and wrote about 180 to 360 tokens in 5 to 21 seconds per lookup. The default `totalChars` (40,000 characters, about 10,000 tokens) fits a 16,000-token context with room for the prompt and the reply.

## Hosted Models

The `anthropic` provider takes the key from `librarian.apiKey`, or from `ANTHROPIC_API_KEY` when that is empty:

```yaml
librarian:
  model: anthropic:claude-haiku-5-5
```

Claude models think before they answer, and the thinking counts against the reply's token limit, so the request allows `maxOutputTokens` plus 6000 tokens. `temperature` is not sent: current Claude models reject values other than their default. To spend less on thinking, set `requestOptions` to `{"output_config":{"effort":"low"}}`.

A hosted model receives, for every lookup that reaches it, the question, the library and version names, the kind of question, and the text of up to `sourceLimit` results. Nothing is sent after a `no` verdict, with `format: "excerpts"`, while the stage is paused, for a busy response, or when the search finds nothing.

Every such lookup is a paid request to the provider. An agent that searches in a loop can make hundreds of them. The reply is capped at `maxOutputTokens` (plus the thinking allowance for Anthropic models), and no spending limit is built in; set one at the provider.

## Logs and Telemetry

The question, the results and the answer are not logged at the info level and never reach telemetry. Debug logs carry the time a lookup took and the answer's status. The key is never logged.

`librarian.traceFile` names a file to which every lookup that reaches the stage appends one JSON line: how it ended, the verdict, the time of each step, each source with its pick probability and the text the model read, the model's reply, the statements with their support probabilities, the answer returned and the settings applied. A line holds the query, documentation text, the model's reply and the answer; it never holds a key. The write is fire-and-forget: it never fails or delays a lookup, a failed write is logged once per file, and with the setting empty nothing is collected.

## The Prompt

The built-in prompt asks for the seven sections, citations of every claim, code copied character for character, prerequisites and version notes in `CAVEATS:`, and at most 150 words of prose. `librarian.promptFile` names a file whose text replaces it, for tuning without a rebuild; the reply must keep the same seven sections, since the checks depend on them.

[Configuration](../setup/configuration.md#librarian-librarian) lists every setting.

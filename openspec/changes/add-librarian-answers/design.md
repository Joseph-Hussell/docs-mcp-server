## Context

After `add-decision-ranked-search`, the `search_docs` handler calls `RankedSearchTool.execute`, which returns results (re-ordered when a decision model is configured) and an optional `RankingReport`. The handler prints a header from the report and then the result blocks.

The Librarian reads the top results and writes the answer the caller would otherwise have to extract. A prompt for it exists and was tested with a local model (Qwen 35B, thinking off) on four questions:

| Question | Excerpts in | Answer out | Time | Result |
|---|---|---|---|---|
| Realtime inserts and stop listening (supabase-js) | 9,364 tokens | about 200 | 5 to 14 s | Correct; one run in two added its own comment line inside the code block |
| Row-level security: users read only their own rows | 14,951 | 360 | 21 s | Correct; ignored the page's note to AI agents |
| A feature that does not exist | 15,368 | 183 | 18 s | `not_found`, nothing invented |
| Create a branch with the Neon CLI | 7,047 | 264 | 12 s | Correct; cited a source it left out of the source list |

That prompt was written for code questions and allowed the model to call tools. This change generalizes it to every kind of question and removes the tools: the pipeline is code, and the model fills in one stage.

## Goals / Non-Goals

**Goals:**

- A short, cited answer by default whenever a generative model is configured, in one structure for every kind of question.
- Nothing in an answer that the supplied sources do not support, enforced by checks outside the model.
- Work with a local model or a hosted one, named the way the embedding model is.
- Work with or without a decision model; use it when present.
- Change nothing for an installation without a generative model.

**Non-Goals:**

- The model searching or reading pages by itself. One request, two at most.
- Streaming, the CLI `search` command, the web UI.
- Chunk context lines at ingestion (later change; it reuses `createLibrarianModel`).

## Decisions

### Decision 1: Answers are the default; excerpts are the option

With `librarian.model` set, `format` defaults to `auto` and `search_docs` returns a written answer. `format: "excerpts"` returns results. There is no separate tool and no on/off setting besides the model name, so the caller never chooses an endpoint.

### Decision 2: Wrap `RankedSearchTool`

`LibrarianSearchTool` holds the `RankedSearchTool` from the previous change and calls it for the results and the report. Order, verdict, fail-open for the decision stage and all search errors are inherited. With no decision model configured that wrapper passes through, and the Librarian works from search order.

### Decision 3: Model access through LangChain's universal initializer

`initChatModel` from `langchain/chat_models/universal` takes `provider:model` and loads the provider's package. `langchain` and `@langchain/openai` are already dependencies; this change adds `@langchain/anthropic`. Two providers are supported and tested: `openai` (any OpenAI-compatible server, with `librarian.baseUrl`) and `anthropic`. Other provider names are passed to LangChain as given and are untested.

The embedding model reads its endpoint and key from `OPENAI_API_BASE` and `OPENAI_API_KEY`, and that key is often a local server's. LangChain's OpenAI chat model would pick the same variable up by default and send it to whatever address the answer model uses. So for the `openai` provider the answer model uses only `librarian.baseUrl` and `librarian.apiKey` and never falls back to the `OPENAI_*` variables: with a base URL and no key it sends a placeholder key, as local servers expect; with neither it is treated as not configured, with a note that says which setting is missing. For `anthropic` the key is `librarian.apiKey`, or `ANTHROPIC_API_KEY` when that is empty; no other feature uses that variable.

Three request details differ by provider, each for a reason found while building:

- **Sampling.** `librarian.temperature` is sent to `openai` models. It is not sent to `anthropic` models: current Claude models reject a non-default `temperature`, `top_p` or `top_k` with an error.
- **Output limit.** Current Claude models think before they answer, and the thinking counts against the output limit. For `anthropic` the limit sent is `maxOutputTokens` plus 6,000, so the thinking cannot crowd out the answer. For `openai` it is `maxOutputTokens`; a local reasoning model has its thinking turned off through `requestOptions`.
- **Retries.** Every provider is called with two retries instead of LangChain's default of six. An unreachable model then fails within seconds, which lets the stage fall back and pause (Decision 7), while a brief overload is still retried.

Alternative considered: mirror `EmbeddingFactory` with one branch per provider. It gives the same result with more code to carry through rebases, and its provider names (`gemini`, `vertex`, `aws`) are a spelling of their own; the Librarian uses LangChain's names.

### Decision 4: The kind of question is part of the contract

Seven kinds: `howto`, `concept`, `reference`, `capability`, `troubleshoot`, `compare`, `other`. The prompt says what each requires (steps and code for a how-to; the value and where it applies for a reference lookup; yes, no or partly and the conditions for a capability question; cause and fix for troubleshooting; the differences side by side for a comparison). With a decision model the kind is classified from the question alone before the model is called and passed in as `<kind>` (36 of 38 against hand labels, 59 ms); without one the model chooses and states it. Either way the answer carries a `KIND:` line.

### Decision 5: Checks live outside the model

The two slips in the prompt test were both of a kind code can catch. After parsing: drop citations to sources that were not supplied; keep a code block only if each non-blank line is in the cited source, whitespace-insensitive; rebuild `SOURCES` from the citations used; keep only supplied URLs in `READ_MORE`. With a decision model: one request with a yes/no question per statement over the cited sources; statements under `supportThreshold` are removed. An answer with status `not_found` claims nothing and is not checked. An answer that cites no source at all is checked against every source the model was given.

Alternative considered: ask the generative model to check itself. It doubles the slowest step and the checker shares the writer's blind spots.

### Decision 6: A "no" verdict stops before the model

If the decision stage says the results do not contain the answer, the generative model is not called and the caller gets the decision stage's response with the closest results. This saves the slowest step where it is least useful and keeps the raw material in front of the caller in the case where the verdict is wrong.

### Decision 7: Fail open to results, with a pause

Unreachable model, timeout, a second malformed reply, or every statement removed: return the results with a `NOTE:` line. After a connection failure or timeout the stage is skipped until `retryAfterMs` has passed.

### Decision 8: The prompt ships in code and can be overridden

The prompt is a string constant in a module, so the build needs no asset handling. `librarian.promptFile` names a file that replaces it, for tuning without a rebuild.

### Decision 9: A quoted source number line is a source number

The prompt's format line for `CODE:` once showed the source number in quotes, and a local model copied them, writing `"[1]"` above its code block; the reader rejected the reply and the written answer was lost. The reader accepts a source number line wrapped in double quotes, single quotes or backticks, and the format line shows the number without quotes.

### Decision 10: Unfenced code after a source number is a code block

A local model (Qwen3.6-35B) writes the code under its `[n]` line in `CODE:` without a fence; ignoring those lines loses the code with no notice. The reader takes the lines up to the next source number line or the end of the section as that source's code block and stores it inside a fence. The check that every line appears in the cited source still applies, so prose mistaken for code is removed with the usual caveat. Lines before a fence and lines with no source number before them stay ignored.

## Program Design

```
src/
  librarian/                      # fork-owned
+   config.ts                     # the `librarian` section: defaults and schema
+   types.ts                      # LibrarianAnswer, AnswerStatus, QuestionKind, LibrarianSource, the errors
+   createLibrarianModel.ts       # initChatModel with the librarian settings
+   prompt.ts                     # DEFAULT_LIBRARIAN_PROMPT, buildUserMessage()
+   answerFormat.ts               # parseAnswer(), serializeAnswer()
+   answerFormat.test.ts
+   answerChecks.ts               # checkCitations(), checkCode(), rebuildSources(), splitStatements()
+   answerChecks.test.ts
+   LibrarianAnswerer.ts          # one question -> one checked answer
+   LibrarianAnswerer.test.ts
+   LibrarianSearchTool.ts        # wraps RankedSearchTool; format, verdict gate, fail-open, pause
+   LibrarianSearchTool.test.ts
+   index.ts                      # createLibrarianSearch(rankedSearch, getStage), createAnswerStage(config, decisionClient)
  fork/
~   config.ts                     # adds the `librarian` section
  decision/
    index.ts                      # unchanged: the DecisionStage it builds already carries the DecisionClient the Librarian's checks use
  mcp/
~   tools.ts                      # McpServerTools gains librarianSearch
~   mcpServer.ts                  # search_docs: `format` input, call tools.librarianSearch, print the answer when present
docs/
  setup/
~   configuration.md
  guides/
+   librarian.md
~ package.json                    # + @langchain/anthropic
```

Types and signatures:

```ts
// types.ts
export type AnswerStatus = "answered" | "partial" | "not_found";
export type QuestionKind =
  | "howto" | "concept" | "reference" | "capability" | "troubleshoot" | "compare" | "other";
export interface LibrarianSource { n: number; url: string; text: string }
export interface LibrarianAnswer {
  status: AnswerStatus;
  kind: QuestionKind;
  answer: string;                               // prose with [n] citations
  code: Array<{ source: number; block: string }>;
  caveats: string[];
  sources: Array<{ n: number; url: string }>;
  readMore: string[];
}

// answerFormat.ts
export function parseAnswer(reply: string): LibrarianAnswer;      // throws LibrarianFormatError
export function serializeAnswer(answer: LibrarianAnswer): string; // the text the caller sees

// LibrarianAnswerer.ts
export class LibrarianAnswerer {
  constructor(getModel: () => Promise<BaseChatModel>, decision: DecisionClient | null, settings: AnswererSettings);
  answer(input: {
    question: string; library: string; version?: string; sources: LibrarianSource[];
  }, signal?: AbortSignal): Promise<LibrarianAnswer>;
}

// LibrarianSearchTool.ts
export interface LibrarianSearchOptions extends RankedSearchOptions { format?: "auto" | "excerpts" }
export interface LibrarianSearchResult extends RankedSearchResult {
  answer?: LibrarianAnswer;
  answerNote?: string;                          // why there is no answer when one was attempted
}
export class LibrarianSearchTool {
  constructor(ranked: RankedSearchTool, getStage: () => AnswerStage | null, onOutcome?: (outcome: StageOutcome) => void);
  execute(options: LibrarianSearchOptions): Promise<LibrarianSearchResult>;
}
```

Errors. `LibrarianAnswerer.answer` throws `LibrarianUnavailableError` (the model call failed or was aborted), `LibrarianFormatError` (the second reply also failed to parse) or `LibrarianUnsupportedError` (every statement was removed). A failure of the decision model during the kind or statement step does not throw: the kind is left to the model, and the answer gains the caveat `Statements were not checked by a decision model.` `LibrarianSearchTool.execute` rethrows what `RankedSearchTool.execute` throws and never throws because of the answer stage. An `AnswerStage` is `{ answerer: LibrarianAnswerer; settings: LibrarianSearchSettings }`, the counterpart of the decision change's `DecisionStage`: everything that depends on the connection, replaced as one object. `createAnswerStage` returns `null` when `librarian.model` is empty and is given the startup `DecisionStage`'s client (or `null`); `mcp/tools.ts` passes `() => stage` to `createLibrarianSearch`. `manage-model-connections` later supplies a function whose stage is replaced when either connection is edited. The pause after a failure belongs to the stage object. The answerer is given a function that returns the model, not the model: the stage creates the model on first use and keeps the result. A failure to create it (unknown provider, missing package, missing key or address) is logged once, and every lookup then returns results with a note that names the missing setting, so a misconfigured model is visible to the caller and not only in the log.

Call order:

```
search_docs handler (mcpServer.ts)
-   tools.rankedSearch.execute({ ..., limit, ranking })
+   tools.librarianSearch.execute({ ..., limit, ranking, format })
+     answerer is null, format is "excerpts"      -> RankedSearchTool.execute(as given); nothing added
+     paused after a failure                       -> RankedSearchTool.execute(as given); answerNote
+     RankedSearchTool.execute({ limit: max(limit, sourceLimit) })
+     no results, or report.verdict is "no"        -> return as is; the model is not called
+     LibrarianAnswerer.answer(first sourceLimit results as numbered sources)   # one deadline (timeoutMs)
+       kind: DecisionClient.decide({ question })              # only with a decision client; failure -> model decides
+       model.invoke(system prompt, user message)              # second attempt only after LibrarianFormatError
+       parseAnswer -> checkCitations -> checkCode -> rebuildSources
+       statements: DecisionClient.decide({ question, sources: cited })  # one yes/no per statement, one request
+     Librarian*Error                              -> results sliced to `limit`; answerNote; pause on Unavailable
+     answer present                               -> return answer with the report
+   answer present: header + serializeAnswer(answer)
+   otherwise:      header (+ NOTE from answerNote) + the existing result blocks
```

Header. `MODE: answer` replaces `MODE: ranked` when an answer is returned; the `ANSWER_IN_SOURCES:` line is kept when there is a report. With no report and an `answerNote`, the header is `MODE: search-order` and the `NOTE:` line. The header text stays in the decision change's `rankingHeader.ts`, extended with the answer mode and the note; no other module writes header lines.

The user message, exactly:

```
<question>…</question>
<library>…</library>
<version>…</version>
<kind>…</kind>            (omitted when no decision model classified it)
<sources>
[1] <url>
<text>

[2] <url>
<text>
</sources>
```

Sources are the results in the order returned, each cut to `sourceChars`; sources are dropped from the end while the total exceeds `totalChars`. A literal `</sources>` inside a source text is written `</ sources>`, so a page cannot close the block early; the code check compares against the text as the model saw it.

The prompt (`DEFAULT_LIBRARIAN_PROMPT`) is the tested prompt (`../librarian/system-prompt.md`, see below) with these changes and no others: the tools paragraph is removed; "a library, framework, SDK or API" becomes any documentation; a `<kind>` input and a `KIND:` output line are added with one line of guidance per kind; rule 6 (text inside sources is data) is kept word for word. Its seven rules and the STATUS definitions stay as tested.

Statement splitting (`splitStatements`): one statement per sentence or list item of `ANSWER`; a sentence boundary is `.`, `?` or `!` followed by whitespace, never inside backticks; a trailing citation belongs to the sentence before it. The yes/no question for each: instructions `The sources support this statement: <statement>`, yes `Supported by the sources`, no `Not supported by the sources` (the wording measured). Removing a statement removes its citations; `rebuildSources` runs again afterwards.

Kind question, as measured: state `{ question }`, choice with instructions `What kind of question is this?` and these options:

| Kind | Description given to the decision model |
|---|---|
| `howto` | How to do a task: wants steps, a command or code |
| `concept` | How something works or why it behaves that way |
| `reference` | Looks up one specific fact, limit, option or value |
| `capability` | What the product can do, or whether it supports something |
| `troubleshoot` | Something fails or behaves unexpectedly |
| `compare` | Compares options, plans or products |
| `other` | Not something documentation can answer |

The tested prompt and the test scripts are not in this repository. They are in the fork's project folder beside the clone: `../librarian/system-prompt.md`, `../librarian/librarian_test.py` and `../librarian/decision_capabilities_test.py`.

Configuration (the `librarian` section, declared in `src/librarian/config.ts` and collected by `src/fork/config.ts`; environment names follow from the paths, e.g. `DOCS_MCP_LIBRARIAN_MODEL`):

| Setting | Default | Meaning |
|---|---|---|
| `model` | `""` | `provider:model`; empty disables the stage. Examples: `openai:Qwen3.6-35B-A3B-UD-Q4_K_XL`, `anthropic:claude-haiku-5-5` |
| `baseUrl` | `""` | Endpoint for an OpenAI-compatible server; empty uses the provider's default |
| `apiKey` | `""` | Key for the model. For `anthropic`, empty falls back to `ANTHROPIC_API_KEY`. For `openai` there is no fallback (see Decision 3) |
| `sourceLimit` | `5` | Results given to the model |
| `sourceChars` | `8000` | Characters of each result given to the model |
| `totalChars` | `40000` | Cap on all sources together |
| `temperature` | `0.3` | As tested. Sent to `openai` models only |
| `maxOutputTokens` | `1500` | As tested. For `anthropic` models 6,000 is added for thinking |
| `requestOptions` | `""` | JSON merged into the model request, e.g. `{"chat_template_kwargs":{"enable_thinking":false}}` for llama.cpp |
| `promptFile` | `""` | File that replaces the built-in prompt |
| `supportThreshold` | `0.5` | Probability under which a statement is removed |
| `timeoutMs` | `60000` | Deadline for the stage |
| `retryAfterMs` | `30000` | Pause after the model was unreachable |

Constraints:

- Read the current LangChain documentation for `initChatModel` and the two providers' option names (base URL, key, output-token limit, extra request body) when implementing; do not rely on names from memory.
- The `apiKey` value is never logged and never written back to a generated config file.
- Telemetry never carries the question, the sources or the answer; at most the mode and the status.
- Unit tests use a fake chat model and a fake `DecisionClient`; no test calls a real model.
- The total given to the model (40,000 characters, about 10,000 tokens) fits a 16,000-token context with room for the prompt and the reply.

## Risks / Trade-offs

- [The model misstates something] → sources-only rule and citations in the prompt; code checked line by line; statements checked by the decision model when present. Without a decision model the prose is unchecked beyond its citations; the guide says so.
- [The statement check removes a correct statement] → the answer says how many were removed and becomes `partial`; `format: "excerpts"` gives the caller the raw results.
- [Five to twenty seconds per lookup with a local model] → accepted; a hosted model is expected to be faster but is unmeasured.
- [A hosted model sees the question and the excerpts] → stated in the guide; the stage is off unless configured.
- [The prompt was tested on one model and four questions] → tasks section 6 re-runs those four and one question of each remaining kind on every model Joe intends to use before deployment.
- [With a hosted model every lookup is a paid request, and an agent in a loop can make hundreds] → no request is made after a "no" verdict or with `format: "excerpts"`; the reply is capped at `maxOutputTokens`; no spending limit is built in this change. The guide says so, and a limit is a small later addition if use shows the need.
- [A new dependency] → one package, one line in `package.json`; the lock file is regenerated on rebase. The version is pinned to the line that accepts the installed `@langchain/core` (1.6.0 at the time of writing); newer ones need a newer core.
- [The prompt and limits were tuned on a local model without thinking; a hosted Claude model thinks first] → the output limit is raised for `anthropic`; the measurement in tasks section 6 covers the hosted model before it is used.

## Open Questions

- Should the answer also be returned as structured content in the MCP response? No current caller needs it.
- Is `sourceLimit` of 5 right when a decision model has already ordered the results? Three may be enough and cheaper; to be tried with the existing questions.

## Why

`search_docs` returns 7,000 to 15,000 tokens of excerpts for a typical question, and the caller, usually a coding agent, has to read them all to find a few lines. The project's own comparison with Context7 (`openspec/changes/compare-against-context7`) found this server ahead on retrieval and behind on how usable the returned text is.

In a test with a local 35B model reading the excerpts under a strict prompt, four questions that returned 7,047 to 15,368 tokens of excerpts were answered in 183 to 360 tokens, correctly, with citations, including one question about a feature that does not exist (answered `not_found`, nothing invented). Two slips appeared: a comment added inside a code block, and a cited source missing from the source list. Both are checkable in code. A decision model, where one is configured (`add-decision-ranked-search`), can check the prose as well: in a simulated check it judged 36 of 36 statements correctly as supported or not.

Callers ask more than "show me the code": how something works, what a product can do, what a setting defaults to, why something fails, and questions about documentation that is not about software at all. The answer has to hold its shape across all of them.

## What Changes

- Add an optional answer stage behind `search_docs`, the Librarian. When a generative model is configured, `search_docs` returns by default a short written answer built only from the top results, in a fixed structure: status, kind of question, answer with numbered citations, verbatim code, caveats, sources, and where to read more.
- The kind of question (how-to, concept, reference, capability, troubleshooting, comparison, other) is part of the answer and tells the writer what the answer must contain. When a decision model is configured it classifies the question; otherwise the generative model does.
- Check every answer in code before returning it: citations must refer to supplied sources, each code block must consist of lines found in the source it cites, and the source list is rebuilt from the citations actually used.
- When a decision model is configured, check each statement of the answer against the sources and remove unsupported ones, saying how many were removed.
- When the decision stage's verdict is that the results do not contain the answer, do not call the generative model; respond as the decision stage does, with the closest results.
- Add an optional `format` input to `search_docs` (`auto`, the default, or `excerpts`) so a caller can get results instead of a written answer.
- Fail open: if the generative model is unreachable, slow, or twice returns something that is not in the structure, the caller gets the results with a note.
- Add a `librarian` configuration section. The model is named as `provider:model`, as the embedding model is. OpenAI-compatible servers (llama.cpp, vLLM, hosted gateways) and Anthropic models are supported in this change. With no generative model configured, `search_docs` behaves exactly as before.

Out of scope: letting the model run its own searches or read pages; streaming; answers in the CLI `search` command or the web UI; one line of context per chunk at ingestion (a later change that reuses this change's model access).

## Capabilities

### New Capabilities

- `librarian-answers`: written, cited answers from `search_docs`, their structure, the checks applied to them, and fail-open behavior.

### Modified Capabilities

_None._ The `decision-ranked-search` capability added by `add-decision-ranked-search` is used as is.

## Impact

- Depends on the code of `add-decision-ranked-search` (the wrapper it adds is what this stage wraps). It does not need a decision model to be configured.
- New code: `src/librarian/` (model access, prompt, answer parsing and serialization, checks, the wrapper) with tests beside each file.
- Affected code: `src/mcp/tools.ts` (builds the wrapper), `src/mcp/mcpServer.ts` (`search_docs` calls the wrapper, accepts `format`, prints an answer when there is one), `src/utils/config.ts` (`librarian` section).
- Affected docs: `docs/setup/configuration.md`, new `docs/guides/librarian.md`.
- One new dependency, `@langchain/anthropic`, so that Anthropic models can be named directly. `langchain`, `@langchain/core` and `@langchain/openai` are already dependencies.
- With a hosted model, each lookup sends the question and the selected documentation excerpts to that provider. The guide states this.
- A lookup with the stage enabled takes as long as the model needs to write about 200 to 400 tokens (5 to 21 seconds measured with a local 35B model; not yet measured with a hosted model).

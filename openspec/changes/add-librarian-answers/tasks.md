## 1. Answer format and checks

- [x] 1.1 Add `src/librarian/types.ts` and `src/librarian/answerFormat.ts`; verify in `answerFormat.test.ts`: a well-formed reply parsed into every field, `none` sections, a reply missing a section or with an unknown status or kind raising `LibrarianFormatError`, and `serializeAnswer(parseAnswer(x))` keeping the section order
- [x] 1.2 Add `src/librarian/answerChecks.ts`; verify in `answerChecks.test.ts`: a citation to a missing source removed, a code block with an added line removed with a caveat, whitespace differences tolerated, `SOURCES` rebuilt from the citations used, `READ_MORE` limited to supplied URLs, `splitStatements` on sentences, list items, inline code containing a period and trailing citations

## 2. Model access and prompt

- [x] 2.1 Add `@langchain/anthropic` and `src/librarian/createLibrarianModel.ts`, after reading the current LangChain documentation for `initChatModel` and the OpenAI and Anthropic providers' options; verify in `createLibrarianModel.test.ts`, with `OPENAI_API_KEY` and `OPENAI_API_BASE` set to marker values, that an `openai` model is built with the librarian's own key and address and never the markers, that a base URL without a key gets a placeholder key, that neither is reported as not configured, and that an `anthropic` model falls back to `ANTHROPIC_API_KEY`
- [x] 2.2 Add `src/librarian/prompt.ts` with `DEFAULT_LIBRARIAN_PROMPT` (the tested prompt with the changes listed in design.md) and `buildUserMessage`; verify the message layout, the per-source and total caps, and `<kind>` omitted when absent

## 3. Answerer

- [x] 3.1 Add `src/librarian/LibrarianAnswerer.ts`; verify in `LibrarianAnswerer.test.ts` with a fake chat model and a fake `DecisionClient`: a clean answer returned, one retry after a malformed reply and `LibrarianFormatError` after a second, the kind passed in when classified and left to the model when the decision call fails, an unsupported statement removed with status `partial` and a caveat, every statement removed raising `LibrarianUnsupportedError`, the not-checked caveat when the decision call fails, and a model failure raising `LibrarianUnavailableError`

## 4. Wrapper, configuration and wiring

- [x] 4.1 Add `src/librarian/LibrarianSearchTool.ts` and `src/librarian/index.ts`; verify in `LibrarianSearchTool.test.ts`: a `null` stage and `format: "excerpts"` pass through unchanged, a `no` verdict and empty results never reaching the model, each error kind falling back to results with a note, the pause after an unavailable model, and search errors rethrown
- [x] 4.2 Add `src/librarian/config.ts` (the `librarian` section with the defaults and ranges in design.md) and list it in `src/fork/config.ts`; verify environment-variable cases and that a key supplied through the environment is not written to the generated config file
- [x] 4.3 Extend `rankingHeader.ts` with the answer mode and the note; build `librarianSearch` in `src/mcp/tools.ts`; in `src/mcp/mcpServer.ts` add `format` to `schemas.searchDocs`, call `tools.librarianSearch.execute` and print the answer when present; verify that with `librarian.model` and `decision.baseUrl` empty the `search_docs` response is identical to upstream's

## 5. Documentation

- [x] 5.1 Add the `librarian` rows to `docs/setup/configuration.md`
- [x] 5.2 Add `docs/guides/librarian.md`: what the stage does, the answer structure, local and hosted models, what is sent to a hosted model, what is and is not checked with and without a decision model

## 6. Measurement before deployment

- [ ] 6.1 Run the four questions of the earlier prompt test and one question of each remaining kind through `search_docs` on a development server against each model intended for use; record correctness by reading each answer against its sources, tokens returned and time
- [ ] 6.2 Run the 22 Neon questions with and without the decision stage and record how many answers cite the known right page

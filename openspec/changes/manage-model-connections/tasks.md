## 1. Saved settings and the startup step

- [x] 1.1 Add `src/connections/types.ts`, `fields.ts` and `SavedConnectionsFile.ts`; verify in `SavedConnectionsFile.test.ts`: a round trip, an atomic write that leaves the old file intact when interrupted, owner-only permissions where the platform supports them, a malformed file moved aside and read as empty
- [x] 1.2 Add `src/connections/applySavedConnections.ts` and the import in `src/index.ts`; verify in `applySavedConnections.test.ts` against a temporary file and a plain object standing in for the environment: saved values set only where the variable is undefined, the recorded set of names that came from the environment, `DOCS_MCP_ACCEPT_MODEL_CHANGE` set only when the accepted model matches, unconfirmed embedding settings with a recorded attempt skipped and marked rejected, nothing thrown for a missing or unreadable file
- [x] 1.3 Add `recordEmbeddingStartAttempt` and `confirmEmbeddingStart` and their two calls in `openLocal` (`src/services/backend.ts`); verify in `backend.test.ts` that a store that opens confirms the settings and a store that fails to open leaves the attempt recorded
- [x] 1.4 Add the `connections` section (`editable`, default `true`) in `src/connections/config.ts` and to `src/fork/config.ts`; verify the environment-variable case in `src/utils/config.test.ts`; add the precedence table, `connections.editable` and `DOCS_MCP_CONNECTIONS_FILE` to `docs/setup/configuration.md`

## 2. Registry

- [x] 2.1 Add `src/connections/ConnectionRegistry.ts` and `index.ts`; verify in `ConnectionRegistry.test.ts` with fake probes and a temporary file: the view's sources and editability for environment, saved and default values; a key never present in a view; a save refused for a field from the environment; the saved key dropped when the address changes without a new key; the address not editable while the key is from the environment; the three locked cases refusing save, clear and draft tests while `view` still answers
- [x] 2.2 Live swap: verify that after a decision or answer save `decisionStage()` or `answerStage()` returns a stage built from the new settings (a changed `poolSize` included), that a decision save also replaces the answer stage, that a call started before the save finishes on the old stage, and that `report` moves the state between working and failing with the time and reason
- [x] 2.3 Change `src/mcp/tools.ts` so `RankedSearchTool` and `LibrarianSearchTool` take `registry.decisionStage` and `registry.answerStage` as their sources, and have both wrappers call `registry.report`; verify with the wrappers' existing tests plus one each that a swapped stage is used by the next call and starts without a pause
- [x] 2.4 Embedding save: verify the probe runs with the submitted values and a failure raises `ConnectionTestFailedError` without writing; a different model without `confirmReindex` raises `ReindexConfirmationRequiredError`; a confirmed save writes the accepted model and reports `restart_required`

## 3. Probes

- [x] 3.1 Add `probes/embeddingProbe.ts` and `embeddingTemplates.ts`; verify in `embeddingProbe.test.ts` against a local HTTP stub: dimension and time reported, the size warning when the long text is rejected with each wording `DocumentStore.isInputSizeError` recognizes, the re-index warning on a model or dimension difference, the template suggestion for each family in the table and none for an unknown model, the changed-document-template warning
- [x] 3.2 Add `probes/decisionProbe.ts`; verify in `decisionProbe.test.ts` against a stub: a missing route, a malformed answer and a wrong-side probability each failing with their own finding; the estimate computed from the timed batch; the warning when the estimate exceeds the stage's time limit; the context warning from a `/v1/models` reply and from a `/props` reply; the info finding when neither exists
- [x] 3.3 Add `probes/answerProbe.ts`; verify in `answerProbe.test.ts` with a fake chat model: a reply passing, an error failing with the status only for an unrecognized body and with the provider's message for a recognized one, an empty reply failing with the reasoning-model finding
- [x] 3.4 Verify across all three probes that a marker string used as the key appears in no result, thrown error or captured log line

## 4. API

- [x] 4.1 Add `src/connections/trpc/router.ts` with `getModelConnections`, `saveModelConnection`, `testModelConnection` and `clearModelConnection`, merged in `src/services/appRouter.ts`; verify in `router.test.ts`: each procedure's result shape, each registry error mapped to a tRPC error with its message, no key in any response, and the locked cases
- [x] 4.2 Update `docs/infrastructure/security.md` (what the page adds to the surface without a sign-in, the key rules, `connections.editable`) and `docs/admin-ui-backlog.md` (the fork's exception)

## 5. Models page

- [x] 5.1 Add `api/connectionHooks.ts`, `pages/Models.tsx`, `pages/models/ConnectionCard.tsx` and `TestResult.tsx`, the route in `App.tsx` and the link in `Sidebar.tsx`, following `src/web/client/CONVENTIONS.md`; verify with component tests: a field from the environment rendered read-only with its label, a key field never pre-filled, the state pill for each state, findings listed by severity, the restart notice on the embedding card, the confirmation dialog before a model change, the locked banner with its reason
- [x] 5.2 Add `docs/guides/model-connections.md`: the three connections and what each adds; the presets; the variable behind every field; what each test checks and what its findings mean; setting up with a secret manager and locking the page; serving the decision model with llama.cpp and with vLLM; what needs a restart
- [x] 5.3 Warn about embedding templates of another model family: `mismatchedTemplates` in `embeddingTemplates.ts`, a `template_mismatch` warning in the embedding test, one warning in the server log when the registry is created with such a configuration; the page's template placeholders show the templates of the model in the model placeholder; `.env.example` lists the model settings and the templates per family

## 6. Check on a running server

- [ ] 6.1 In a container built from the branch with empty volumes: connect an embedding server, a decision server and an answer model from the page only; restart the container; confirm all three are still connected and `search_docs` returns a written answer
- [ ] 6.2 In the same container: save an embedding address that does not answer by editing `connections.json` directly, restart, and confirm the server comes up on the second start with the settings marked rejected
- [x] 6.3 Start with every setting supplied through the environment and confirm every field is read-only; start with `DOCS_MCP_CONNECTIONS_EDITABLE=false` and confirm saves are refused
- [x] 6.4 Run the decision test against vLLM and record its estimate next to the measured time of a real lookup (2026-11-19: estimate 1.7 s for a pool of 50, measured median 1.23 s; the llama.cpp half was dropped, the decision model is served by vLLM only)

## Context

How settings reach the server today (`src/utils/config.ts`): defaults, then `config.yaml` in the configuration directory, then environment variables, then command-line options. The loader rewrites `config.yaml` on every start. The configuration is read once and is immutable for the life of the process. In the Docker image the configuration directory is `/config/docs-mcp-server` on its own volume, next to `/data`.

How each model is reached:

| Model | Client | Where its address and key come from |
|---|---|---|
| Embedding | LangChain embedding classes, built in upstream's `EmbeddingFactory` at start | `DOCS_MCP_EMBEDDING_MODEL`, and for the `openai` provider `OPENAI_API_BASE` and `OPENAI_API_KEY`, read straight from the environment |
| Decision | The fork's own client over `POST /v1/systemone` | `decision.*` |
| Answer | LangChain chat model from `initChatModel` | `librarian.*` |

Facts that shape the design:

- The web UI and `/api` have no sign-in; upstream relies on a reverse proxy or a private network (`docs/infrastructure/security.md`). Anyone who reaches the UI can already start crawls and remove libraries.
- Upstream lists "editing settings from the UI" under decided against (`docs/admin-ui-backlog.md`), and `Settings.tsx` is a read-only view. This page stays in the fork.
- A changed embedding model stops a non-interactive start (`EmbeddingModelChangedError`) unless `DOCS_MCP_ACCEPT_MODEL_CHANGE` is set. A new model whose server cannot be reached stops it too, because the dimension is probed at start.
- With a separate worker, the worker holds the embedding settings and coordinators hold nothing.

## Goals / Non-Goals

**Goals:**

- A person can connect all three models from the browser, see that each works, and find the settings still there after a restart.
- A deployment that injects settings through the environment is unaffected and can lock the page.
- A bad save can never leave the server unable to start.
- Differences between setups (vLLM or llama.cpp, a dedicated card or none, local or hosted) surface as findings in a test, before a crawl or a lookup goes wrong.
- A handful of inserted lines in upstream server and UI files (listed in Program Design); everything else fork-owned.

**Non-Goals:**

- Authentication for the web UI.
- Applying an embedding change without a restart.
- Editing settings other than the three connections.
- Encrypting the saved file.

## Decisions

### Decision 1: Saved settings live in their own file

`connections.json` in the configuration directory (`DOCS_MCP_CONNECTIONS_FILE` overrides the path), written atomically with owner-only permissions where the platform supports them.

Not `config.yaml`: the loader rewrites it, people paste it into bug reports, and a file named with `--config` is treated as read-only. Not the database: keys would travel with every copy of `documents.db`, coordinators have no database, and a new table needs a numbered migration that can collide with upstream's.

### Decision 2: Saved settings are applied as environment defaults at start

Before the configuration is loaded, a startup step reads `connections.json` and sets the environment variable of each saved setting that the environment does not already define. Everything downstream, including upstream's `EmbeddingFactory`, then reads them the way it reads any environment variable. This is what `dotenv` already does for `.env`, one import earlier. Only the server's entry point runs the step; a tool that opens a store on its own (the search evaluation scripts) reads the environment alone. A saved value that is empty is not applied.

Resulting precedence: command line, environment (including `.env`), saved in the app, `config.yaml`, defaults. A setting is "from the environment" when its variable was defined before the step ran; the step records that set of names for the registry.

Alternative considered: a new layer inside `loadConfig`. It would put fork logic in the busiest upstream function and still not reach the embedding address and key, which are not configuration settings.

### Decision 3: A registry holds the live decision and answer models

`ConnectionRegistry` computes the effective settings of the decision and answer connections and builds their stages (`DecisionStage`, `AnswerStage`: the client and every setting that goes with it). The two search wrappers already ask a function for their stage on every call; the registry becomes that function. A save builds a new stage and swaps it; calls in flight finish on the old one. Saving the decision connection also rebuilds the answer stage, which uses the decision client for its checks. A wrapper's pause after a failure belongs to the stage object, so a new stage starts without a pause. Each wrapper takes an optional callback that it calls with the outcome of a lookup (ranked or fell back; answered or failed); the registry's `report` is that callback, so the wrappers do not depend on the registry.

Effective value of a field after a save: the environment's value when the field comes from the environment, else the saved value, else the default. A value that exists only in `config.yaml` is shadowed by a saved one and returns at the next restart after the saved one is cleared.

### Decision 4: Embedding changes wait for a restart, behind three guards

The embedding client, the vector table and the stored model identity are created inside upstream's store at start. Re-creating them live would mean calling into upstream internals that change between releases. So a saved embedding change is applied at the next start, and three guards keep that safe:

1. Save runs the embedding test with exactly the submitted values and refuses on failure.
2. A model different from the stored one needs `confirmReindex`. The acceptance is stored with the model it was given for; at the next start the startup step sets `DOCS_MCP_ACCEPT_MODEL_CHANGE` only if the configured model still matches.
3. Newly saved embedding settings are unconfirmed until a store has opened with them. An attempt is recorded just before the store opens and the settings are confirmed just after. If the startup step finds unconfirmed settings with an attempt already recorded, the previous start failed with them: it marks them rejected in the file (with the time and the reason) and falls back. The file keeps the embedding settings the server last started with: a save over confirmed settings copies them to `previous`, and a successful start removes the copy. On a rejection the `previous` settings become the saved ones again and are applied in the same start, so the server comes up on the settings its index was built with. With no `previous` the rejected settings are skipped until they are saved again. A container's restart policy therefore brings the server back on its own after one failed start. Commands that never open a store (`--help`, `config`) record no attempt.

Removing saved embedding settings follows the same rule that a restart must not fail. Removing a pending change discards it and restores `previous`. Settings the server is running on cannot be removed in the app; they can be once the environment supplies the same settings and the server has restarted, because the saved ones are then no longer in use.

Alternative considered: a "restart now" button. Exiting the process restarts a container with a restart policy and kills a server started from a terminal; it also interrupts crawls. The page states that a restart is needed and what it interrupts.

### Decision 5: Keys are bound to an address

Four rules: keys are never returned; a saved key is dropped when the connection's address changes without a new key; when the key comes from the environment the address cannot be edited in the app; a test of unsaved values that names a different address without a key runs with no key at all. Together they stop someone who reaches the unprotected UI from pointing an existing key at a server of their own. They do not stop that person from replacing a model with theirs; the operator's switch (`connections.editable`) and the reverse proxy do.

### Decision 6: Tests report findings, not raw responses

A test returns a pass or fail, timings and findings. Model addresses are legitimately private (loopback, Tailscale), so the scraper's network policy cannot be applied to them; instead a failed test returns the status code and, only when the body has one of two known error shapes (`{ error: { message } }`, or vLLM's `{ object: "error", message }`), that message cut to 300 characters. A test cannot be used to read an arbitrary internal page.

### Decision 7: One client per connection kind, no gateway

Embedding and answer models go through LangChain, which the server already uses; the decision model through the fork's client, because no framework models a server that returns label probabilities. The page offers presets ("OpenAI", "Anthropic", "Local or other OpenAI-compatible server") that fill in `provider:model` and show the fields that apply. Anything that speaks the OpenAI API, including a gateway such as LiteLLM or OpenRouter, connects through the compatible preset. The server does not embed a gateway of its own.

### Decision 8: A new page, not an edit of Settings

`Models.tsx` and its components are new files; `App.tsx` gains a route and `Sidebar.tsx` a link. `Settings.tsx` stays identical to upstream's.

## Program Design

```
src/
  connections/                         # fork-owned
+   types.ts                           # kinds, field views, states, probe results, the errors
+   fields.ts                          # the field table below, as data
+   SavedConnectionsFile.ts            # load(), write(); atomic; version 1
+   applySavedConnections.ts           # the step's function, the two start-guard functions, what the step did
+   startup.ts                         # runs the step on process.env; imported by src/index.ts only
+   ConnectionRegistry.ts              # effective settings, live clients, status, save/test/clear
+   embeddingTemplates.ts              # suggestTemplates(model)
+   probes/
+     embeddingProbe.ts
+     decisionProbe.ts
+     answerProbe.ts
+     probeSupport.ts                  # the two error shapes, a fetch that keeps only status and provider message
+   trpc/router.ts                     # the four procedures
+   config.ts                          # `connections` section: editable
+   index.ts                           # getConnectionRegistry()
+   *.test.ts                          # beside each file
  fork/
~   config.ts                          # adds the `connections` section to the fork's sections
~ index.ts                             # import "./connections/startup" directly after "dotenv/config"
  decision/
~   SystemOneClient.ts                 # optional fetch in its settings, for the probe
~   types.ts                           # DecisionUnavailableError carries a reason and the HTTP status
~   DecisionRanker.ts                  # exports its question texts, for the probe
  services/
~   appRouter.ts                       # merges the connections router's procedures; error formatter that carries a failed test's result
  app/
~   AppServer.ts                       # creates the process's registry
~   backend.ts                         # openLocal: recordEmbeddingStartAttempt() before docService.initialize(), confirmEmbeddingStart() after
  mcp/
~   tools.ts                           # the two wrappers get registry.decisionStage and registry.answerStage as their sources
  web/client/
+   pages/Models.tsx
+   pages/models/ConnectionCard.tsx
+   pages/models/TestResult.tsx
+   api/connectionHooks.ts             # hooks for the four procedures; hooks.ts is not edited
~   App.tsx                            # one <Route path="models">
~   components/Sidebar.tsx             # one <NavLink to="/models">
docs/
  guides/
+   model-connections.md
  setup/
~   configuration.md                   # precedence, `connections.editable`, DOCS_MCP_CONNECTIONS_FILE
  infrastructure/
~   security.md                        # what the page adds to the surface without a sign-in
~ admin-ui-backlog.md                  # the fork's exception to "editing settings from the UI"
```

The field table (`fields.ts`). "Variable" is what the startup step sets and what marks a field as coming from the environment.

| Kind | Field | Variable | Key | Applies |
|---|---|---|---|---|
| embedding | `model` | `DOCS_MCP_EMBEDDING_MODEL`; `DOCS_MCP_APP_EMBEDDING_MODEL` also marks it as from the environment | | restart |
| embedding | `baseUrl` | `OPENAI_API_BASE` | | restart |
| embedding | `apiKey` | `OPENAI_API_KEY` | yes | restart |
| embedding | `queryTemplate` | `DOCS_MCP_EMBEDDINGS_QUERY_TEMPLATE` | | restart |
| embedding | `documentTemplate` | `DOCS_MCP_EMBEDDINGS_DOCUMENT_TEMPLATE` | | restart |
| decision | `baseUrl` | `DOCS_MCP_DECISION_BASE_URL` | | save |
| decision | `apiKey` | `DOCS_MCP_DECISION_API_KEY` | yes | save |
| decision | `poolSize` | `DOCS_MCP_DECISION_POOL_SIZE` | | save |
| answer | `model` | `DOCS_MCP_LIBRARIAN_MODEL` | | save |
| answer | `baseUrl` | `DOCS_MCP_LIBRARIAN_BASE_URL` | | save |
| answer | `apiKey` | `DOCS_MCP_LIBRARIAN_API_KEY`; for an `anthropic` model also `ANTHROPIC_API_KEY` | yes | save |
| answer | `requestOptions` | `DOCS_MCP_LIBRARIAN_REQUEST_OPTIONS` | | save |

The embedding card is editable only when the configured provider is `openai` or none; with `vertex`, `gemini`, `aws` or `microsoft` it shows the model and status and says the provider is configured through the environment.

Types and signatures:

```ts
// types.ts
export type ConnectionKind = "embedding" | "decision" | "answer";
export type FieldSource = "environment" | "saved" | "default";
export type ConnectionState =
  | "not_configured" | "working" | "failing" | "unchecked" | "restart_required" | "rejected_at_start";

export interface ConnectionFieldView {
  name: string;
  isKey: boolean;
  value?: string;            // never present when isKey
  isSet: boolean;
  source: FieldSource;
  editable: boolean;
}
export interface ConnectionView {
  kind: ConnectionKind;
  fields: ConnectionFieldView[];
  appliesOn: "save" | "restart";
  state: ConnectionState;
  lastCheckedAt?: string;    // ISO time
  lastError?: string;
}
export interface ConnectionsView {
  editable: boolean;
  lockedBecause?: "read_only" | "disabled" | "remote_worker";
  connections: ConnectionView[];
}
export interface ProbeFinding {
  level: "info" | "warning" | "error"; code: string; message: string;
  values?: Record<string, string>;   // field values the page can fill in with one click; never a key
}
export interface ProbeResult { ok: boolean; elapsedMs: number; findings: ProbeFinding[] }

// ConnectionRegistry.ts
export class ConnectionRegistry {
  view(): ConnectionsView;
  test(kind: ConnectionKind, draft?: Record<string, string>): Promise<ProbeResult>;
  save(kind: ConnectionKind, values: Record<string, string>, options?: { confirmReindex?: boolean }): Promise<ConnectionsView>;
  clear(kind: ConnectionKind): Promise<ConnectionsView>;
  decisionStage(): DecisionStage | null;    // source for RankedSearchTool
  answerStage(): AnswerStage | null;        // source for LibrarianSearchTool
  report(kind: ConnectionKind, outcome: StageOutcome, stage?: object): void;  // ignored when `stage` is no longer the current one
  refresh(): Promise<void>;                 // re-read the file and the store's embedding info before a view
}

// index.ts
export function getConnectionRegistry(config: AppConfig, deps: RegistryDeps): ConnectionRegistry; // one per process
export function getConnectionRegistry(): ConnectionRegistry | undefined;                           // the existing one, for the API

// applySavedConnections.ts
export function applySavedConnections(env: NodeJS.ProcessEnv, filePath: string): AppliedConnections;
export interface AppliedConnections { fromEnvironment: Set<string>; applied: Set<string>; embeddingRejected?: string }
export function getAppliedConnections(): AppliedConnections | undefined;  // what the step did in this process
export function recordEmbeddingStartAttempt(): void;   // no-op unless unconfirmed saved embedding settings were applied
export function confirmEmbeddingStart(): void;         // no-op unless an attempt was recorded in this process
```

Error contract. `test` never throws for a connection problem; it returns `ok: false` with findings. `save` and `clear` throw `ConnectionsLockedError` (page not editable; carries the reason), `ConnectionValidationError` (unknown field, a field that comes from the environment, a malformed value; names the field), `ConnectionTestFailedError` (embedding only; carries the `ProbeResult`), and `ReindexConfirmationRequiredError` (carries the stored and the new model). The router maps them to tRPC errors with the message intact. `applySavedConnections` never throws: an unreadable or malformed file is logged as a warning, moved aside as `connections.json.invalid-<time>`, and treated as empty.

`connections.json`:

```json
{
  "version": 1,
  "embedding": { "model": "openai:embeddinggemma-2", "baseUrl": "…", "apiKey": "…",
                 "queryTemplate": "…", "documentTemplate": "…",
                 "start": { "confirmed": false, "attempts": 1, "acceptedModel": "openai:embeddinggemma-2",
                            "rejected": { "at": "…", "reason": "…" } },
                 "previous": { "model": "…", "baseUrl": "…", "apiKey": "…" } },
  "decision":  { "baseUrl": "…", "apiKey": "", "poolSize": "50" },
  "answer":    { "model": "anthropic:claude-haiku-5-5", "apiKey": "…" }
}
```

Start, and a save of each kind:

```
process start
  import "dotenv/config"
+ applySavedConnections(process.env, file)
+   record names already defined                   # these are "from the environment"
+   embedding.start unconfirmed and attempts >= 1  -> mark rejected; restore `previous` if there is one, else skip; write file
+   set each saved field's variable if undefined
+   acceptedModel == configured model              -> DOCS_MCP_ACCEPT_MODEL_CHANGE=true (if undefined)
  sanitizeEnvironment(); runCli() -> loadConfig()
  openBackend() -> openLocal()
+   recordEmbeddingStartAttempt()                  # attempts = 1, written before the store opens
    docService.initialize()                        # may exit the process: bad address, changed model
+   confirmEmbeddingStart()                        # confirmed = true, attempts = 0, acceptedModel cleared

save(decision | answer)
+   locked?                                        -> ConnectionsLockedError
+   validate fields; drop the saved key if baseUrl changed and no key given
+   write file
+   rebuild the client from environment-locked values + saved values + config
+   swap; state = unchecked

save(embedding)
+   locked? validate (as above)
+   embeddingProbe(values)                         -> ConnectionTestFailedError on failure
+   model differs from the stored one, no confirmReindex -> ReindexConfirmationRequiredError
+   keep the confirmed settings as `previous`; write file with start = { confirmed: false, attempts: 0, acceptedModel? }
+   state = restart_required

search_docs
    RankedSearchTool.execute
+     stage = registry.decisionStage()             # null -> pass through, as today
+     on fall-back to search order                 -> registry.report("decision", { ok: false, reason })
+     on a ranked result                           -> registry.report("decision", { ok: true })
    LibrarianSearchTool.execute                    # same pattern with registry.answerStage() and "answer"
```

What each probe does:

- **Embedding.** The client is built as upstream builds it for `openai`, with the submitted address and key passed explicitly so nothing from the environment is used, and without retries. A missing key fails the test, because upstream refuses to start without one. Embed one short text; report the dimension and time. Embed one text of `splitter.maxChunkSize` characters wrapped in the document template; a size error is a warning that names the size and says to raise the server's batch or context size or lower the chunk size. Compare `provider:model` and the dimension with `docService.getEmbeddingConfigInfo()`; a difference is a warning that saving will need re-indexing. If both templates are empty and `suggestTemplates(model)` knows the family, an info finding gives the two templates. If the document template differs from the one in use, a warning says existing libraries keep vectors made with the old one until they are re-indexed.
- **Decision.** One yes/no question with an obvious answer over a one-sentence state; fail if the route is missing, the answer has the wrong shape or the probability is on the wrong side. Then a batch of first-cut-sized requests in parallel, timed: eight, or `maxConcurrency` when that is smaller. The estimate for a lookup is `ceil(poolSize / batch size)` times that plus one pick-sized request (no first-cut rounds when `poolSize` is not above `keep`, as in the stage), reported in seconds, with a warning when it exceeds `decision.timeoutMs`. If the server reports its context length (`/v1/models` `max_model_len`, or llama.cpp's `/props`), warn when `keep` times `excerptChars` characters cannot fit, counting three characters per token; if it reports none, say so as info.
- **Answer.** One short prompt asking for a one-word reply with a small output limit; fail on an error or an empty reply. An empty reply from a local model carries a finding that a reasoning model may be spending the output on thinking, with the `requestOptions` example for llama.cpp.

Template suggestions (`embeddingTemplates.ts`), matched on the model name, case-insensitive. Verify each against the model's card when implementing; only EmbeddingGemma's are measured here (12 of 12 right pages first with templates, 9 of 12 without).

| Name contains | Query template | Document template |
|---|---|---|
| `embeddinggemma` | `task: search result \| query: {text}` | `title: none \| text: {text}` |
| `nomic-embed` (not `nomic-embed-code`, which takes a different query prefix and no document prefix) | `search_query: {text}` | `search_document: {text}` |
| `e5` (not `instruct`) | `query: {text}` | `passage: {text}` |

Templates that are set but belong to another family are the costlier mistake: search still works, only worse, and nothing fails. For a recognized family, `mismatchedTemplates(spec, templates)` returns the family's templates when at least one template is set and either differs from the family's. The embedding test then carries a `template_mismatch` warning with the expected templates as `values`, and the process logs one warning when it creates its registry with such a configuration, so a mistake in an environment file shows in the server log without anyone opening the page. Outside a terminal the logger's default level hides warnings, so a container shows the line only with `LOG_LEVEL` at `WARN` or lower; the test on the page is the check that always shows. Both templates empty is the suggestion case above, not a mismatch.

Constraints:

- `applySavedConnections` runs before any configuration exists; it uses `envPaths` for the directory, as `config.ts` does, and imports nothing that loads the configuration. Its warnings go through the logger, whose default level outside a terminal hides them; the page shows the same facts (settings rejected at start).
- The wordings that identify an input-size error are copied from upstream's `DocumentStore.isInputSizeError`, which is private; a change there needs the same change in the embedding probe.
- Key values never enter a log line, an error message, a tRPC response or telemetry. Tests assert this by saving a marker string as a key and searching every response and captured log for it.
- The decision probe's requests use the same question wording and sizes as the stage, so its estimate is the stage's cost.
- The registry is created once per process. Unit tests build their own instance; nothing reads a module-level singleton except `getConnectionRegistry`.
- In a process with a remote worker the registry still serves `view()` and the live decision and answer clients from the environment; only save, clear and draft tests are locked.
- The web client follows `src/web/client/CONVENTIONS.md`.

## Risks / Trade-offs

- [Anyone who reaches the UI can change which models the server uses] → the same people can already crawl and delete; keys cannot be read or redirected (Decision 5); `connections.editable=false` locks the page; the security guide says to keep the UI behind a sign-in.
- [Keys are stored unencrypted in the configuration directory] → the same exposure as `.env` or a compose file; owner-only permissions; a secret manager through the environment is the supported way to avoid it.
- [An embedding change needs a restart] → stated on the card; guarded so that a restart cannot fail twice (Decision 4).
- [Setting environment defaults from a file is indirect] → the page shows the source of every value; the guide lists the variable behind each field.
- [A report from a lookup still running on replaced settings] → outcomes carry the stage that produced them, and the registry ignores those of a replaced stage.
- [A worker process serves the same API] → only the embedding connection has an effect there; the security guide says so.
- [A start interrupted for another reason (the container is stopped while the store opens) also marks new embedding settings rejected] → the settings are kept, the page says they were rejected, and saving them again retries them.
- [The decision estimate is taken on an idle server] → reported as an estimate; real failures and their reasons show in the connection's status.
- [Upstream reworks embedding client creation (`define-embedding-provider-registry`)] → this change depends only on the variable names, not on the factory's code; if upstream renames them the field table changes.
- [Upstream changes `App.tsx` or `Sidebar.tsx`] → one inserted line each.

## Migration Plan

No data migration. An installation that sets everything through the environment sees a new page with every field read-only. Removing the feature means deleting `connections.json`; nothing else stores state.

## Why

The server can use up to three models: one for embeddings, one decision model and one that writes answers. Today each is set through environment variables or a config file, which is too much for many people, and nothing in the app shows whether a model is reachable. A wrong address or key shows up only as worse search results, because every model stage fails open.

Setups also differ. One person runs vLLM on a dedicated card, another llama.cpp, another a hosted model with an API key, and the same settings do not suit all of them. The first symptom of a mismatch is usually a failed crawl or a slow lookup.

## What Changes

- Add a **Models** page to the web UI with one card per connection: embedding model, decision model, answer model. Each card shows where every setting comes from, whether the connection works, and when it last failed and why.
- Settings saved on the page persist across restarts and upgrades in a file in the server's configuration directory, separate from `config.yaml` and from the document database.
- A setting supplied by the environment or the command line always wins and shows as read-only on the page. Deployments that manage keys with a secret manager (Infisical, Coolify, Docker) keep working unchanged and can turn editing off.
- Decision and answer model changes take effect on the next `search_docs` call. Embedding model changes take effect at the next start, because the index is tied to the model.
- Each card has a **Test** that runs real requests and reports findings in plain language: the embedding server rejects the largest chunk the splitter produces; the decision server would add about N seconds per lookup at the current pool size; the answer model returned an empty reply.
- Keys are write-only. No API returns them and no log line contains them. A saved key is dropped when the address it was saved for changes.
- Safeguards for the embedding connection: it is saved only after a passing test; a model different from the one the index was built with needs an explicit confirmation; if the server fails to start with newly saved embedding settings, the next start ignores them and says so on the page.
- The page suggests the query and document templates for embedding model families that need them.

Out of scope: a sign-in for the web UI (it stays behind a reverse proxy or on a private network, as today); editing other settings from the UI; embedding providers other than OpenAI-compatible ones on the page (Vertex, Gemini, Bedrock and Azure stay environment-only and show as read-only); deployments with a separate worker, where the page is read-only.

## Capabilities

### New Capabilities

- `model-connections`: viewing, saving, testing and monitoring the embedding, decision and answer model connections, with the precedence between the environment and saved settings and the handling of keys.

### Modified Capabilities

_None._ The stages added by `add-decision-ranked-search` and `add-librarian-answers` keep their requirements; they read their connection from this capability instead of from a startup snapshot.

## Impact

- New code: `src/connections/` (saved-settings file, startup overlay, registry, probes, API router) and `src/web/client/pages/Models.tsx` with its components, all fork-owned.
- Affected code: `src/index.ts` (one import), `src/services/appRouter.ts` (router merged), `src/services/backend.ts` (two calls around the store opening), `src/mcp/tools.ts` (the two stages take their model from the registry), `src/web/client/App.tsx` and `components/Sidebar.tsx` (one route, one link), `src/fork/config.ts` (the `connections` section).
- Affected docs: new `docs/guides/model-connections.md`; `docs/setup/configuration.md`; `docs/infrastructure/security.md` (what the page adds to the unprotected surface); `docs/admin-ui-backlog.md` (upstream lists settings editing as decided against; the fork's exception is recorded).
- Depends on the code of `add-decision-ranked-search` and `add-librarian-answers`.
- No dependency changes. No database migration.
- Upstream decided against editing settings from the UI, so this page will not be offered upstream; it is kept in fork-owned files so a rebase touches only a few inserted lines in upstream UI and server files.

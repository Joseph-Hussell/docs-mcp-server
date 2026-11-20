## Why

`search_docs` needs the caller to name the library, with the exact name the index uses. A coding agent often knows the product ("Supabase") but not which indexed library holds the page (`supabase` or `supabase-js`), and a wrong guess returns the wrong pages or an error. When the agent has no idea which libraries are indexed, it first has to call `list_libraries` and choose by name alone.

A decision model picks the library from the question. Measured on 2026-11-19 against 123 library names with 14 questions that name a product: 13 right, the one miss a sibling of the right library (`neon-serverless` for `neon`), confidence 0.86 or more for every right pick. For three questions that name no product the confidence was 0.39 to 0.65 with names alone. Searching the picked library together with its siblings covers the misses.

## What Changes

- `library` becomes optional in `search_docs`. When it is omitted and a decision model is configured, the server picks the library from the question and says in the response which one it picked and how sure it was.
- When the pick is not sure enough, or no decision model is configured, the response says that no library was chosen and lists indexed libraries that may fit, instead of guessing.
- Libraries get a one-line description and a family. The description defaults to the title of the library's root page; the family defaults to a rule (same site, same first word of the name). Both can be set, and are kept in a file beside the saved model connections.
- With a decision model, a search also covers the other libraries of the family (the caller's `supabase` together with `supabase-js`), and the decision model ranks the results of all of them together. The response names the libraries also searched.
- Add a `describe_library` tool to view and set a library's description and family.
- Add a `libraries` configuration section.

Out of scope: descriptions written by the answer model; a page in the web UI for descriptions; choosing more than one unrelated library for one question. With no decision model and a named library, `search_docs` behaves and responds exactly as before.

## Capabilities

### New Capabilities

- `library-resolution`: choosing the library for a `search_docs` query, the answer when none is chosen, library descriptions and families, searching a family together, and the `describe_library` tool.

### Modified Capabilities

_None._ The `search` capability's handling of a named library is unchanged.

## Impact

- New code: `src/libraries/` (catalog file, library list with descriptions and families, resolver, the wrapper around the answer stage, the `describe_library` tool, the `libraries` section) with tests beside each file.
- Affected code: `src/decision/RankedSearchTool.ts` (searches the sibling libraries for the pool), `src/decision/rankingHeader.ts` (two header lines), `src/mcp/tools.ts` (builds the wrapper and the tool), `src/mcp/mcpServer.ts` (`library` optional, the no-library response, registers `describe_library`), `src/fork/config.ts`.
- Affected docs: `docs/setup/configuration.md`, new `docs/guides/library-resolution.md`.
- No dependency changes, no database migration.
- A search without `library` makes one to a few more requests to the decision model (measured 80 to 160 ms). A search of a family grades more results.

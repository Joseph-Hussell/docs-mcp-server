## Context

`search_docs` (`src/mcp/mcpServer.ts`) calls `SearchTool.execute`, which resolves the library and version and calls `searchStore`; the handler prints each result as a `Result <n>: <url>` block. The order is hybrid search's. Nothing downstream judges the results.

A decision model is a small model that reads a record and answers typed questions about it with a probability for every option. Measured on 22 Neon questions with H2O-Lightning-4B (vLLM, FP8, 16,384-token context, RTX 4070):

| Pool | Method | Right page first | In top 3 | Median added time |
|---|---|---|---|---|
| 10 | search order | 13 | 17 | none |
| 10 | read all together | 16 | 20 | 0.72 s |
| 50 | search order | 12 | 16 | none |
| 50 | grade each alone | 10 | 18 | 2.51 s |
| 50 | read all together (input shortened to fit) | 16 | 21 | 3.98 s |
| 50 | grade each alone, then read the best 8 together | 16 to 18 | 20 to 22 | 2.1 to 3.8 s |

The tests de-duplicated results by page and ran outside the server. The numbers justify the shape, not the defaults: 22 questions cannot separate the last three rows.

## Goals / Non-Goals

**Goals:**

- Put the result that answers the question first, and say whether any result answers it.
- Keep `search_docs` the single entry point; the caller does not choose a mode.
- Change nothing for an installation without a decision model.
- Keep the fork's footprint in upstream files to a few inserted lines.
- Be able to swap the decision model without touching the pipeline.

**Non-Goals:**

- Choosing or widening the library, checks at ingestion, written answers, keyword fallback: separate changes.
- Changing hybrid search, result assembly or what a result contains.
- Ranking in the CLI `search` command or the web UI.

## Decisions

### Decision 1: A typed-question interface with one adapter

The pipeline talks to a `DecisionClient` that takes a state and named questions of three types (choice, yes/no, score) and returns probabilities. The first adapter speaks `POST /v1/systemone`, the route served by H2O-Lightning's shim in front of vLLM and by llama.cpp from build 11773. It uses the platform `fetch`: LangChain has no abstraction for a model that returns label probabilities, and going through a chat model would mean reading log-probabilities by hand and losing the server's calibration.

Alternative considered: constrain a generative model to one-token answers. It works with any chat endpoint but is uncalibrated and several times slower; it can be a later adapter behind the same interface.

### Decision 2: Two steps, grade then pick

First cut: one request per candidate with a four-level score question, several in flight. Pick: one request holding the best `keep` candidates with a choice question (which source answers best) and a yes/no question (is the answer in the sources). When there are no more candidates than `keep`, the first cut is skipped.

Grading alone ordered a pool of 50 worse than search order did (10 against 12 first). Reading the whole pool together needs a context most cards cannot hold next to an embedding model and took about twice as long for no better order. Two steps keep the largest request at `keep` results, which fits a 16,000-token context, and the pick request carries the verdict for free.

### Decision 3: Wrap `SearchTool`, do not change it

`RankedSearchTool` holds the existing `SearchTool` and calls it with a larger limit. Validation, library and version resolution and their errors stay where they are and reach the caller unchanged. The MCP handler calls the wrapper; the CLI and web router keep calling `SearchTool`.

Alternative considered: ranking inside `searchStore`. It would reach every caller at once, but it puts network calls to a second model inside the store and makes the stage hard to drop when rebasing.

### Decision 4: Candidates are results as returned

A page can appear in several results (distant chunk groups, see the `search` spec). Each result is a candidate; the stage does not merge or drop them, so a `limit` of 5 can return two results from one page as it can today.

### Decision 5: A "no" verdict keeps the results

The verdict was wrong for one of 22 answerable questions (0.28 with the right page first). Returning nothing on a wrong "no" is the costliest outcome for a coding agent, so the results stay and the header warns.

### Decision 6: Fail open, with a pause after a failure

Any failure of the stage degrades to search order with a note. After a failure the wrapper skips the stage until `retryAfterMs` has passed, so a dead model server costs one timeout, not one per lookup.

### Decision 7: Header only when the stage is configured

With `decision.baseUrl` empty, or `ranking: "off"`, the response is upstream's. This keeps existing callers and the shareable basic setup unchanged and makes the stage's effect measurable by switching one input.

### Decision 8: The wrapper asks for its stage on every call

`RankedSearchTool` takes a function that returns the current decision stage, or `null` when no decision model is configured, instead of a ranker and settings fixed at construction. A stage bundles everything that depends on the connection: the client, the ranker built on it, and the wrapper's own settings (pool size, verdict threshold, deadline, pause). In this change the function returns one stage built from the startup configuration. `manage-model-connections` later supplies a function whose stage is replaced when the connection is edited in the app, so every setting of the stage, `poolSize` included, changes without a restart and without a change to this wrapper. The pause after a failure belongs to the stage object, so a replaced stage starts without one.

### Decision 9: The fork's settings are declared in fork-owned files

`src/utils/config.ts` is upstream's busiest file and every fork feature adds settings. Each fork feature declares its section (defaults and schema) in its own directory; `src/fork/config.ts` collects them; `config.ts` spreads the collection into `DEFAULT_CONFIG` and into the schema. That is two inserted lines in `config.ts` for all fork sections, present and future. Environment names still follow from the paths, because they are derived from `DEFAULT_CONFIG`.

## Program Design

```
src/
  decision/                       # fork-owned; nothing here is imported by upstream code except via mcp/
+   config.ts                     # the `decision` section: defaults and schema
+   types.ts                      # DecisionQuestion, DecisionAnswer, DecisionClient, the two errors
+   SystemOneClient.ts            # DecisionClient over POST {baseUrl}/v1/systemone
+   SystemOneClient.test.ts
+   DecisionRanker.ts             # first cut, pick, verdict
+   DecisionRanker.test.ts
+   RankedSearchTool.ts           # wraps SearchTool; ranking on/off, fail-open, pause after failure
+   RankedSearchTool.test.ts
+   rankingHeader.ts              # RankingReport -> header text
+   rankingHeader.test.ts
+   index.ts                      # createRankedSearch(search, getStage), createDecisionStage(config)
  fork/
+   config.ts                     # FORK_DEFAULT_CONFIG and forkConfigShape: every fork section, collected
  mcp/
~   tools.ts                      # McpServerTools gains rankedSearch, built by createRankedSearch
~   mcpServer.ts                  # search_docs: `ranking` in schemas.searchDocs, call tools.rankedSearch, prepend header
  utils/
~   config.ts                     # two spreads: FORK_DEFAULT_CONFIG into DEFAULT_CONFIG, forkConfigShape into the schema
docs/
  setup/
~   configuration.md              # the `decision` rows
  guides/
+   decision-model.md             # what it does, how to serve a model, what the header means
```

Types and signatures (`src/decision/types.ts`):

```ts
export type DecisionQuestion =
  | { type: "choice"; instructions: string; options: Record<string, string> } // key -> description
  | { type: "yesno"; instructions: string; yes: string; no: string }
  | { type: "score"; instructions: string; levels: string[] };                // lowest first

export type DecisionAnswer =
  | { type: "choice"; choice: string; probabilities: Record<string, number> }
  | { type: "yesno"; probability: number }                                    // probability of yes
  | { type: "score"; score: number; probabilities: number[] };                // expected level, 0-based

export interface DecisionClient {
  decide<K extends string>(
    state: unknown,
    questions: Record<K, DecisionQuestion>,
    signal?: AbortSignal,
  ): Promise<Record<K, DecisionAnswer>>;
}
```

`decide` throws `DecisionUnavailableError` (connection failure, abort, non-2xx status) or `DecisionResponseError` (a question missing from the answers, an answer of the wrong type, a choice outside the options). It never returns a partial record.

```ts
// DecisionRanker.ts
export interface RankOutcome {
  ordered: StoreSearchResult[];   // every candidate, best first
  answerProbability: number;
}
export class DecisionRanker {
  constructor(client: DecisionClient, settings: RankerSettings);
  rank(query: string, candidates: StoreSearchResult[], signal?: AbortSignal): Promise<RankOutcome>;
}

// RankedSearchTool.ts
export interface RankingReport {
  mode: "ranked" | "search-order";
  verdict?: "yes" | "no";         // present when mode is "ranked"
  answerProbability?: number;
  note?: string;                  // present when mode is "search-order"
}
export interface RankedSearchSettings { poolSize: number; answerThreshold: number; timeoutMs: number; retryAfterMs: number }
export interface DecisionStage {
  client: DecisionClient;         // also used by later stages (answer checks)
  ranker: DecisionRanker;         // built on `client` with keep, firstCutChars, excerptChars, maxConcurrency
  settings: RankedSearchSettings;
}
export type StageOutcome = { ok: true } | { ok: false; reason: string };  // reported after a ranked result or a fall-back
export interface RankedSearchOptions extends SearchToolOptions { ranking?: "auto" | "off" }
export interface RankedSearchResult extends SearchToolResult { report?: RankingReport }
export class RankedSearchTool {
  constructor(search: SearchTool, getStage: () => DecisionStage | null, onOutcome?: (outcome: StageOutcome) => void);
  execute(options: RankedSearchOptions): Promise<RankedSearchResult>;
}
```

`rank` propagates the client's errors; `RankedSearchTool.execute` is where they are caught. `execute` rethrows whatever `SearchTool.execute` throws and never throws because of the decision stage. `report` is absent when the stage is not configured, when `ranking` is `"off"`, and when the search returned no results. `createDecisionStage` returns `null` when `decision.baseUrl` is empty; `mcp/tools.ts` passes `() => stage` to `createRankedSearch`. `execute` calls `getStage` once per call and uses that stage throughout the call.

Call order for `search_docs`:

```
search_docs handler (mcpServer.ts)
-   tools.search.execute({ ..., limit })
+   tools.rankedSearch.execute({ ..., limit, ranking })
+     ranker is null, ranking is "off"      -> SearchTool.execute({ limit }); no report
+     paused after a failure                 -> SearchTool.execute({ limit }); report search-order + note
+     SearchTool.execute({ limit: max(limit, poolSize) })   # errors rethrown before any model call
+     no results                             -> return as is; no report
+     DecisionRanker.rank(query, results)    # one deadline (timeoutMs) covers both steps
+       first cut: decide() per candidate    # at most maxConcurrency in flight; skipped when candidates <= keep
+       pick: decide() once over the best `keep`            # choice + yes/no in the same request
+     DecisionUnavailableError | DecisionResponseError | deadline
+                                            -> first `limit` in search order; report search-order + note;
+                                               start the pause (retryAfterMs)
+     slice ordered to `limit`; report ranked + verdict
+   rankingHeader(report) + the existing result blocks
```

The existing empty-results message and the existing result formatting in the handler are not touched; the header is prepended to them.

The questions, exactly as measured. Changing the wording changes the results, so these are constants in `DecisionRanker.ts`, not settings:

- First cut. State `{ question, excerpt }`, where `excerpt` is the first `firstCutChars` characters of the result's content. One score question: instructions `How well does the documentation excerpt answer the question?`, levels `Unrelated to the question`, `Same topic, but does not answer the question`, `Answers part of the question`, `Fully answers the question`. Candidates are ordered by expected level; ties keep search order.
- Pick. State `{ question, sources: { s1: ..., sK: ... } }`, each source cut to `excerptChars` characters, in first-cut order. Choice question `best`: instructions `Which source best answers the question?`, one option per source described as `Source s<i> (<url>)`, plus `none` described as `None of the sources answers the question`. Yes/no question `enough`: instructions `At least one source contains the information needed to answer the question.`, yes `The answer is in the sources`, no `The answer is not in the sources`.
- Final order: the kept sources by `best` probability, highest first, ignoring `none`; then the candidates that were not kept, in first-cut order. `answerProbability` is `enough`.

`SystemOneClient` mapping: yes/no is sent as `{ type: "noul", instructions, criteria: { true: yes, false: no } }` and read from `answers.<k>.noul`; choice as `criteria: options`, read from `.choice` and `.probabilities`; score as `criteria: levels`, read from `.score` and `.probabilities` (an object keyed `"0"`.. in the response). The body is `{ state, questions }`. `Authorization: Bearer <apiKey>` is sent when `decision.apiKey` is not empty.

Configuration (the `decision` section, declared in `src/decision/config.ts`; environment names follow from the paths, e.g. `DOCS_MCP_DECISION_BASE_URL`). The section file imports nothing from `src/utils/config.ts`, which imports it:

| Setting | Default | Meaning |
|---|---|---|
| `baseUrl` | `""` | Decision model server; empty disables the stage |
| `apiKey` | `""` | Bearer key for that server |
| `poolSize` | `50` | Results retrieved for ranking (1 to 100, the limit `SearchTool` accepts) |
| `keep` | `8` | Results read together in the pick |
| `firstCutChars` | `1200` | Characters of each result the first cut reads; `0` reads all of it |
| `excerptChars` | `8000` | Characters of each result the pick reads |
| `answerThreshold` | `0.5` | Probability at or above which the verdict is yes |
| `maxConcurrency` | `16` | First-cut requests in flight |
| `timeoutMs` | `20000` | Deadline for the whole stage |
| `retryAfterMs` | `30000` | Pause after a failure |

Constraints:

- `keep` times `excerptChars` must fit the decision model's context. Eight results of 8,000 characters is about 16,000 tokens at worst and about 5,000 at the median measured; the H2O shim shortens an over-long state instead of refusing it, so an overflow degrades quality silently. The guide states this next to `keep`.
- Use at most 16 options in any choice question. `keep` of 8 plus `none` is 9.
- The stage adds no state to the server beyond the time of the last failure, held per stage object.
- Servers differ. vLLM takes the first-cut requests in parallel; llama.cpp with one slot queues them, so the same lookup takes longer, and a slow server can exceed `timeoutMs` on every lookup. The stage then falls back every time and the note says the deadline was exceeded; the remedy is a smaller `poolSize`. The guide gives the two serving recipes (llama.cpp from build 11773, vLLM with the shim) and says how to size `poolSize` for each.
- No telemetry carries the query; the existing `search_docs` event may gain `ranking` and the report's `mode` only.
- The header text is contract (see the spec); keep it in `rankingHeader.ts` and nowhere else.

## Risks / Trade-offs

- [Defaults rest on 22 questions] → `poolSize`, `keep` and `firstCutChars` are settings and the defaults are provisional. This is a prototype: the same 22 questions are re-run through the server before deployment (tasks, section 6); a larger question set is deliberately not built now.
- [A wrong "no" verdict misleads the caller] → results are always returned; the header gives the probability so a caller can weigh it.
- [Two seconds added to every lookup] → accepted: the priority for this fork is the right result, and `ranking: "off"` exists for callers that need speed.
- [A second model server becomes a dependency] → fail-open with a pause; the stage is off unless configured.
- [The first cut reads only the start of each result by default] → it scored higher than reading everything (18 against 16 of 22), within chance; set `firstCutChars` to `0` to read all. The pick always reads the kept results at full length.
- [The two-step design was measured on vLLM only; the llama.cpp runs used one step] → tasks section 6 repeats the measurement on llama.cpp, the server most other people will use, before the defaults are documented as recommended.
- [Only one decision model speaks `/v1/systemone` today (H2O-Lightning-4B, Apache-2.0, with GGUF and MLX builds)] → the pipeline depends on the typed-question interface, not on the route; a second adapter is the fallback if the model stops being available.
- [Upstream changes the `search_docs` handler] → the fork's lines there are one call, one input and one prepend; a conflict is small and obvious.

## Open Questions

- Should the report be exposed as structured content in the MCP response as well as header text? Not needed by any current caller.
- Does a model with two-way reading (H2O's own vLLM build) change the order enough to matter? Not measured.

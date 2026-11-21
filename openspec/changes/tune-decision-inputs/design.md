## Context

After `add-decision-ranked-search` and `add-librarian-answers`, `RankedSearchTool` retrieves `poolSize` results, `DecisionRanker` grades each alone on its first `firstCutChars` characters (the first cut), the pick reads the best `keep` together, each cut to its first `excerptChars` characters, and one request asks the choice and the pick's yes/no questions. `LibrarianSearchTool` gives the first `sourceLimit` results to the answer model, each cut to its first `sourceChars` characters.

On 2026-11-21 the worktree gained experimental settings for every step, and the 263-question set v1 was run through them (reports "Pipeline run 3 - Ranking input" and "Pipeline run 4 - Decision model in the answer path"). All runs used one index of three libraries and H2O's vLLM build of the decision model, two-way, FP8. Figures from report 3, over the 219 questions with a known right page:

| Setting | First | Top 3 | Median time | Wrong "yes" of 44 |
|---|---|---|---|---|
| Earlier code, two-way | 166 | 186 | 2.01 s | 5 |
| + fused keep rule, 8 sources, matching-passage excerpts, heading path | 174 | 208 | 2.47 s | 7 |
| No first cut, pick reads search's top 12 | 179 | 212 | 2.89 s | 7 |
| Same, yes/no questions in their own one-way request | 179 | 212 | 1.90 s | 7 |
| Fused keep rule, 8 sources, same split | 174 | 208 | 1.91 s | 8 |

Report 4 measured the answer path on a 60-question subset (42 answerable, 18 not).

## Goals / Non-Goals

**Goals:**

- Keep the settings that measured a gain, with defaults that reproduce today's requests byte for byte.
- Remove the settings that measured no gain, so the code carries no dead options.
- Record the values to deploy and the engine dependency they carry.
- Keep the trace files, so the next tuning run measures the same way.

**Non-Goals:**

- Changing code defaults. That waits until the dependency on a per-request reading mode is settled (Open Questions).
- A client-side token budget for the pick.
- Library descriptions for library choice.
- The statement check, the question-kind request and the answer format: report 4 found nothing to change there.

## Decisions

### Decision 1: Excerpts can start at the matching passage (`decision.excerptAnchor`)

With `match`, both the first-cut excerpt and the pick excerpt of a long result start at the result's best-matching chunk, moved back so the excerpt stays full near the end of the result. Alone, matching-passage excerpts and heading paths raised the right page in the top 10 from 195 to 204 but left first place at 165, and raised wrong "yes" verdicts on unanswerable questions from 5 to 10. They pay off with the keep rule (Decision 3), which turned them into 174 first places and brought wrong "yes" back to 7; the verdict cut-off (Decision 6) settles the rest.

When the matched chunk is not found in the result's assembled content, the first cut reads the matched chunk itself and the pick reads from the start. The window starts at the match rather than centring on it, the same rule as the answer stage's (Decision 5), so one function serves both.

### Decision 2: Excerpts can carry the heading path (`decision.includeHeadings`)

A line `[<title> > <heading> > …]` goes in front of each excerpt, from the page title and the best-matching chunk's heading path. The last heading is left out when it repeats the title. The line does not count against `firstCutChars` or `excerptChars`, so turning it on never shortens the text read.

### Decision 3: The keep rule chooses what the pick reads (`decision.keepRule`, `decision.keep`)

The first cut dropped right pages search had already found: 18 of 207 traced lookups lost the right page before the pick. Two rules fix it about equally well; with either, the loss before the pick falls to 4 and the right page reaches the pick in 201 of 207 lookups, against 187.

- `fused` grades as before, then orders by `1/(10 + search rank) + 1/(10 + first-cut rank)`, ties by search rank, and keeps the first `keep`. 174 first places at `keep` 8.
- `search` makes no first-cut request and keeps search's first `keep`. 179 first places at `keep` 12.

`search` at 12 is the recommended value. 179 against 174 is not a firm difference (12 won, 7 lost, p = 0.36), but it leads on accuracy and is the smaller design: 2 requests to the decision model per lookup instead of about 34, and a median of 13,200 input tokens instead of 22,900. `keep` 10 lost 3 first places and 15 lost 2 while pushing 37 lookups over the engine's input limit, so 12 is the ceiling on the measured hardware.

`fused` at 8 is the fallback when a pick must never exceed the engine's input limit: at 12 sources of 8,000 characters, 10 of 263 lookups (4 %) were over 20,480 tokens. Its 90th-percentile time is also lower, 2.5 s against 3.0 s.

### Decision 4: Each request can ask for a reading mode; the verdict can go alone

`firstCutAttention`, `pickAttention` and `verdictAttention` each send `attention_mode` (`causal` or `bidirectional`) in the requests they govern; empty sends nothing. When `verdictAttention` is set, the pick sends two requests at once over the same state: the choice alone in `pickAttention`, and the yes/no questions in `verdictAttention`. Either failing fails the pick, as the one request does.

In two-way mode the model reads the whole input once per question, so one request with a choice and two yes/no questions reads 12 sources three times. With the yes/no questions in their own one-way request, the second read is the cheap kind. The ranking is identical for all 263 questions, wrong "yes" stays at 7, and the median falls from 2.89 s to 1.90 s. Reading the whole pick one-way instead loses 10 first places (169), so the choice stays two-way.

This assumes a decision model server that honours a per-request reading mode, as H2O's vLLM build does. How a server that does not know the field responds was not measured; on such a server `verdictAttention` stays empty.

### Decision 5: A long source for the answer model can start at the matching passage (`librarian.sourceAnchor`)

With `match`, a source longer than `sourceChars` is given as the `sourceChars`-long window that starts at its best-matching chunk, moved back so it stays full near the end. The code check and the statement check read the same window, and `totalChars` applies to it. 76 of 300 sources were long enough for the cut to move. Answers citing the right page rose from 34 to 37 of 42 and complete answers from 35 to 39; the answer model's median time stayed at 13.0 to 13.1 s.

### Decision 6: Deployed values are set by environment variable; code defaults stay

The measured values go into the deployment's environment. The code defaults keep today's behaviour, so an installation that sets nothing sees no change, and a server without per-request reading modes is not broken by a default that needs one. `decision.answerThreshold` is an existing setting; report 4 moves it to 0.6, where wrong "yes" on unanswerable questions falls from 7 to 3 of 44 and wrong "no" stays at 3 of 201. Anywhere from 0.55 to 0.7 was better than 0.5; 44 questions cannot place it more precisely.

### Decision 7: Each stage can write a trace file

`decision.traceFile` and `librarian.traceFile` append one JSON line per lookup. They are how the two reports were measured, and the next run needs the same records. The write is fire-and-forget: it never fails or delays a lookup, a failed write is logged once per file, and with the setting empty nothing is collected. The decision stage's request metadata (input tokens, processed tokens, whether the server shortened the input, the reading mode it used) reaches the trace through a listener on `decide`, so `DecisionClient` gains an optional fourth parameter instead of a new return type.

### Decision 8: Settings measured without gain are removed before merge

| Setting | Measured | Why removed |
|---|---|---|
| `decision.pickReread`, `decision.pickRereadBelow` | 177 first places against 179, 4.05 s against 1.90 s | No gain, twice the time |
| `decision.firstCutBackend`, `rerankUrl`, `rerankModel`, `rerankApiKey`, `rerankBatchSize` | 173 against 174 first places with the fused rule, 3.71 s against 2.47 s | No gain, slower; with no first cut there is no place for it |
| `decision.onePerPage` | 177 against 179 first places (p = 0.79) | No clear effect |
| `librarian.sourceMinProbability`, `librarian.sourceMinCount` | Halved the sources read and saved 2.3 s of 13, but would have removed 37 of the 130 sources the answers cite | The pick's score says which source is best, not which sources are useful |

### Decision 9: `firstCutChars` and `excerptChars` stay as they are

Both are settings since `add-decision-ranked-search`, with defaults 1,200 and 8,000; this change does not touch them. Excerpts of 4,000 characters lost 9 first places to save 0.7 s, so the pick keeps reading 8,000.

## Program Design

```
src/
  store/
~   types.ts                      # StoreSearchResult gains matchedText, title, headingPath
~   DocumentRetrieverService.ts   # sets them from the best-scoring chunk (earliest in page order on a tie)
~   DocumentRetrieverService.test.ts
  cli/commands/
~   search.ts                     # leaves matchedText, title, headingPath out of its output
~   search.test.ts                # the three fields are absent from the printed results
  decision/
~   config.ts                     # excerptAnchor, includeHeadings, keepRule, three attention settings, traceFile
~   types.ts                      # DecisionRequestOptions, DecisionReadMeta; decide() takes options
~   SystemOneClient.ts            # sends attention_mode; reports usage and shortening to onMeta
~   SystemOneClient.test.ts
+   matchWindow.ts                # matchWindowStart(), shared with the answer stage
~   DecisionRanker.ts             # excerpt anchor, heading line, keep rules, split pick, RankTrace
~   DecisionRanker.test.ts
~   RankedSearchTool.ts           # writes the trace line; returns pickProbabilities beside the results
~   RankedSearchTool.test.ts
+   trace.ts                      # DecisionTraceRecord, appendDecisionTrace()
+   trace.test.ts
~   index.ts                      # passes the new settings to the ranker and traceFile to the wrapper
  librarian/
~   config.ts                     # sourceAnchor, traceFile
~   types.ts                      # LibrarianSource gains matchedText
~   prompt.ts                     # sourceWindowStart(); capSources() cuts from the window
~   prompt.test.ts
~   LibrarianAnswerer.ts          # optional AnswerTrace filled in as it goes; traceSettings()
~   LibrarianAnswerer.test.ts
~   LibrarianSearchTool.ts        # sources carry matchedText; writes the trace line
~   LibrarianSearchTool.test.ts
+   trace.ts                      # LibrarianTraceRecord, appendLibrarianTrace()
+   trace.test.ts
~   index.ts                      # passes sourceAnchor to the answerer and traceFile to the wrapper
~   index.test.ts
  utils/
~   config.test.ts                # defaults, environment cases and rejected values of the new settings
test/
+ librarian-fakes.ts              # fake chat model and decision client shared by the answer stage's tests
docs/
~ setup/configuration.md          # rows for the kept settings
~ guides/decision-model.md        # what the model reads, measured values, trace file
~ guides/librarian.md             # long sources, trace file
```

Present in the worktree and removed before merge, so absent from the diff above: `src/decision/RerankClient.ts` and its test, and every trace of the settings in Decision 8 (config fields and schema refinement, `RankerSettings` fields, `RankTraceSettings.onePerPage`, `.pickReread` and `.firstCutBackend`, `PickTrace.reread` and `.firstReadTop`, `chooseSources` pruning, `LibrarianTraceSource.passed`, the librarian trace's `sourceMinProbability` and `sourceMinCount`, their tests and docs rows). `RankedSearchResult.pickProbabilities` stays: the librarian trace records each source's pick probability from it.

Types and signatures (bodies omitted):

```ts
// decision/types.ts
export interface DecisionRequestOptions {
  attentionMode?: "bidirectional" | "causal";   // omitted = server default; sent as attention_mode
  onMeta?: (meta: DecisionReadMeta) => void;     // once per successful request
}
export interface DecisionReadMeta {
  inputTokens?: number;
  processedTokens?: number;
  shortened: boolean;      // effort_used.state_selection present, or processed < input
  attentionMode?: string;  // as the server named it
  latencyMs: number;
}
export interface DecisionClient {
  decide<K extends string>(state: unknown, questions: Record<K, DecisionQuestion>,
    signal?: AbortSignal, options?: DecisionRequestOptions): Promise<Record<K, DecisionAnswer>>;
}

// decision/matchWindow.ts
export function matchWindowStart(textLength: number, matchAt: number, budget: number): number;
// max(0, min(matchAt, textLength - budget))

// decision/DecisionRanker.ts
export interface RankerSettings {
  keep: number; firstCutChars: number; excerptChars: number; maxConcurrency: number;
  excerptAnchor?: ExcerptAnchor;          // "start" | "match"; absent = "start"
  includeHeadings?: boolean;              // absent = false
  keepRule?: KeepRule;                    // "first-cut" | "fused" | "search"; absent = "first-cut"
  firstCutAttention?: AttentionSetting;   // "" | "causal" | "bidirectional"; absent = ""
  pickAttention?: AttentionSetting;
  verdictAttention?: AttentionSetting;    // non-empty splits the pick
}
export interface RankOutcome { /* existing fields */ trace?: RankTrace }  // set whenever there are candidates
export interface RankTrace {
  settings: RankTraceSettings;            // the tuning settings applied
  ms: { firstCut: number; pick: number };
  firstCut: FirstCutTrace;                // requests, inputTokens, shortened
  pick?: PickTrace;                       // tokens, shortened, attentionMode, noneProbability, latencyMs, verdict?
  candidates: CandidateTrace[];           // in the order given: firstCutScore?, firstCutRank, keepRank, kept,
}                                         //   pickProbability?, anchored, contentChars

// decision/RankedSearchTool.ts
export interface RankedSearchSettings { /* existing */ traceFile?: string }
export interface RankedSearchResult { /* existing */ pickProbabilities?: Array<number | undefined> }
// parallel to results; present when ranked and traced; never printed

// decision/trace.ts
export async function appendDecisionTrace(file: string, record: DecisionTraceRecord): Promise<void>;

// librarian/prompt.ts
export interface SourceLimits { sourceChars: number; totalChars: number; sourceAnchor?: SourceAnchor }
export function sourceWindowStart(source: LibrarianSource, limits: SourceLimits): number;

// librarian/LibrarianAnswerer.ts
export function newAnswerTrace(): AnswerTrace;
class LibrarianAnswerer {
  answer(input: AnswerInput, signal?: AbortSignal, trace?: AnswerTrace): Promise<LibrarianAnswer>;
  traceSettings(): AnswererTraceSettings;   // sourceChars, totalChars, supportThreshold, sourceAnchor
}

// librarian/trace.ts
export type LibrarianTraceOutcome =
  AnswerStatus | "failed" | "busy" | "skipped-verdict-no" | "no-results";
export async function appendLibrarianTrace(file: string, record: LibrarianTraceRecord): Promise<void>;
```

Error contracts:

- `appendDecisionTrace` and `appendLibrarianTrace` never reject. A failed write is logged at warn level once per file. Callers do not await them (`void`). The librarian record is serialized before the first `await`, so later changes to the objects it copies are not written.
- An `onMeta` listener that throws is logged at debug level; `decide` still returns its answers. `onMeta` is not called for a failed request.
- The split pick rejects with whichever of `DecisionUnavailableError` or `DecisionResponseError` comes first; `RankedSearchTool` falls back to search order as for any ranker error, and the trace line records the error.
- `rank` with `keepRule: "search"` never calls `decide` for the first cut, whatever the number of candidates.
- `LibrarianAnswerer.answer` without a `trace` makes the same requests as before; `LibrarianSearchTool` calls it with two arguments when `traceFile` is empty.

Call order of the pick, where it changes:

```
DecisionRanker.rank()
    excerpts(candidate)                       # anchor window + heading line, per candidate
    firstCut()                                # skipped when keepRule is "search" or candidates <= keep
      decide({ question, excerpt }, { fit }, signal, { attentionMode: firstCutAttention, onMeta })
    fusedOrder()                              # only keepRule "fused" after a first cut
    pick()
-     decide(state, { best, enough, complete })
+     verdictAttention "" -> readPick():      decide(state, { best, enough, complete }, …, pickAttention)
+     otherwise          -> readSplitPick():  Promise.all([
+                             readChoice():   decide(state, { best }, …, pickAttention),
+                             readVerdict():  decide(state, { enough, complete }, …, verdictAttention) ])
+                                             # both see the same state object; either rejection rejects rank()
RankedSearchTool.execute()
    … rank() resolves or rejects
+   appendDecisionTrace(traceFile, record)    # after the response is built; not awaited
```

Recommended deployment values (environment variables; names follow the configuration paths):

```
DOCS_MCP_DECISION_EXCERPT_ANCHOR=match
DOCS_MCP_DECISION_INCLUDE_HEADINGS=true
DOCS_MCP_DECISION_KEEP_RULE=search
DOCS_MCP_DECISION_KEEP=12
DOCS_MCP_DECISION_VERDICT_ATTENTION=causal     # needs a server that honours attention_mode
DOCS_MCP_DECISION_ANSWER_THRESHOLD=0.6
DOCS_MCP_LIBRARIAN_SOURCE_ANCHOR=match
# Fallback when a pick must never exceed the engine's input limit:
# DOCS_MCP_DECISION_KEEP_RULE=fused
# DOCS_MCP_DECISION_KEEP=8
```

Constraints:

- `matchedText`, `title` and `headingPath` on `StoreSearchResult` are read by the ranker and the answer stage only. No response prints them; the CLI `search` command strips them before rendering.
- The match window is located with `content.indexOf(matchedText)`. When the assembled content does not contain the chunk's text verbatim, the lookup finds nothing and the excerpt falls back as Decision 1 states; the trace's `anchored` flag shows how often.
- `keep` 12 plus the `none` option is 13 choice options, within the 16 the route accepts.
- At `keep` 12 and `excerptChars` 8,000, about 4 % of picks exceed the engine's 20,480-token input. The engine's front end then selects the parts of the input that match the question; 8 of the 10 such lookups measured still put the right page first. The trace records `shortened` for these lookups.
- A trace line holds the query; the librarian's also holds documentation text, the model's reply and the answer. Neither holds a key. Telemetry is unchanged.

## Risks / Trade-offs

- [One question set, three libraries, one index] → the trace files make the re-run after removal cheap, and tasks re-run the set before deployment values are final.
- [The recommended split depends on a server feature] → the code default sends no reading mode; the fallback without the feature is to leave `verdictAttention` empty and accept the slower single request.
- [Matching-passage excerpts make unanswerable questions look more relevant] → wrong "yes" rose from 5 to 10 with excerpts alone; the keep rule brings it back to 7 and the 0.6 cut-off to 3 of 44. The three are deployed together.
- [The supabase-js library is one very long page] → its right passage is first for 5 of its 12 questions. This change does not fix that; it is a ranking problem on that library.
- [Removal changes the trace record shape] → lines written before the removal carry fields the new ones lack. The question set is re-run after the removal, so comparisons use lines of one shape.

## Open Questions

1. Should the code defaults move to the measured values once the dependency on a per-request reading mode is settled? Until then a default of `verdictAttention=causal` would assume a feature not every server has.
2. Picks over the engine's input limit, about 4 % of lookups at 12 sources, rely on the engine front end's own shortening. A client-side budget that trims excerpts to fit is not built.
3. Library descriptions for the library-choice step were not measurable: the test index has three libraries and every question names its library. Measuring them needs the full index and questions that do not name the library.

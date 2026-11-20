## Context

`search_docs` requires `library` and searches exactly that library. The fork wraps the search twice: `RankedSearchTool` (decision stage: wide pool, ranking, verdict) and `LibrarianSearchTool` (answer stage). Both take their stage from the connection registry on every call. The decision model answers typed questions through `DecisionClient.decide`.

Measured on 2026-11-19 against the production decision model (H2O-Lightning-4B on vLLM), with 14 questions that name a product and 3 that do not:

| Setup | Named, right | Lowest probability of a right pick | Not named: probability of the pick |
|---|---|---|---|
| 43 names, one question, names as option keys | 13 of 14 | 0.95 | 0.40 to 0.65 |
| 123 names, one question | 12 of 14 | 0.92 | 0.31 to 0.52 |
| 123 names, rounds of 15, names as option keys | 12 of 14 | 0.92 | 0.51 to 0.70 |
| 123 names, rounds of 15, numbered option keys | 13 of 14 | 0.94 | 0.43 to 0.65 |
| The same, with descriptions for 8 libraries | 13 of 14 | 0.86 | 0.39 to 0.95 |

Every miss was a sibling of the right library (`supabase` for `supabase-js`, `neon-serverless` for `neon`). With descriptions, the question "stop the database when nobody is using it" went to `neon` at 0.95, which is right: its description names scale to zero. Rounds of 15 took 80 to 160 ms.

## Goals / Non-Goals

**Goals**

- A caller can ask without knowing the indexed name of the library.
- The server never searches a library it guessed with low confidence.
- A sibling library holding the answer is found without the caller naming it.
- With no decision model and a named library, nothing changes.

**Non-Goals**

- Descriptions written by the answer model. The root page title and a value set through `describe_library` are the two sources.
- A web UI for descriptions and families.
- Picking several unrelated libraries for one question. A yes/no question per library over-selected in the earlier test (5 libraries picked where 1 was right).
- Library choice in the CLI `search` command and the web UI.

## Decisions

### Decision 1: Resolution is an outer wrapper; the family search is inside the ranked search

`ResolvingSearchTool` wraps `LibrarianSearchTool` and decides which library to search and which siblings to add. `RankedSearchTool` does the sibling searches, because it owns the pool and the ranking: it gets the sibling names in a new option, `alsoSearch`, and uses it only on the path where the decision model ranks. On every other path (no stage, `ranking: "off"`, paused stage) the option is ignored, so unranked results never mix libraries.

Alternative considered: a search tool that merges libraries below `RankedSearchTool`. Rejected: it cannot know whether its results will be ranked, and merged results in search order would interleave libraries by scores that are not comparable.

### Decision 2: One question, padded with reference names

With only the indexed libraries as options the model is overconfident when few are indexed. Measured through the built server with three libraries (`neon`, `supabase`, `supabase-js`): 5 of 22 questions that name no product were sent to `supabase` at 0.85 to 0.91, and 3 of 10 questions that name a product fell below the threshold because siblings shared the probability. The earlier tests looked better only because their long lists gave the model somewhere else to put a question.

So every question also offers a fixed list of 43 names of well-known libraries, the reference names, which are never searched (40 remain when the three test libraries are indexed). Measured with the same three libraries plus the reference names, in one question:

| Questions | Result at threshold 0.8 |
|---|---|
| 10 that name an indexed product | 10 sent to the right library, probability 0.90 to 0.99 |
| 22 that name no product (all about Neon) | 21 no library, 1 sent to `neon` (0.92, right), 0 sent to a wrong library |
| 4 about nothing indexed | 0 searched; "useEffect cleanup function in React" picked the reference name `react` at 0.99 |

A reference name is left out when an indexed library has the same name, or when one of the two names starts with the other, compared lower-cased without punctuation (`next.js` against an indexed `nextjs`, `postgres` against `postgresql`). A pick of a reference name at or above the threshold means the question is about a library that is not indexed, and the response says so.

Libraries and reference names are offered together in name order. Option keys are `l1`, `l2`, …; the option text is `name: description`, or the name alone. Names are never keys, so a name with unusual characters cannot break the request.

One question holds up to `libraries.optionsPerQuestion` indexed libraries (default 100) plus the reference names; one question with 123 names scored as well as rounds of 15 and its probabilities separated better (questions that name no product: 0.31 to 0.52, against 0.51 to 0.70 in rounds). With more libraries than that, the libraries are split into groups, each asked in parallel with the reference names; the picks that are indexed libraries go to the next round, and the last round is one question, again with the reference names. Its pick and probability are the result.

### Decision 3: A threshold, and candidates instead of a guess

The pick is used when it is an indexed library and its probability is at least `libraries.confidenceThreshold` (default 0.8: with the reference names the lowest right pick was 0.90 and the highest wrong pick 0.76). Otherwise the response lists candidates: the indexed libraries of the last question, most probable first. When there was no usable last question (no decision model, a failure, no indexed library picked in a round), candidates are the libraries whose name or description shares the most words with the query, then by name.

The whole resolution has one deadline, `libraries.timeoutMs` (default 5 s). A failure or missed deadline gives the no-library answer with a reason; it is reported to the connection registry as a decision failure and never throws.

### Decision 4: Descriptions and families live in a file, not in the database

`library-catalog.json` sits beside `connections.json` (or at `libraries.catalogFile`). It holds only what was set: a description and a family label per library name. A database column would need a migration in upstream's numbered sequence, which collides with upstream's next migration. The file is written atomically and read again when it changes on disk, as `SavedConnectionsFile` does; a file that cannot be read is moved aside and treated as empty.

Entries stay when a library is removed, so a description survives removing and re-adding the library.

### Decision 5: Defaults that need no one to write anything

- Description: the title of the library's root page (the page whose URL is the version's source URL; otherwise the page with the lowest depth, first by URL), cut to 120 characters. Fetched once per library and index date and kept in memory.
- Family: two libraries are one family when their source URLs have the same site and their names have the same first word. The site is the host without a leading `www.` or `docs.`; for `github.com` it includes the owner. The first word is the name up to the first of `-`, `_`, `.`, `/`, space, lower-cased, without a leading `@`. A library with a family label set belongs to exactly the libraries with the same label, and the rule is not applied to it.

A search covers at most `libraries.familyLimit` libraries (default 3): the searched one and its siblings in name order.

### Decision 6: A named library also gets its family

The caller's `supabase` is searched with `supabase-js` when the decision model ranks. Callers pick the wrong sibling as the model does; ranking the two pools together costs more gradings and no accuracy. The response says which other libraries were searched. `version` applies to the named library; siblings are searched at their newest version.

### Decision 7: Response texts

Header lines, after the mode line and before `ANSWER_IN_SOURCES`:

```
LIBRARY: neon (chosen from the question, 0.97)
ALSO_SEARCHED: neon-serverless
```

`LIBRARY` appears only when the server chose. `ALSO_SEARCHED` appears only when siblings were searched.

No library chosen:

```
MODE: no-library
NOTE: No library was chosen: <reason>.

Call search_docs again with `library` set to one of the indexed libraries. Closest:
- neon: Neon Docs
- supabase
```

With nothing indexed the last part is `No documentation is indexed on this server yet.` Reasons: `no library was named`, `the question does not say which library it is about`, `the question appears to be about <name>, which is not indexed`, `the question does not clearly identify one library (closest: <name>, <p>)`, `no library was named and the decision model did not answer`, `no library is indexed`.

### Decision 8: `describe_library` is the way to set values

A tool, because the server usually runs in a container where editing a file is awkward, and because the agent that adds a library knows what it is. With only `library` it reports; `description` and `family` set; an empty string removes. A description is one line of at most 300 characters; a family label at most 60. The tool is not registered in read-only mode.

## Program Design

```
src/
  libraries/                      # fork-owned
+   config.ts                     # the `libraries` section: defaults and schema
+   LibraryCatalog.ts             # library-catalog.json: read, set, atomic write, reload on change
+   LibraryCatalog.test.ts
+   LibraryDirectory.ts           # indexed libraries with description, family, siblings; short cache
+   LibraryDirectory.test.ts
+   LibraryResolver.ts            # question with reference names, rounds, threshold, candidates, deadline
+   referenceNames.ts             # the 43 reference names and the rule that leaves one out
+   LibraryResolver.test.ts
+   ResolvingSearchTool.ts        # wraps LibrarianSearchTool; no-library result
+   ResolvingSearchTool.test.ts
+   DescribeLibraryTool.ts        # the tool's logic
+   DescribeLibraryTool.test.ts
+   noLibraryResponse.ts          # the no-library text
+   noLibraryResponse.test.ts
+   index.ts                      # createResolvingSearch(...)
  fork/
~   config.ts                     # lists the `libraries` section
  decision/
~   RankedSearchTool.ts           # `alsoSearch` option; sibling pools on the ranked path; `alsoSearched` in the result
~   RankedSearchTool.test.ts
~   rankingHeader.ts              # LIBRARY and ALSO_SEARCHED lines
~   rankingHeader.test.ts
  mcp/
~   tools.ts                      # builds resolvingSearch and describeLibrary
~   mcpServer.ts                  # search_docs: optional `library`, calls resolvingSearch, no-library response; registers describe_library
~   defaultInstructions.ts        # one sentence: what happens without `library`
~   mcpServer.test.ts
docs/
  setup/
~   configuration.md              # the `libraries` rows
  guides/
+   library-resolution.md
```

`src/libraries/config.ts`

```ts
export const LIBRARIES_DEFAULT_CONFIG = {
  /** Probability at or above which the picked library is searched. */
  confidenceThreshold: 0.8,        // 0..1
  /** Indexed libraries offered in one question, beside the reference names. */
  optionsPerQuestion: 100,         // int 2..200
  /** Libraries searched together: the searched one and its siblings. */
  familyLimit: 3,                  // int 1..10; 1 searches no siblings
  /** Candidates listed when no library is chosen. */
  candidateLimit: 8,               // int 1..50
  /** Deadline for choosing the library (ms). */
  timeoutMs: 5_000,                // positive int
  /** Path of the catalog file; empty puts it beside connections.json. */
  catalogFile: "",
};
```

`src/libraries/LibraryCatalog.ts`

```ts
export interface CatalogEntry { description?: string; family?: string }

export class LibraryCatalog {
  constructor(filePath: string);
  /** The entry set for a library, matched as library names match elsewhere; `{}` when none. */
  get(library: string): CatalogEntry;
  /** Sets or, with an empty string, removes each given field; writes atomically. Throws when the write fails. */
  set(library: string, changes: CatalogEntry): CatalogEntry;
}
/** `libraries.catalogFile`, or `library-catalog.json` in the directory of the saved connections file. */
export function resolveCatalogPath(config: AppConfig, env: NodeJS.ProcessEnv): string;
```

`src/libraries/LibraryDirectory.ts`

```ts
export interface LibraryInfo {
  name: string;                               // as stored
  description: string;                        // "" when none
  descriptionSource: "set" | "root page title" | "none";
  familyLabel: string | null;                 // the label set, if any
  familySource: "set" | "rule" | "none";
  siblings: string[];                         // other family members, by name, not capped
}

export class LibraryDirectory {
  constructor(docService: IDocumentManagement, catalog: LibraryCatalog);
  /** Libraries that have indexed documents, by name. Cached for 30 s. Throws what `listLibraries` throws. */
  list(): Promise<LibraryInfo[]>;
  /** One library, or null when it is not indexed. */
  find(library: string): Promise<LibraryInfo | null>;
  /** Drops the cache; called after a catalog change. */
  invalidate(): void;
}
```

A root page title that cannot be read is an empty description; it never fails `list`.

`src/libraries/LibraryResolver.ts`

```ts
export interface LibraryCandidate { name: string; description: string; probability?: number }

export type LibraryResolution =
  | { kind: "chosen"; library: string; probability: number }
  | { kind: "none"; reason: string; candidates: LibraryCandidate[] };

export class LibraryResolver {
  constructor(
    directory: LibraryDirectory,
    getStage: () => DecisionStage | null,
    settings: LibrariesSettings,                 // the `libraries` section
    onOutcome?: StageOutcomeListener<DecisionStage>,
  );
  /** Never throws because of the decision model. Throws what `directory.list` throws. */
  resolve(query: string): Promise<LibraryResolution>;
}
```

`src/libraries/ResolvingSearchTool.ts`

```ts
export interface ResolvingSearchOptions extends Omit<LibrarianSearchOptions, "library"> {
  library?: string;
}

export type ResolvingSearchResult =
  | (LibrarianSearchResult & {
      kind: "results";
      /** The library searched. */
      library: string;
      /** Set when the server chose the library. */
      chosenProbability?: number;
    })
  | { kind: "no-library"; reason: string; candidates: LibraryCandidate[] };

export class ResolvingSearchTool {
  constructor(
    librarian: LibrarianSearchTool,
    directory: LibraryDirectory,
    resolver: LibraryResolver,
    getStage: () => DecisionStage | null,
    settings: LibrariesSettings,
  );
  /**
   * @throws ValidationError for `version` without `library`.
   * @throws Whatever `LibrarianSearchTool.execute` throws.
   */
  execute(options: ResolvingSearchOptions): Promise<ResolvingSearchResult>;
}
```

Changed signatures

```ts
// src/decision/RankedSearchTool.ts
export interface RankedSearchOptions extends SearchToolOptions {
  ranking?: "auto" | "off";
  /** Other libraries to search for the pool when the decision model ranks. */
  alsoSearch?: string[];
}
export interface RankedSearchResult extends SearchToolResult {
  report?: RankingReport;
  retrievalNote?: string;
  /** The other libraries whose results were in the ranked pool. */
  alsoSearched?: string[];
}

// src/decision/rankingHeader.ts — AnswerHeaderState gains
  library?: { name: string; probability: number };
  alsoSearched?: string[];
```

`alsoSearch` must not reach `SearchTool.execute`: `RankedSearchTool` removes it from the options it passes on.

Call tree

```
search_docs handler (mcpServer.ts)
└─ ResolvingSearchTool.execute
   ├─ library given
   │  ├─ no decision stage, or ranking "off" → LibrarianSearchTool.execute(options)       # untouched path
   │  └─ otherwise → directory.find(library) → siblings (cut to familyLimit - 1; [] when unknown)
   │               → LibrarianSearchTool.execute({ ...options, alsoSearch })
   └─ library omitted
      ├─ version given → ValidationError
      └─ LibraryResolver.resolve(query)                                                    # deadline: libraries.timeoutMs
         ├─ directory.list() empty → none ("no library is indexed")
         ├─ no decision stage → none ("no library was named"), candidates by shared words
         ├─ one question (rounds beyond optionsPerQuestion libraries) through stage.client.decide, reference names in every question
         │    failure or deadline → none, onOutcome({ ok: false }), candidates by shared words
         ├─ pick none, a reference name, or probability below threshold → none, candidates by probability
         └─ chosen → onOutcome({ ok: true })
      chosen → LibrarianSearchTool.execute({ ...options, library, alsoSearch }) → kind "results" with chosenProbability
      none   → kind "no-library"

RankedSearchTool.searchAndRank (ranked path only)
├─ SearchTool.execute(primary, limit = max(limit, poolSize))
├─ for each name in alsoSearch, in parallel: SearchTool.execute({ library: name, query, limit: the same })   # no version; a throw is logged at debug and skipped
├─ pool = primary results, then each sibling's results
├─ pool empty → as today
└─ rank the pool as today; result.alsoSearched = siblings searched without error
```

`search_docs` in `mcpServer.ts`: `library` is optional in the schema; `kind: "no-library"` returns the text of `noLibraryResponse`; otherwise the existing three branches, with `library` and `alsoSearched` passed to `rankingHeader`, and the resolved library's name in the "No results found" line.

## Risks / Trade-offs

- **A confident wrong pick searches the wrong library** → the header names the library and the probability, so the caller sees what was searched; the verdict line then usually says the answer is not in the sources. The threshold is a setting.
- **The measurements rest on 36 questions, three indexed libraries and one decision model** → threshold and round size are settings; the guide says how the numbers were obtained.
- **The family rule joins unrelated libraries from one site with the same first word** → a family label set by hand overrides it, and `familyLimit` caps the cost.
- **A family search grades up to three pools** → more requests to the decision model within the same deadline; on a slow decision server lower `familyLimit` or `poolSize`.
- **Two sources of truth for libraries (database and file)** → the file holds only values someone set, is keyed by name, and entries for libraries that are not indexed are ignored.

## Open Questions

None.

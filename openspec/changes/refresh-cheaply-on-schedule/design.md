## Context

A refresh (`refresh_version`, `PipelineManager.enqueueRefreshJob`) queues every stored page with its ETag and sets `isRefresh`. The scraper sends the ETag; a 304 is reported as `Unchanged`, a 404 removes the page, a 200 is processed, embedded and written again (`DocumentStore.addDocuments` deletes the page's chunks and inserts new ones). Nothing compares the new content with the stored content. `pages` has `etag`, `last_modified` and `updated_at` and no hash. There is no scheduler. `versions.updated_at` and `indexedAt` say when a version was last written, not when it was last checked.

Every progress event of a job already passes through `IngestionRun.review` (`src/pageChecks/`) before the worker acts on it, and every run writes a report file per version. Both are fork-owned, so the comparison and the bookkeeping of this change go there instead of into the store.

Measured on 2026-11-19 (38-page Neon section, indexed one hour before, embedding server on the local network):

- Refresh: 388 s, 38 updated, 0 unchanged, 72 fetches, all 293 chunks embedded again.
- With time-stamped logging: 68 of 72 fetches were finished 14 s after the job started. Of the 361 s of that run, 347 s were four waits of 78 to 91 s on embedding requests for one page ("Batch of 7 texts exceeded size limit", then each half again). The embedding client retries a refused request with growing pauses before the store halves the batch. That wait is a separate fault (tracked in the fork's issue list); this change removes the embedding requests of unchanged pages altogether.
- Neon serves the same Markdown under the page URL and under the `.md` URL, so each page is fetched, embedded and written twice in every run.
- Neon's sitemap dates 1,345 of 1,648 URLs with 337 distinct dates, which reads as dates per page, not a build date.

## Goals / Non-Goals

**Goals:**

- A refresh of a library that did not change costs the fetches and nothing else.
- Where the sitemap dates its pages, a refresh does not fetch pages older than their stored copy, and a wrong date cannot keep a page stale for longer than `fullCheckDays`.
- Libraries are refreshed without anyone asking.
- The caller of `search_docs` sees how old the text is.
- No database migration and small hooks in upstream files. `SitemapSeeder.ts` is not changed (the `fix/crawl-hardening` branch rewrites much of it).

**Non-Goals:**

- `If-Modified-Since`, a schedule per library, discovery of new versions.
- Fixing the embedding retry wait.
- Protecting a library against a site that answers 404 for pages that still exist.

## Decisions

### 1. Compare chunks in the run, not hashes in the store

`IngestionRun.review` compares a `Stored` event's page with the stored page of the same URL (`result.url`, the page's identity) in the job's library version: the title, and for every chunk in order the content, `section.path`, `section.level` and `types`. Equal pages come back as `Unchanged` with `result: null`; the worker does nothing for that outcome, so chunks, embeddings, agent-text marks and (later) context lines stay.

- Why not a hash column: it needs a migration in a directory upstream numbers, and every existing page would have no hash until it is written once more. The stored chunks are the thing a hash would stand for, and reading them costs a few milliseconds per page.
- Why chunks and not the fetched text: the chunks and the title are exactly what is embedded and indexed. A change of the page that does not change them (markup, scripts) costs nothing.
- The comparison runs before the page check and in every run, not only a refresh. In an index run it catches the second representation of a page that is identical to the first (Neon). When the first write has not landed yet the read finds nothing and the page goes on as before.
- The stored ETag of an unchanged page is not updated. A site that sends ETags answers 304 at the next refresh as before; a site whose ETag changed without the content is fetched and compared again.
- A page that was indexed before a decision model was configured and never changes is never checked by the page checks. A new index run checks it.
- A read that fails is logged at debug level and the page goes on as before.

`pagesIndexed`: the scraper counts a page as indexed at its first `Stored` event. The run keeps the set of pages it turned into `Unchanged` and has not written in another representation, and subtracts its size, as it does for pages the page check skipped.

### 2. Sitemap dates

A new module holds, per library version and for one crawl: the dates the sitemap gives (`<lastmod>` per `<url>`), the stored pages with the time their copy was written (`pages.updated_at`, which changes only when a page is written), whether the fetch may be skipped in this run, and what was skipped.

- The run opens that state when it begins (the worker passes the stored pages of the refresh queue), so the decision whether dates are used is made in one place together with the report.
- `WebScraperStrategy.scrape` passes the text of every sitemap response the seeder fetches to the module. The hook wraps the fetch function it already hands to `SitemapSeeder.probe`; the seeder itself is not changed.
- `WebScraperStrategy.processItem` asks the module before the fetch, for every item except the requested root. A skipped item returns `FetchStatus.NOT_MODIFIED` with the sitemap queue items the item would have produced, so the scraper reports `Unchanged` exactly as for a 304 and the sitemap's URLs are still queued.
- Rule: skip when `sitemap date + margin < stored time`. A date without a time counts as the end of that day (UTC). The margin defaults to 24 hours. A date in the future, a date that does not parse, a page without a date and a URL that is not stored are fetched.
- A page is looked up by its identity: for a refresh item `identityUrl ?? url`, for a URL the sitemap or a link added, the URL itself. That covers both the queued Markdown URL and the page URL the sitemap lists. URLs are compared with `comparableUrl` (no fragment, no trailing slash).

### 3. Dates are trusted until they are shown wrong

- A refresh uses dates when `refresh.useSitemapDates` is true, the version's dates have not been contradicted, and its last full check (an index run, or a refresh that did not use dates) ended less than `fullCheckDays` ago. Otherwise it is a full check.
- In every refresh, a stored page fetched again through its own queue item (the item carries the stored page's id) that is not equal to its stored copy, and whose date the rule would have skipped, counts as a contradiction. A further representation of a page, or the page's other URL found through the sitemap, is not counted: it can differ from the stored copy without the page having changed. A completed run with at least one sets `sitemapDatesTrusted: false` for the version. An index run resets it.
- Alternative considered: trust the dates always (fastest) or never (the design's "the sitemap's dates, where present, skip the fetch" would not be built). Joe ranks correct lookups above speed, so the dates are verified and switched off for a site that shows them wrong.

### 4. The state of a version's checks lives in its report file

`RunReport` gets three optional parts, so report files written before this change still read:

```ts
pages.unchangedBy?: { siteAnswer: number; sameContent: number; sitemapDate: number }
sitemapDates?: {            // refresh runs only
  used: boolean;
  notUsed?: "setting" | "fullCheck" | "untrusted";
  stored: number;           // stored pages of the refresh queue, by identity
  dated: number;            // stored pages the sitemap dates
  skipped: number;          // pages not fetched
  contradicted: number;
}
freshness?: {
  checkedAt?: string;       // ISO time the last completed index or refresh run ended
  fullCheckAt?: string;     // ISO time the last completed run that fetched every stored page ended
  sitemapDatesTrusted: boolean;
  contradicted?: number;    // pages of the run that ended the trust; kept while the dates are not trusted
}
```

`freshness` is carried forward: a run starts from the file's current state and, when it completes, sets `checkedAt` (and `fullCheckAt` when it did not use dates) to its end time. A failed or cancelled run copies the state unchanged; a failed or cancelled index run has none. For a file without `freshness`, the state is derived from its runs: the end of the completed refresh, otherwise of the completed index run, for both times; dates trusted.

### 5. Scheduler

`RefreshScheduler` runs in `AppServer` when the server runs jobs itself (`backend.workerUrl === undefined`), is not read-only and `refresh.intervalHours > 0`. One-shot CLI commands and a server that delegates to a worker do not schedule; the worker process does.

Each tick (first after `startupDelayMinutes`, then every `tickMinutes`):

1. Return when any job is queued, running or cancelling.
2. List the library versions. Candidates: status completed, source URL `http:` or `https:`.
3. For each: `checkedAt` from the report file, otherwise the version's `indexedAt`; last attempt = the later of the report's runs' end times and the scheduler's own record of when it last started a refresh of that version.
4. Due: `now - checkedAt >= intervalHours` and `now - lastAttempt >= min(retryHours, intervalHours)`. A version with neither time is due.
5. Start a refresh of the due version with the oldest `checkedAt` (`pipeline.enqueueRefreshJob`). One per tick. An error is logged as a warning and recorded as an attempt.

Timers are unref'd so they never keep the process alive. The default interval is 168 hours; whether scheduled refresh is on by default is Joe's call and is one number.

### 6. `CHECKED` line

`rankingHeader` prints `CHECKED: <YYYY-MM-DD> (<n> days ago)` after the `LIBRARY` and `ALSO_SEARCHED` lines and before `ANSWER_IN_SOURCES`. `(today)` for 0 days, `(1 day ago)` for 1. Days are whole 24-hour periods between `checkedAt` and now; the date is UTC. The line never makes a header appear: with nothing else to print the function still returns an empty string.

The MCP handler resolves the version the search used the way `SearchTool` does (`docService.findBestVersion(library, version)`, best match or the unversioned one) and reads `checkedAt` from the report file. Any failure leaves the line out. For a response that also searched other libraries of a family, the line is about the library named first.

`get_index_report` prints `Last checked: 2026-11-12 (7 days ago)` after the `Indexed:` line.

### 7. Report text

The refresh section becomes:

```
Last refresh: 2026-11-20 03:55 UTC, completed in 14 s
Pages: 1 updated, 37 unchanged (7 same content, 30 not fetched), 0 removed, 0 skipped by the page check, 0 failed
Sitemap dates: used; 35 of 38 stored pages are dated, 30 not fetched
```

- The parenthesis lists the reasons with a count above zero, in the order `not modified`, `same content`, `not fetched`; it is left out when `unchanged` is 0 or the report has no `unchangedBy`.
- The sitemap line reads `Sitemap dates: not used (full check); 35 of 38 stored pages are dated`, `not used (turned off)`, or `not used (3 pages changed without a newer date at an earlier refresh)`. A completed run that counts contradictions adds `, 3 pages changed without a newer date: dates will not be used again`; a failed or cancelled run adds the count without the last part, because it does not change the state. The line is left out for an index run and for a report without `sitemapDates`.
- The index section's `Pages:` line is unchanged: a page whose second representation was unchanged counts as indexed.

### 8. Settings

Section `refresh` (`DOCS_MCP_REFRESH_*`):

| Key | Default | Range | Meaning |
|---|---|---|---|
| `intervalHours` | 168 | 0 to 8760 | A version is refreshed when its last completed check is older; 0 turns scheduled refresh off |
| `tickMinutes` | 15 | 1 to 1440 | How often the scheduler looks |
| `startupDelayMinutes` | 5 | 0 to 1440 | Wait after the server starts |
| `retryHours` | 24 | 1 to 8760 | Wait after an attempt that did not complete |
| `useSitemapDates` | true | boolean | Whether a refresh may skip fetches by sitemap date |
| `sitemapDateMarginHours` | 24 | 0 to 720 | A page is skipped only when its date lies this long before its stored copy |
| `fullCheckDays` | 30 | 1 to 365 | A refresh fetches every stored page when the last full check is older |

The boolean is parsed as `connections.editable` is (`"false"`, `"0"`, `"no"`, `"off"` and blank are false).

## Program Design

### Fork-owned: `src/refresh/`

`config.ts`: `REFRESH_DEFAULT_CONFIG`, `refreshConfigSchema`, `type RefreshConfig`. Listed in `src/fork/config.ts`. Must not import from `src/utils/config.ts`.

`samePage.ts`

```ts
/** A stored page as the comparison reads it. */
export interface StoredPage {
  title: string | null;
  chunks: { content: string; path: string[]; level: number | undefined; types: string[] }[];
}
/** Whether a processed page has the title and chunks of the stored page. */
export function samePage(result: Pick<ScrapeResult, "title" | "chunks">, stored: StoredPage): boolean
```

- Titles compare as strings with `null`/`undefined` as `""`. A missing stored `path` or `types` compares as an empty list.
- A stored page with zero chunks is never equal (an empty page is handled by the `Empty` outcome).

`sitemapDates.ts`

```ts
export function parseSitemapDates(xml: string): Map<string, Date>   // comparableUrl(loc) -> date; entries without a readable <lastmod> are left out
export function openSitemapDates(library, version, state: { skip: boolean; marginMs: number; storedPages: { url: string; storedAt?: string | null }[] }): void
export function noteSitemapXml(library, version, xml: string): void          // adds the dates of one sitemap file; no state open -> does nothing
export function sitemapDateSkipsFetch(library, version, item: { url: string; identityUrl?: string }): boolean   // true only when the state allows skipping; records the skip
export function datedOlder(library, version, url: string): boolean           // the rule, whether or not skipping is allowed
export function skippedIdentity(library, version, queuedUrl: string): string | undefined  // the page a skipped URL stands for
export function takeSitemapDates(library, version): { dated: number; skipped: number } | null   // closes the state
```

- State is a module-level map keyed like `sitemapSeeds.ts` (normalized library and version).
- `storedAt` is SQLite's `YYYY-MM-DD HH:MM:SS` in UTC; an ISO string is accepted too. An unreadable `storedAt` means the page is fetched.
- `<lastmod>` accepts a date (`2026-11-10`, counted as `2026-11-11T00:00:00Z`) and a W3C date-time. `<url>` blocks are read with regular expressions, as `parseSitemap` reads `<loc>`; XML entities in `<loc>` are decoded the same way.
- `dated` counts stored pages with a date, `skipped` counts pages (identities), not fetches.

`freshness.ts`

```ts
export interface Freshness { checkedAt?: string; fullCheckAt?: string; sitemapDatesTrusted: boolean }
export function freshnessOf(file: IndexReportFile | null): Freshness            // the file's state, derived for files without one
export function nextFreshness(previous: Freshness, run: { kind: "index" | "refresh"; status: RunReport["status"]; finishedAt: Date; usedDates: boolean; contradicted: number }): Freshness | undefined
export function usesSitemapDates(freshness: Freshness, settings: Pick<RefreshConfig, "useSitemapDates" | "fullCheckDays">, now: Date): { used: true } | { used: false; notUsed: "setting" | "fullCheck" | "untrusted" }
export function checkedLine(checkedAt: Date, now: Date): string                  // "CHECKED: 2026-11-12 (7 days ago)" without a newline
export function checkedPhrase(checkedAt: Date, now: Date): string                // "2026-11-12 (7 days ago)"
```

- `freshnessOf` reads `file.refresh?.freshness`, else `file.index?.freshness`, else derives. A refresh report's state wins because it is written later; an index run replaces the file, so no stale refresh state survives it.
- `nextFreshness` for an index run: completed gives both times and trusted; otherwise `undefined`. For a refresh: see decision 4; `sitemapDatesTrusted` becomes false when the run completed with `contradicted > 0`.
- `usesSitemapDates`: `setting` when the setting is false, `untrusted` when not trusted, `fullCheck` when `fullCheckAt` is missing, unreadable or older than `fullCheckDays`.
- The zod schema of `freshness` is declared in `src/pageChecks/IndexReport.ts` with the rest of the file's schema; `freshness.ts` imports types only from there.

`RefreshScheduler.ts`

```ts
export interface RefreshSchedulerDeps {
  pipeline: Pick<IPipeline, "getJobs" | "enqueueRefreshJob">;
  docService: Pick<IDocumentManagement, "listLibraries">;
  reports: Pick<IndexReportFiles, "read">;
  settings: RefreshConfig;
  now?: () => Date;
}
export class RefreshScheduler {
  constructor(deps: RefreshSchedulerDeps)
  start(): void            // arms the first tick; does nothing when intervalHours is 0
  stop(): void
  tick(): Promise<string | null>   // the job id it started, or null; never throws
}
```

- `tick` logs `🔄 Scheduled refresh of <library>@<version or latest>: last checked <date>` when it starts one, and debug lines otherwise.
- A tick that is still running when the next timer fires is not run twice.

`index.ts`: exports the above and

```ts
export function startRefreshScheduler(config, deps: { pipeline; docService; enabled: boolean }, env?): RefreshScheduler | null
export function createCheckedAt(docService: Pick<IDocumentManagement, "findBestVersion">, config, env?): (library: string, version?: string | null) => Promise<Date | undefined>
```

`createCheckedAt` never rejects.

### Changes in `src/pageChecks/`

- `IndexReport.ts`: the optional schema parts of decision 4; `PageRecord.unchangedBy?: "siteAnswer" | "sameContent" | "sitemapDate"`; `RunContext` gets `sitemapDates?` and `freshness?`; `buildRunReport` fills `pages.unchangedBy` from the reduced records (`Unchanged` without `unchangedBy` counts as `siteAnswer`).
- `IngestionRun.ts`:
  - `IngestionJob.storedPages?: { url: string; storedAt?: string | null }[]` (the pages of a refresh queue, by identity).
  - A sixth constructor argument `upkeep?: { settings: RefreshConfig; storedPage: (library, version, url) => Promise<StoredPage | null> }`. Without it the run behaves as before this change.
  - On construction with `upkeep`: read the file, `freshnessOf`, and for a refresh `usesSitemapDates` and `openSitemapDates` (always opened for a refresh, with `skip` false when dates are not used, so contradictions are counted).
  - `check`: after the source title is noted and before the checker is consulted, compare; an equal page is recorded with `resultUrl`, outcome `Unchanged` and `unchangedBy: "sameContent"` and returned as `{ ...event, outcome: PageOutcome.Unchanged, result: null }`. A page that differs from an existing stored copy and for which `datedOlder` is true increments the contradictions.
  - An event that arrives as `Unchanged`: `skippedIdentity` tells whether the date skipped it; the record then has that identity as `resultUrl` and `unchangedBy: "sitemapDate"`, so the queued Markdown URL and the page URL count as one page.
  - `pagesIndexed` as in decision 1.
  - `finish`: `takeSitemapDates`, the `sitemapDates` part for a refresh, `nextFreshness`. A run that ends without `finish` writing leaves the state open; `begin` closes a leftover state as it does for `sitemapSeeds`.
- `index.ts`: `IngestionConfigSource` gets `refresh`; `createIngestion(config, env, store?)` takes an optional reader `{ findChunksByUrl(library, version, url) }` and builds `storedPage` from it (`DbPageChunk` rows to `StoredPage`: `title` of the first row, `metadata.path`, `metadata.level`, `metadata.types`; no rows gives `null`).
- `formatIndexReport.ts`: decision 7 and the `Last checked:` line; it takes `now` as an optional argument for the day count.

### Hooks in other files

| File | Change |
|---|---|
| `src/scraper/types.ts` (upstream) | `QueueItem.storedAt?: string \| null` with a comment |
| `src/pipeline/PipelineManager.ts` (upstream) | `enqueueRefreshJob` adds `storedAt: page.updated_at` to each queue item; `createIngestion(this.appConfig, process.env, this.store)` |
| `src/store/DocumentManagementService.ts` (upstream) | `updated_at` in the declared return type of `getPagesByVersionId` (the store already returns it) |
| `src/pipeline/PipelineWorker.ts` (upstream) | `begin` receives `storedPages` built from `scraperOptions.initialQueue` (`identityUrl ?? url`, `storedAt`) |
| `src/store/DocumentManagementService.ts` (upstream) | A public `findChunksByUrl(library, version, url)` that passes to the store, when no public reader of a page's chunks exists |
| `src/scraper/strategies/WebScraperStrategy.ts` (upstream) | `scrape`: the probe's fetch function also hands the fetched text to `noteSitemapXml`. `processItem`: before `fetchItemContent`, `if (!this.isRequestedRoot(item, options) && sitemapDateSkipsFetch(...)) return { url, links: [], queueItems: [...this.consumePendingLlmsTxtQueueItems(item, options), ...this.createSitemapQueueItems(item, options)], status: FetchStatus.NOT_MODIFIED }` (the seeds a 304 would also return) |
| `src/decision/rankingHeader.ts` | `AnswerHeaderState.checkedAt?: Date` and `now?: Date`; the line of decision 6 |
| `src/mcp/tools.ts`, `src/mcp/mcpServer.ts` (upstream) | `tools.checkedAt` from `createCheckedAt`; the `search_docs` handler awaits it once per response that will print a header and passes it to the three `rankingHeader` calls |
| `src/app/AppServer.ts` (upstream) | After `listen`: `this.refreshScheduler = startRefreshScheduler(...)`; first thing in `stop`: `this.refreshScheduler?.stop()` |
| `src/fork/config.ts` | Lists the `refresh` section |
| `test/setup-env.ts` (upstream) | `DOCS_MCP_REFRESH_INTERVAL_HOURS=0`, so no test server schedules |

Each hook in an upstream file is marked with a `// Fork:` comment that says what it is for.

## Risks / Trade-offs

- [A scheduled refresh removes pages that answer 404] → Unchanged from a manual refresh, but nobody is watching. The report lists removed pages; `intervalHours: 0` turns the schedule off. A guard against mass removal is not part of this change.
- [A redeploy interrupts a scheduled refresh] → Stored pages are written one at a time, so the index stays usable. A version left in a state other than completed is not picked by the scheduler; what upstream's job recovery does with it is recorded in the check on a running server.
- [Wrong sitemap dates keep a page stale] → At most `fullCheckDays`, and dates are dropped for the version at the first contradiction. `useSitemapDates: false` turns them off.
- [A page that never changes is never checked by the page checks] → A new index run checks it. Stated in the guide.
- [Two server processes on one store both schedule] → Each sees the other's job only when they share a pipeline; with separate embedded pipelines a version can be refreshed twice. The second refresh finds every page unchanged.
- [The comparison reads every stored page once per run] → One indexed query per page; measured in the check on a running server.
- [The first scheduled pass after an upgrade refreshes every library] → One at a time, and unchanged pages cost a fetch each.

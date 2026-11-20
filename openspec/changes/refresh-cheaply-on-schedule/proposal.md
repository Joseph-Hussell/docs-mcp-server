## Why

An indexed library goes stale unless someone asks for a refresh, and a refresh today costs as much as indexing the library again. A refresh skips a page only when the site answers "not modified" to the stored ETag. Many documentation sites send no ETag: Neon sends none, Supabase sends none for its Markdown files. Every page is then fetched, split, embedded and written again although nothing changed. Nothing tells the caller of `search_docs` how old the text is.

Measured on 2026-11-19 on a section of the Neon documentation (38 pages, 293 chunks) that had been indexed one hour earlier:

- The refresh took 388 s and reported 38 pages updated, 0 unchanged. It made 72 fetches (each page under its page URL and under its Markdown URL) and embedded every chunk again.
- Fetching is not the slow part: 68 of the 72 fetches were done 14 s after the job started. In a second, time-stamped refresh (361 s), 347 s were four waits of 78 to 91 s on embedding requests for one page with a chunk the embedding model refuses as too large.
- The sitemap of that site dates 1,345 of its 1,648 page URLs (`<lastmod>`). Prisma's and Next.js's sitemaps carry dates too; Supabase's does not.

## What Changes

- Before a fetched page is checked or stored, its chunks and title are compared with what is stored for that page. When they are equal the page is reported as unchanged and nothing is written or embedded. This applies to every run, so a page that a site serves under two URLs is embedded once.
- On a refresh, a stored page that the sitemap dates as older than its stored copy is not fetched. At least every `fullCheckDays` days a refresh ignores the dates and fetches every stored page. A page that changed although its date says otherwise is counted, and the dates are then not used for that version again.
- A server that runs indexing jobs refreshes each library version on an interval (`refresh.intervalHours`, 168 by default, 0 turns it off): one refresh at a time, only while no other job is queued or running, the longest unchecked version first.
- A `search_docs` response that carries the fork's header states when the library was last checked: `CHECKED: 2026-11-12 (7 days ago)`. `get_index_report` states the same date.
- The index report says why pages were unchanged (the site's answer, same content, not fetched because of the sitemap date) and whether sitemap dates were used.
- Add a `refresh` configuration section.

Out of scope: `If-Modified-Since` requests; a schedule per library; finding out that a library has published a new version; refreshing libraries indexed from local files or uploads on the schedule; any change to how a refresh treats a page that answers "not found" (it is removed, as today).

With no model configured, `search_docs` output stays byte for byte upstream's: the `CHECKED` line is part of the header, and the header is printed only when a stage of the fork has something to say.

## Capabilities

### New Capabilities

- `library-freshness`: content comparison at indexing, sitemap dates on a refresh, scheduled refresh, the date of the last check in `search_docs` and in the index report.

### Modified Capabilities

_None._

## Impact

- New code: `src/refresh/` (page comparison, sitemap dates, the state of a version's checks, the scheduler, the `refresh` section) with tests beside each file.
- Affected code: `src/pageChecks/IngestionRun.ts`, `IndexReport.ts`, `formatIndexReport.ts`, `index.ts` (the run compares pages and records why a page is unchanged); `src/pipeline/PipelineManager.ts` and `PipelineWorker.ts` (the stored time of each page reaches the queue and the run); `src/scraper/types.ts` (one optional field on a queue item); `src/scraper/strategies/WebScraperStrategy.ts` (the sitemap's text is noted, a dated page is not fetched); `src/store/DocumentManagementService.ts` (reads a page's stored chunks); `src/decision/rankingHeader.ts`, `src/mcp/mcpServer.ts`, `src/mcp/tools.ts` (the `CHECKED` line); `src/app/AppServer.ts` (starts and stops the scheduler); `src/fork/config.ts`.
- Affected docs: `docs/setup/configuration.md`, `docs/guides/index-report.md`, new `docs/guides/refresh.md`.
- No dependency changes, no database migration. The time of a version's last check is kept in its report file.
- A server with indexed libraries starts refreshing them without being asked, 5 minutes after it starts. A refresh removes stored pages that answer "not found", so a site that moves its documentation empties the library at the next scheduled refresh, as a manual refresh does today.

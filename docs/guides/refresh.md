# Refresh

A refresh checks a stored library version against its site: it fetches the stored pages again, stores the pages that changed, removes the pages that are gone, and adds pages that are new. `refresh_version` starts one; a server that runs indexing jobs also starts one by itself for each version whose last check is older than `refresh.intervalHours` (a week by default).

A refresh of a library that did not change costs the fetches and nothing else: an unchanged page is not split into new rows, embedded or written again. Where the site's sitemap dates its pages, a refresh does not fetch the pages that are older than their stored copy.

## What a Refresh Compares

Each stored page is requested with the ETag the site sent when it was stored. A site that answers "not modified" (HTTP 304) has the page counted as unchanged.

A page the site sends again is processed into a title and chunks, and before anything is stored they are compared with the stored copy of the page: the title, and for every chunk in order its text, section path, section level and content types. These are exactly what is embedded and indexed. When all are equal, the page is unchanged: nothing is written, no embedding is requested, the page check is not asked, and the stored chunks keep their embeddings and their marks for text addressed to AI agents. A change of the page that does not change its chunks, such as new markup or scripts, costs nothing.

The comparison runs in every index and refresh run, not only a refresh. A site that serves the same page under two URLs (a page and its Markdown file) has it embedded once per run: the second copy equals the first and is reported as unchanged.

A page that differs in one chunk is checked and stored as a page without a stored copy is. When the stored copy cannot be read, the page is checked and stored as before.

## When a Page Is Not Fetched

On a refresh, a stored page is not fetched when the site's sitemap gives it a last-modified date (`<lastmod>`) that lies before the time its stored copy was written by at least `refresh.sitemapDateMarginHours` (24 hours by default). Such a page is reported as unchanged, not fetched.

- A date without a time counts as the end of that day (UTC): `2026-11-10` stands for `2026-11-11T00:00:00Z`.
- The version's source URL is always fetched.
- A page without a readable date, a date in the future, and a URL the version does not store are fetched.
- The sitemap is read when `scraper.useSitemap` is on. Its URLs are still queued when the page that queues them is not fetched.

```mermaid
flowchart TD
    A[Stored page in the refresh queue] --> B{Source URL}
    B -- yes --> F[Fetch]
    B -- no --> C{Sitemap dates used in this refresh}
    C -- no --> F
    C -- yes --> D{Sitemap date plus margin before the stored copy}
    D -- no --> F
    D -- yes --> U[Unchanged, not fetched]
    F --> G{Site answers not modified}
    G -- yes --> U2[Unchanged, not modified]
    G -- no --> H{Title and chunks equal the stored copy}
    H -- yes --> U3[Unchanged, same content]
    H -- no --> S[Check and store the page]
```

## The Full Check and What a Contradiction Does

A sitemap date can be wrong. A refresh therefore ignores the dates and fetches every stored page (a full check) when the version's last full check ended more than `refresh.fullCheckDays` days ago (30 by default). An index run counts as a full check, and so does a refresh that did not use dates.

Every refresh, full check or not, compares each fetched page that has a stored copy. A stored page that is fetched again from the address it was stored from and has changed, although its sitemap date lies before its stored copy by the margin, contradicts its date. When a completed refresh counts one, the version's sitemap dates are not used again: later refreshes fetch every stored page until the version is indexed anew with `scrape_docs`. A wrong date therefore keeps a page stale for at most `fullCheckDays`.

`refresh.useSitemapDates: false` turns the dates off for every version.

## The Schedule

A server that runs indexing jobs itself and is not read-only refreshes its libraries without a request. The scheduler first looks `refresh.startupDelayMinutes` after the server starts (5 by default) and then every `refresh.tickMinutes` (15 by default). Each time it:

1. does nothing while any job is queued, running or being cancelled;
2. takes the completed library versions indexed from an `http` or `https` URL;
3. finds the due ones: the last completed index or refresh run ended more than `refresh.intervalHours` ago (the version's indexing time stands in for a version without a report), and the last attempt ended more than `refresh.retryHours` ago (24 by default, or the interval when that is shorter);
4. starts a refresh of the due version checked longest ago.

One refresh runs at a time; the next due version is refreshed after it has ended. An attempt that did not complete, such as a failed refresh, waits `retryHours` before the version is tried again. The timers never keep the process alive.

`refresh.intervalHours: 0` turns the schedule off. One-shot CLI commands do not schedule, and neither does a server that sends its jobs to a separate worker process: the worker process schedules instead.

## The `CHECKED` Line

A `search_docs` response that carries a header states when the searched library version was last checked: the end of its last completed index or refresh run, as a UTC date and whole days since.

```
MODE: ranked
CHECKED: 2026-11-12 (7 days ago)
ANSWER_IN_SOURCES: yes (0.93)
BEST_SOURCE: https://neon.com/docs/introduction/branching (0.84)
ALL_PARTS_IN_SOURCES: yes (0.81)
```

The line comes after the `LIBRARY` and `ALSO_SEARCHED` lines and reads `(today)` or `(1 day ago)` for recent checks. A failed refresh does not move the date. The line is left out when no completed run of the version is on record, and it never makes a header appear: a response that has no header for another reason (no decision model, no answer model, no fallback note and no result with text addressed to AI agents) is unchanged. For a response that also searched other libraries of a family, the line is about the library named first. `get_index_report` states the same date as `Last checked:`; [Index Report](index-report.md) shows the report's refresh lines.

## Settings

The `refresh` section holds the interval, the scheduler's timing, the retry wait, the sitemap-date switch and margin, and the full-check age. [Configuration](../setup/configuration.md#refresh-refresh) lists them with their ranges.

The state of a version's checks (the last check, the last full check, whether its sitemap dates are trusted) is kept in the version's report file, so it needs no database change and survives a restart.

## Limits

- A refresh removes the stored pages that answer "not found". A site that moves its documentation empties the library at the next refresh, scheduled or not; the report lists the removed pages.
- Libraries indexed from local files or uploads are not refreshed on the schedule.
- An unchanged page is not checked again by the page checks. A page indexed before a decision model was configured is checked when the library is indexed anew.
- A server that sends its jobs to a separate worker does not schedule; the worker does, and writes the reports to its own report directory.
- Two server processes with separate pipelines on one store can both refresh a version; the second refresh finds every page unchanged.
- The first scheduled pass after an upgrade refreshes every library once, one at a time.

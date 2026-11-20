## ADDED Requirements

### Requirement: Unchanged pages are not written again
Before a fetched page is checked or stored, the system SHALL compare its title and its chunks (text, section path, section level and types, in order) with those stored for the same page URL in the same library version. When all are equal, the page SHALL be reported as unchanged: nothing SHALL be written, no embedding and no page check SHALL be requested, and the stored chunks SHALL keep their embeddings and marks.

#### Scenario: Refresh of a page that did not change
- **WHEN** a refresh fetches a stored page and its title and chunks equal the stored ones
- **THEN** the page SHALL be reported as unchanged
- **AND** no embedding request SHALL be made for it

#### Scenario: Refresh of a page that changed
- **WHEN** one chunk of a fetched page differs from the stored chunk
- **THEN** the page SHALL be checked and stored as a page without a stored copy is

#### Scenario: Page served under two URLs
- **WHEN** a run has stored a page and then fetches the same page under a second URL with the same title and chunks
- **THEN** the second fetch SHALL be reported as unchanged
- **AND** the report SHALL count the page once, as stored

#### Scenario: Stored page cannot be read
- **WHEN** reading the stored chunks fails
- **THEN** the page SHALL be checked and stored as before

### Requirement: Sitemap dates skip the fetch on a refresh
On a refresh, a stored page SHALL NOT be fetched when the site's sitemap gives the page a last-modified date that lies earlier than the time its stored copy was written by at least a configurable margin. Such a page SHALL be reported as unchanged. The source URL of the version SHALL always be fetched. A page without a readable sitemap date and a page that is not stored SHALL be fetched.

#### Scenario: Page dated before its stored copy
- **WHEN** the sitemap dates a page 2026-11-01 and its stored copy was written on 2026-11-10
- **THEN** the refresh SHALL NOT fetch the page
- **AND** the report SHALL count it as unchanged, not fetched

#### Scenario: Page dated after its stored copy
- **WHEN** the sitemap dates a page 2026-11-15 and its stored copy was written on 2026-11-10
- **THEN** the refresh SHALL fetch the page

#### Scenario: Date within the margin
- **WHEN** the sitemap dates a page 2026-11-10 and its stored copy was written on 2026-11-10 at 18:00 UTC
- **THEN** the refresh SHALL fetch the page

#### Scenario: New page in the sitemap
- **WHEN** the sitemap lists a URL that is not stored
- **THEN** the refresh SHALL fetch it

#### Scenario: Sitemap dates turned off
- **WHEN** `refresh.useSitemapDates` is false
- **THEN** every stored page SHALL be fetched

### Requirement: Sitemap dates are verified
A refresh SHALL ignore sitemap dates and fetch every stored page (a full check) when the version's last full check is older than a configurable number of days. When a fetched page has changed although its sitemap date lies before its stored copy by the margin, the run SHALL count the page, and when a completed run has counted one, sitemap dates SHALL NOT be used for that version until it is indexed anew.

#### Scenario: Full check is due
- **WHEN** the last full check of a version ended 31 days ago and `refresh.fullCheckDays` is 30
- **THEN** the refresh SHALL fetch every stored page
- **AND** the report SHALL say that sitemap dates were not used because a full check was due

#### Scenario: A page changed without a newer date
- **WHEN** a full check finds a changed page whose sitemap date is older than its stored copy
- **THEN** the report SHALL count the page as contradicting its date
- **AND** later refreshes of the version SHALL fetch every stored page

#### Scenario: Indexed anew
- **WHEN** a version whose dates were contradicted is indexed again with `scrape_docs`
- **THEN** its next refresh MAY use sitemap dates

### Requirement: Libraries are refreshed on a schedule
A server that runs indexing jobs and is not read-only SHALL refresh, without a request, each completed library version indexed from an http or https URL whose last completed check is older than `refresh.intervalHours`. It SHALL start one refresh at a time, only while no job is queued or running, the longest unchecked version first, and SHALL NOT start a refresh of a version within `refresh.retryHours` of its last attempt. An interval of 0 SHALL turn scheduled refresh off.

#### Scenario: Version is due
- **WHEN** a version was last checked 8 days ago, the interval is 168 hours and no job is queued or running
- **THEN** the server SHALL start a refresh of that version

#### Scenario: A job is running
- **WHEN** a version is due and another job is running
- **THEN** no refresh SHALL be started until no job is queued or running

#### Scenario: Two versions are due
- **WHEN** two versions are due
- **THEN** the one checked longer ago SHALL be refreshed first, and the other after that refresh has ended

#### Scenario: Refresh failed
- **WHEN** the scheduled refresh of a version failed 2 hours ago and `refresh.retryHours` is 24
- **THEN** no refresh of that version SHALL be started

#### Scenario: Library indexed from a local file
- **WHEN** a version's source URL starts with `file://`
- **THEN** the schedule SHALL NOT refresh it

#### Scenario: Schedule turned off
- **WHEN** `refresh.intervalHours` is 0
- **THEN** no refresh SHALL be started without a request

#### Scenario: Server that delegates indexing
- **WHEN** a server sends its indexing jobs to a separate worker process, or runs read-only
- **THEN** that server SHALL NOT schedule refreshes

### Requirement: Responses state when the library was last checked
A `search_docs` response that carries a header SHALL include a line with the date of the last completed index or refresh run of the searched library version and the number of days since. The line SHALL be left out when no run of the version is on record. A response that would carry no header SHALL stay unchanged. `get_index_report` SHALL state the same date.

#### Scenario: Ranked response
- **WHEN** a ranked response is returned for a version last checked on 2026-11-12 and today is 2026-11-19
- **THEN** the header SHALL contain `CHECKED: 2026-11-12 (7 days ago)`

#### Scenario: Checked today
- **WHEN** the last completed run ended today
- **THEN** the line SHALL read `CHECKED: <date> (today)`

#### Scenario: Last refresh failed
- **WHEN** the last refresh failed and the refresh before it completed on 2026-11-12
- **THEN** the line SHALL state 2026-11-12

#### Scenario: No model configured
- **WHEN** no decision model and no answer model is configured and the search does not fall back
- **THEN** the response SHALL be byte for byte the response without this capability

### Requirement: The report says why pages are unchanged
The report of a run SHALL state how many pages were unchanged because the site answered "not modified", because their content equals the stored content, and because their sitemap date made the fetch unnecessary. The report of a refresh SHALL state whether sitemap dates were used, the reason when they were not, how many stored pages the sitemap dates, and how many pages contradicted their date.

#### Scenario: Refresh that used dates
- **WHEN** a refresh skipped 30 pages by date and found 7 fetched pages equal and 1 changed
- **THEN** the report SHALL read `1 updated, 37 unchanged (7 same content, 30 not fetched)`
- **AND** it SHALL state that sitemap dates were used and how many stored pages are dated

#### Scenario: Report written before this capability
- **WHEN** a report file written before this capability is read
- **THEN** it SHALL be read without error, and the date of the last check SHALL be taken from its completed runs

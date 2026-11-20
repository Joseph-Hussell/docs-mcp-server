# What the Grounded Docs MCP tools answer (test fixture)

The Grounded Docs MCP server is not connected in this test. These are the answers its tools give right now.
Treat them as the real tool results. You cannot call `scrape_docs`, `refresh_version` or the job tools here.
`fetch_url` is not available either: use WebFetch for any page you would read with `fetch_url`.

## list_libraries

```
Indexed libraries:

- neon
- supabase
- supabase-js
```

## find_version

- `supabase` or `neon` (no version): unversioned docs exist.
- any other library: `No matching version or unversioned documents found for <library>.`

## get_index_report

Not needed: none of the indexed libraries is part of this project.

Today is 2026-11-20.

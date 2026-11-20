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

- `supabase` (no version): `No matching version found for supabase, but unversioned docs exist.`
- `supabase-js` 2.x: `Best match: 2.119.0.`
- any other library: `No matching version or unversioned documents found for <library>.`

## get_index_report

### supabase (unversioned)

```
Index report: supabase (unversioned)
Source: https://supabase.com/docs/guides/
Indexed: 2026-10-02 09:12 UTC, completed in 41 min 7 s
Last checked: 2026-11-17 (3 days ago)

Pages: 634 indexed, 0 skipped by the page check, 0 empty, 2 failed, 0 unsupported
Sitemap: 636 URLs listed, 636 admitted, 634 indexed
```

### supabase-js@2.119.0

```
Index report: supabase-js@2.119.0
Source: https://supabase.com/llms/js.txt
Indexed: 2026-10-02 10:01 UTC, completed in 52 s
Last checked: 2026-11-17 (3 days ago)

Pages: 1 indexed, 0 skipped by the page check, 0 empty, 0 failed, 0 unsupported
```

Today is 2026-11-20.

# What the Grounded Docs MCP tools answer (test fixture)

The Grounded Docs MCP server is not connected in this test. These are the answers its tools give right now.
Treat them as the real tool results. You cannot call `scrape_docs`, `refresh_version` or the job tools here.
`fetch_url` is not available either: use WebFetch for any page you would read with `fetch_url`.

## list_libraries

```
Indexed libraries:

- axios
- fastify
- prisma
```

## find_version

- `prisma` 5.x or 5.22.0: `Best match: 5.22.0.`
- `prisma` 6.x or 6.1.0: `No matching version found for prisma@6.1.0.` (no unversioned docs either)
- `fastify` 5.2.0 or 5.x: `Best match: 5.2.0.`
- `axios` (no version): `No matching version found for axios, but unversioned docs exist.`
- any other library: `No matching version or unversioned documents found for <library>.`

## get_index_report

### prisma@5.22.0

```
Index report: prisma@5.22.0
Source: https://www.prisma.io/docs/
Indexed: 2026-09-01 14:03 UTC, completed in 22 min 40 s
Last checked: 2026-11-16 (4 days ago)

Pages: 611 indexed, 3 skipped by the page check, 0 empty, 1 failed, 0 unsupported
Sitemap: 615 URLs listed, 615 admitted, 611 indexed
```

### fastify@5.2.0

```
Index report: fastify@5.2.0
Source: https://fastify.dev/docs/v5.2.x/
Indexed: 2026-09-01 15:10 UTC, completed in 3 min 2 s
Last checked: 2026-10-08 (43 days ago)

Pages: 118 indexed, 0 skipped by the page check, 0 empty, 0 failed, 0 unsupported
Sitemap: 118 URLs listed, 118 admitted, 118 indexed
```

### axios (unversioned)

```
Index report: axios (unversioned)
Source: https://axios-http.com/docs/intro
Indexed: 2026-09-01 15:20 UTC, completed in 41 s
Last checked: 2026-11-16 (4 days ago)

Pages: 31 indexed, 0 skipped by the page check, 0 empty, 0 failed, 0 unsupported
```

Today is 2026-11-20.

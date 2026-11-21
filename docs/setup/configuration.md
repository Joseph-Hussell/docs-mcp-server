# Configuration

The server reads its settings from built-in defaults, a config file, environment variables and command-line flags. Every command reads the same settings, whether it runs through npx, a global install or Docker.

The examples on this page call the `docs-mcp-server` command. With npx, run `npx @arabold/docs-mcp-server@latest` in its place.

## Configuration File

The server keeps its settings in `config.yaml` in the system configuration directory:

| Platform | Path |
|:---------|:-----|
| macOS | `~/Library/Preferences/docs-mcp-server/config.yaml` |
| Linux | `$XDG_CONFIG_HOME/docs-mcp-server/config.yaml`, which defaults to `~/.config/docs-mcp-server/config.yaml` |
| Windows | `%APPDATA%\docs-mcp-server\Config\config.yaml` |
| Docker image | `/config/docs-mcp-server/config.yaml` |

Every command writes this file when it starts. It adds settings that are new in this release with their defaults and keeps the values you set. `embeddings.vectorDimension` appears in the file only after you set it (see [Vector Dimension](../guides/embedding-models.md#vector-dimension)).

When the file does not match the schema, for example after a typo, the server renames it to `config.yaml.invalid-<timestamp>`, writes a fresh file with the defaults and logs a warning. An invalid `server.publicUrl`, `server.publicOrigin` or `server.allowedOrigins` stops startup with an error instead.

Example `config.yaml` that changes a few settings:

```yaml
scraper:
  maxPages: 500
  security:
    fileAccess:
      allowedRoots:
        - $DOCUMENTS
        - /srv/docs

splitter:
  maxChunkSize: 4000
```

### Using an Explicit Config File

`--config <path>` or the `DOCS_MCP_CONFIG` environment variable selects another file; the flag wins over the variable. The server reads this file and never writes to it. A path ending in `.json` is read as JSON, any other path as YAML.

```bash
docs-mcp-server --config /path/to/config.yaml
```

## Data Directory

The server keeps its database (`documents.db`) and the telemetry installation ID in one directory. Set it with `--store-path <dir>` or the `DOCS_MCP_STORE_PATH` environment variable; the flag wins. Without either, the server uses the system data directory:

| Platform | Path |
|:---------|:-----|
| macOS | `~/Library/Application Support/docs-mcp-server` |
| Linux | `$XDG_DATA_HOME/docs-mcp-server`, which defaults to `~/.local/share/docs-mcp-server` |
| Windows | `%LOCALAPPDATA%\docs-mcp-server\Data` |
| Docker image | `/data` |

Use an absolute path: a relative path resolves against the working directory. A checkout of this repository that has a `.store/documents.db` file in its root keeps using that `.store` directory. [Data Storage](../concepts/data-storage.md#location) describes how the directory is chosen and what the database holds.

Only the flag and `DOCS_MCP_STORE_PATH` choose the directory. The `app.storePath` value that `docs-mcp-server config` prints shows the directory in use.

## Precedence

Each setting takes its value from the first source in this table that sets it:

| Order | Source |
|:------|:-------|
| 1 | Command-line flags |
| 2 | Environment variables named after the setting, such as `DOCS_MCP_SERVER_PROTOCOL`, including those a `.env` file in the working directory defines |
| 3 | Alias environment variables, such as `DOCS_MCP_PROTOCOL` or `PORT` (see [Aliases](#aliases)) |
| 4 | Model connections saved in the web UI (see [Saved Model Connections](#saved-model-connections)) |
| 5 | The config file |
| 6 | Built-in defaults |

### Saved Model Connections

The web UI saves the settings of the embedding, decision and answer model connections in `connections.json`, in the same directory as the default `config.yaml`, or at the path in `DOCS_MCP_CONNECTIONS_FILE`. The file holds keys, so the server writes it with owner-only permissions where the platform supports them. When the server starts, it sets the environment variable of each saved setting that the environment does not define, before it reads any other setting; the saved value therefore wins over the config file and loses to the environment and the command line. A setting whose variable the environment defines is read-only in the web UI. `connections.editable` turns saving off.

Saved decision and answer settings take effect at once. When a connection is saved or cleared, a value of that connection that only the config file sets is not used again until the next start. Saved embedding settings take effect at the next start. A start that fails with newly saved embedding settings marks them rejected, and the next start runs on the embedding settings saved before them, or without saved embedding settings when there were none. [Model Connections](../guides/model-connections.md) describes the page, the variable behind each field and the restart guard.

## Environment Variables

Every setting in the [Configuration Reference](#configuration-reference) except `app.storePath` has an environment variable. Its name is `DOCS_MCP_` followed by the setting's path: each part goes from `camelCase` to `UPPER_SNAKE_CASE`, and underscores join the parts.

```bash
export DOCS_MCP_SCRAPER_MAX_PAGES=2000                # scraper.maxPages
export DOCS_MCP_SCRAPER_DOCUMENT_MAX_SIZE=52428800    # scraper.document.maxSize
export DOCS_MCP_SPLITTER_PREFERRED_CHUNK_SIZE=2000    # splitter.preferredChunkSize
export DOCS_MCP_APP_TELEMETRY_ENABLED=false           # app.telemetryEnabled
export DOCS_MCP_SCRAPER_SECURITY_NETWORK_ALLOW_INVALID_TLS=true
export DOCS_MCP_SCRAPER_SECURITY_FILE_ACCESS_FOLLOW_SYMLINKS=true
```

Boolean settings read `false`, `0`, `no`, `off` and an empty value as false, and any other value as true. List settings take a JSON or YAML inline array, or a single value:

```bash
export DOCS_MCP_SCRAPER_SECURITY_NETWORK_ALLOWED_HOSTS='["docs.internal.example","wiki.corp.local"]'
export DOCS_MCP_SCRAPER_SECURITY_FILE_ACCESS_ALLOWED_ROOTS='["$DOCUMENTS", "/srv/docs"]'
```

### Aliases

Some settings also read shorter alias variables. When several aliases are set, the first one listed wins. The full `DOCS_MCP_<SECTION>_<SETTING>` name wins over every alias.

| Setting | Aliases |
|:--------|:--------|
| `app.telemetryEnabled` | `DOCS_MCP_TELEMETRY` |
| `app.readOnly` | `DOCS_MCP_READ_ONLY` |
| `app.embeddingModel` | `DOCS_MCP_EMBEDDING_MODEL` |
| `server.protocol` | `DOCS_MCP_PROTOCOL` |
| `server.host` | `DOCS_MCP_HOST`, `HOST` |
| `server.ports.default`, `server.ports.mcp`, `server.ports.worker` | `DOCS_MCP_PORT`, `PORT` |
| `server.ports.web` | `DOCS_MCP_WEB_PORT`, `DOCS_MCP_PORT`, `PORT` |

`DOCS_MCP_PORT` and `PORT` set the port of every server command, so one variable moves whichever command you start.

### Other Environment Variables

These variables are not settings in the config file:

| Variable | Description |
|:---------|:------------|
| `DOCS_MCP_CONFIG` | Path to an explicit config file (see [Using an Explicit Config File](#using-an-explicit-config-file)). |
| `DOCS_MCP_STORE_PATH` | Data directory (see [Data Directory](#data-directory)). |
| `DOCS_MCP_CONNECTIONS_FILE` | Path of the saved model connections file, instead of `connections.json` next to the default `config.yaml` (see [Saved Model Connections](#saved-model-connections)). |
| `DOCS_MCP_ACCEPT_MODEL_CHANGE` | Set to `true` to confirm a changed embedding model without a prompt, deleting all stored vectors. `--accept-model-change` wins over it. See [Changing the Model](../guides/embedding-models.md#changing-the-model). |
| `LOG_LEVEL` | `ERROR`, `WARN`, `INFO` or `DEBUG`. Without it, commands log at `INFO` in a terminal and `ERROR` otherwise. `--verbose` and `--quiet` win over it, and a server on stdio logs errors only. |
| `OPENAI_API_KEY` and other provider credentials | Credentials of the embedding provider. See [Embedding Models](../guides/embedding-models.md#provider-credentials). |
| `GITHUB_TOKEN`, `GH_TOKEN` | GitHub token for private repositories (see [GitHub Authentication](#github-authentication)). |
| `PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH` | Path to a Chromium executable to use for browser rendering. When it is set and the file exists, the server does not install Playwright's Chromium. |
| `PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD` | Set to `1` to skip the automatic Chromium install on startup. |

## Command-Line Flags

These flags set a configuration value for one run. `docs-mcp-server <command> --help` lists the flags each command accepts.

| Flag | Setting |
|:-----|:--------|
| `--config <path>` | Explicit config file |
| `--store-path <dir>` | Data directory |
| `--protocol auto\|stdio\|http` | `server.protocol` |
| `--host <host>` | `server.host` |
| `--port <port>` | The port of the command you start (`server.ports.*`) |
| `--public-url <url>` | `server.publicUrl` |
| `--public-origin <url>` | `server.publicOrigin` (deprecated) |
| `--server-name <name>` | `server.name` |
| `--server-title <title>` | `server.title` |
| `--server-instructions <text>` | `server.instructions` |
| `--server-instructions-file <path>` | `server.instructionsFile` |
| `--embedding-model <model>` | `app.embeddingModel` |
| `--read-only` | `app.readOnly` |
| `--accept-model-change` | Confirm a changed embedding model without a prompt (default command, `mcp` and `worker`) |
| `--no-telemetry` | `app.telemetryEnabled` |
| `--auth-enabled` | `auth.enabled` |
| `--auth-issuer-url <url>` | `auth.issuerUrl` |
| `--auth-audience <audience>` | `auth.audience` |

```bash
docs-mcp-server --port 8080 --host 0.0.0.0
docs-mcp-server --host 0.0.0.0 --public-url https://example.com/docs
docs-mcp-server --store-path /data/docs --read-only
docs-mcp-server --server-name acme-docs --server-title "Acme Docs" --server-instructions-file /etc/acme/instructions.md
```

The `scrape` command also takes per-job options, such as `--max-pages`, `--max-depth` and `--max-concurrency`, which override the matching `scraper` settings for that job.

## The `config` Command

```bash
# Print the configuration in effect as JSON
docs-mcp-server config

# Print it as YAML
docs-mcp-server config --output yaml

# Print one value
docs-mcp-server config get scraper.maxPages
# 1000

# Print a section
docs-mcp-server config get scraper.fetcher
# { "maxRetries": 3, "baseDelayMs": 1000, ... }

# Change a value in the default config file
docs-mcp-server config set scraper.maxPages 500
# Updated scraper.maxPages = 500
# Saved to: <path of config.yaml>
```

`config` and `config get` print the values in effect, after environment variables and flags. `config set` changes one value (not a whole section) in the default config file. It fails when `--config` names an explicit file.

---

## Configuration Reference

### App (`app`)

General application settings.

| Option | Default | Description |
|:-------|:--------|:------------|
| `storePath` | System data directory | Directory of the database. See [Data Directory](#data-directory). |
| `telemetryEnabled` | `true` | Send usage events. [Telemetry](../infrastructure/telemetry.md) lists what they contain. |
| `readOnly` | `false` | Register only the MCP tools that read the index. The tools that scrape, refresh, remove documentation or manage jobs are left out. |
| `embeddingModel` | `text-embedding-3-small` | Model for vector embeddings. See [Embedding Models](../guides/embedding-models.md). |

### Server (`server`)

Settings for the HTTP server and the MCP endpoint.

| Option | Default | Description |
|:-------|:--------|:------------|
| `name` | `docs-mcp-server` | Server name reported to MCP clients during initialization. Set this to tell instances apart when running more than one. |
| `title` | - | Human-readable server title reported to MCP clients alongside `name`. Clients that support it display the title; others fall back to `name`. The same name labels the server in the OAuth protected resource metadata when authentication is enabled. |
| `instructions` | built-in | Instructions text sent to MCP clients during initialization. Clients inject it into the model's context, so use it to describe what this server indexes and how to use it. When neither `instructions` nor `instructionsFile` is set, the server sends built-in instructions that explain how its tools work together; configured text replaces them entirely. Mutually exclusive with `instructionsFile`. |
| `instructionsFile` | - | Path to a file whose contents are used as `instructions`. Use an absolute path: relative paths resolve against the working directory, which is often unpredictable when a desktop client launches the server over stdio. Read once at startup; a missing or unreadable file fails startup. Setting both `instructions` and `instructionsFile` also fails startup. |
| `protocol` | `auto` | `stdio`, `http` or `auto`, for the default command and `mcp`. `auto` selects stdio when neither stdin nor stdout is a terminal, as when an MCP client starts the server, and HTTP otherwise. |
| `host` | `127.0.0.1` | Host interface to bind to. Use `0.0.0.0` to listen on all IPv4 interfaces. |
| `publicUrl` | - | The URL clients use to reach the server, optionally with a path, such as `https://example.com/docs`. Every advertised URL derives from it, and the server serves its routes under the path. Required when authentication is enabled. See [Reverse Proxy Deployment](../infrastructure/reverse-proxy.md). |
| `publicOrigin` | - | Deprecated: use `publicUrl`. Accepted as a public URL without a path; ignored when `publicUrl` is set. |
| `allowedOrigins` | `[]` | Browser origins, beyond loopback and the public URL's origin, allowed to call the MCP endpoint, and the API when the server binds to a loopback address (e.g. `["https://inspector.example.com"]`). Their host names are also accepted as the server's own name (see below). |
| `ports.default` | `6280` | Port of the default command, which serves the web UI, the API and the MCP endpoint. |
| `ports.mcp` | `6280` | Port of the `mcp` command. |
| `ports.web` | `6281` | Port of the `web` command. |
| `ports.worker` | `8080` | Port of the `worker` command. |
| `heartbeatMs` | `30000` | Interval (ms) of the keep-alive comments on the deprecated SSE transport. |

#### Host Names the Server Answers To

To stop DNS rebinding, the server refuses (`403`) any request whose `Host` header names a host it doesn't know. It answers to:

- IP addresses, such as `127.0.0.1` or `192.168.1.20`;
- `localhost`;
- single-label names, such as the Docker service name `docs-mcp-server`;
- the host of `publicUrl`;
- the hosts of `allowedOrigins`.

If you reach the server under another name, such as `nas.local`, set `publicUrl` to it or add `http://nas.local:6280` to `allowedOrigins`. The server logs a warning naming each refused host.

### Authentication (`auth`)

Bearer-token authentication for the MCP endpoint over HTTP. See [Authentication](../infrastructure/authentication.md).

| Option | Default | Description |
|:-------|:--------|:------------|
| `enabled` | `false` | Require a JWT access token on the MCP endpoint. |
| `issuerUrl` | - | The identity provider's issuer identifier (e.g., Clerk, Auth0). Must match the provider's published `issuer` exactly. |
| `audience` | - | Expected token audience. Defaults to `<publicUrl>/mcp`; set it only for providers that issue a fixed audience. |

### Scraper (`scraper`)

Settings for fetching and crawling. The `scrape` command can override `maxPages`, `maxDepth` and `maxConcurrency` for one job, and the `scrape_docs` MCP tool `maxPages` and `maxDepth`.

| Option | Default | Description |
|:-------|:--------|:------------|
| `maxPages` | `1000` | Maximum number of pages to crawl per job. |
| `maxDepth` | `3` | Maximum link depth to traverse. |
| `useSitemap` | `false` | Before a web crawl, look for `sitemap.xml` in the start URL's directory and each directory above it, and crawl every listed URL that passes the scope and include/exclude rules. A sitemap index is followed one level down. Use it for sites whose pages are not all linked from each other, for example when Markdown copies leave out the navigation. Missing sitemap entries do not count toward `abortOnFailureRate`. |
| `maxConcurrency` | `3` | Pages fetched at the same time within a job. It also sets how many jobs run at the same time. |
| `jobHeartbeatMs` | `15000` | How often a process marks its running and queued jobs alive in the store (ms). A server that starts on the same store treats a job as interrupted only after four intervals without a mark, so use one value for every process on a store. |
| `abortOnFailureRate` | `0.5` | Share of failed pages, from 0 to 1, above which a crawl stops. The start page does not count, and the check begins once 10 pages have finished. |
| `preserveHashes` | `false` | Keep hash fragments as part of a page's identity, for documentation sites that route with hash URLs (see [Hash Route Behavior](#hash-route-behavior)). |
| `skipKnownTrackers` | `true` | While a page renders in the browser, block requests to a built-in list of analytics, session replay, chat widget, captcha and social embed hosts. |
| `preferMarkdownVariants` | `false` | Before fetching a web page, request its Markdown copy at the page URL plus `.md` (`/docs/guide.md`; `index.html.md` for a directory URL) and index that instead when the server returns Markdown. The page keeps its own URL. Turn it on for sites that publish a Markdown copy of every page; elsewhere it costs one extra request per page. |
| `htmlExtractor` | `cheerio` | How content is extracted from HTML pages: `cheerio` (the default) or `defuddle`, an alternative kept for comparison. See [Search Quality Benchmark](../guides/benchmarking.md). |
| `pageTimeoutMs` | `5000` | Timeout for each wait while a page renders (content, iframes, network idle) and for closing a page or the browser (ms). A browser that does not close in time is killed. |
| `browserTimeoutMs` | `30000` | Timeout for a page navigation in the browser, used by the browser fetcher and the Playwright renderer (ms). |
| `fetcher.maxRetries` | `3` | Retries for a failed HTTP request. |
| `fetcher.baseDelayMs` | `1000` | Initial delay for exponential backoff between retries (ms). A host that answers 429 without `Retry-After` is paused for five times as long (see [Throttling](../concepts/content-processing.md#throttling)). |
| `fetcher.timeoutMs` | `30000` | Timeout for an HTTP request made without the browser (ms). |
| `fetcher.maxCacheItemSizeBytes` | `512000` | Largest resource, in bytes, that the browser renderer keeps in its in-memory cache. |
| `document.maxSize` | `10485760` | Maximum size (bytes) of a PDF, Office or other binary document. |

### Hash Route Behavior

Use `preserveHashes` only for documentation sites that route with hash URLs such as `https://docs.example.com/#/guide`. Leave it off for other sites, where a hash points to an anchor within the same page.

- CLI: `scrape --preserve-hashes` turns it on for a job; `refresh --preserve-hashes` overrides the stored setting for that refresh.
- MCP: `scrape_docs` takes `preserveHashes: true`.
- Web UI: the add-documentation form has a "Preserve hash routes" checkbox under "Advanced options".
- Refresh reuses the setting stored with the version.
- When `preserveHashes` is on and `scrapeMode` is `fetch`, the job switches to `playwright`, because only the browser can follow hash routes.

### Scraper Security (`scraper.security`)

These settings control which network targets and local files a scrape may reach. The defaults keep a server away from private networks and limit local files to the documents folder. [Infrastructure Security](../infrastructure/security.md) explains how each check decides.

#### Network (`scraper.security.network`)

| Option | Default | Description |
|:-------|:--------|:------------|
| `mode` | `open` | `open` reaches public targets and blocks private and special-use ones unless allowed below. `allowlist` reaches only what `allowedHosts` and `allowedCidrs` name. |
| `allowPrivateNetworks` | `false` | In `open` mode, allow loopback, the RFC 1918 private ranges, link-local and the other special-use targets. No effect in `allowlist` mode. |
| `allowedHosts` | `[]` | Host names to allow: literal names (`docs.internal.example`), globs (`*.example.com`, `docs.*`), or regular expressions wrapped in `/.../`. |
| `allowedCidrs` | `[]` | IP ranges to allow, matched against IP targets and resolved host addresses. |
| `allowInvalidTls` | `false` | Accept invalid HTTPS certificates for targets the rules above allow. |

[Outbound Network Access](../infrastructure/security.md#outbound-network-access) describes how host names, DNS answers and IP targets are matched.

#### File Access (`scraper.security.fileAccess`)

| Option | Default | Description |
|:-------|:--------|:------------|
| `mode` | `allowedRoots` | `allowedRoots` reads files only inside `allowedRoots`. `disabled` reads no `file://` URL. `unrestricted` reads any directory. |
| `allowedRoots` | `[$DOCUMENTS]` | Directories that `file://` URLs may read in `allowedRoots` mode: absolute paths or the tokens `$HOME`, `$DOCUMENTS`, `$DOWNLOADS`, `$DESKTOP` and `$CWD`. An empty list blocks all local files. |
| `followSymlinks` | `false` | Read paths that go through a symbolic link, as long as the resolved path stays inside an allowed root. |
| `includeHidden` | `false` | Read files, directories and archive entries whose names start with a dot. |

[Local File Access](../infrastructure/security.md#local-file-access) describes the rules and what each token stands for.

`$DOCUMENTS` stands for the `Documents` folder in the home directory and grants nothing when that folder does not exist. Headless hosts and containers, including the Docker image, often have none, and every `file://` scrape there fails with an error such as:

```
Local file access is limited to configured roots, but none of its entries are available on this system ($DOCUMENTS did not resolve), so file:///srv/docs/ cannot be indexed. See https://github.com/arabold/docs-mcp-server/blob/main/docs/setup/configuration.md to configure the allowed roots.
```

Set `allowedRoots` to the folder you want to index:

```bash
export DOCS_MCP_SCRAPER_SECURITY_FILE_ACCESS_ALLOWED_ROOTS=/srv/docs
```

### Security Examples

Internal documentation on a private network, served with a self-signed certificate:

```yaml
scraper:
  security:
    network:
      mode: open
      allowedHosts:
        - "*.internal.example"
      allowedCidrs:
        - 10.42.0.0/16
      allowInvalidTls: true
```

Only a fixed set of public documentation sites, and no local files:

```yaml
scraper:
  security:
    network:
      mode: allowlist
      allowedHosts:
        - docs.python.org
        - "*.rust-lang.org"
        - /^docs\d+\.example\.com$/
    fileAccess:
      mode: disabled
```

Local files from the documents folder and one more directory:

```yaml
scraper:
  security:
    fileAccess:
      mode: allowedRoots
      allowedRoots:
        - $DOCUMENTS
        - /srv/docs
```

A trusted workstation with access to every local file and private network:

```yaml
scraper:
  security:
    network:
      allowPrivateNetworks: true
    fileAccess:
      mode: unrestricted
      followSymlinks: true
      includeHidden: true
```

### GitHub Authentication

GitHub scrapes look for a token in this order and use the first one found:

1. An `Authorization` header passed with the scrape, such as `--header "Authorization: Bearer <token>"`
2. The `GITHUB_TOKEN` environment variable
3. The `GH_TOKEN` environment variable
4. The local GitHub CLI (`gh auth token`)

A token gives access to private repositories and GitHub's higher rate limit for authenticated requests. Without one, public repositories still work at the lower anonymous rate limit.

### Splitter (`splitter`)

Settings for splitting documents into chunks.

| Option | Default | Description |
|:-------|:--------|:------------|
| `minChunkSize` | `500` | Minimum characters per chunk body. Chunks below this threshold are merged with adjacent chunks by the greedy optimizer. |
| `preferredChunkSize` | `1500` | Soft target for chunk body size in characters. The greedy optimizer splits when combining two chunks would exceed this value, provided both sides are already above `minChunkSize`. |
| `maxChunkSize` | `5000` | Upper limit for chunk body size in characters. The splitters cut larger content, except inside a fenced code block and in JSON that does not parse, which can produce larger chunks. |
| `treeSitterSizeLimit` | `30000` | Source files longer than this many characters are parsed for structure only up to this point. |
| `json.maxNestingDepth` | `5` | JSON nested deeper than this is split as plain text. |
| `json.maxChunks` | `1000` | A JSON file that would produce more chunks than this is split as plain text. |

These limits apply to the text body of each chunk. Before embedding, the server prepends a short header (page title, URL, section path), so the text sent to the embedding model is longer. Token counts depend on the model's tokenizer. For a model with a small context window, lower `maxChunkSize` to leave room for the header.

### Embeddings (`embeddings`)

Settings for generating vector embeddings. [Embedding Models](../guides/embedding-models.md) covers providers and models.

| Option | Default | Description |
|:-------|:--------|:------------|
| `batchSize` | `100` | Maximum chunks per embedding request. |
| `batchChars` | `50000` | Maximum total characters per embedding request. Lower it when the provider rejects large requests (HTTP 413). |
| `requestTimeoutMs` | `30000` | Timeout for each request to OpenAI or an OpenAI-compatible server (ms). |
| `initTimeoutMs` | `30000` | Timeout for the test embedding that detects the dimension of a model the server does not know (ms). |
| `vectorDimension` | `1536` | Dimension of the stored vectors. A positive integer. Without an explicit value, the server uses the model's own dimension. Changing it asks for confirmation on the next start. See [Vector Dimension](../guides/embedding-models.md#vector-dimension). |
| `queryTemplate` | `""` | Template for the text of a search query sent to the embedding model, with `{text}` where the query goes. Empty sends the query unchanged. See [Task Prefixes](../guides/embedding-models.md#task-prefixes). |
| `documentTemplate` | `""` | Template for the text of each indexed chunk sent to the embedding model, with `{text}` where the chunk goes. Empty sends the chunk unchanged. Re-index libraries after changing it. |

### Query Embedding (`queryEmbedding`)

Settings for embedding the query of a search. When the query cannot be embedded, the search returns full-text (keyword) results instead of failing, and `search_docs` says so in its header. [Keyword Results When the Embedding Model Is Down](../guides/model-connections.md#keyword-results-when-the-embedding-model-is-down) describes the behavior.

| Option | Default | Description |
|:-------|:--------|:------------|
| `timeoutMs` | `10000` | Deadline for embedding a search query (ms), a positive integer. When it passes, the search returns keyword results. Independent of `embeddings.requestTimeoutMs`, which applies to indexing. |
| `retryAfterMs` | `30000` | After a failed query embedding, searches skip the embedding model for this long (ms) and return keyword results at once. `0` tries the model on every search. |

### Search (`search`)

Settings for the hybrid search ranking.

| Option | Default | Description |
|:-------|:--------|:------------|
| `overfetchFactor` | `2` | Multiplier on the search limit for full-text candidates (fetches `limit * overfetchFactor`). |
| `weightVec` | `1` | Reciprocal rank fusion weight of vector search results. |
| `weightFts` | `1` | Reciprocal rank fusion weight of full-text search results. |
| `vectorMultiplier` | `10` | Further multiplier for vector search candidates (`limit * overfetchFactor * vectorMultiplier`). |

### Assembly (`assembly`)

Settings for reassembling search results.

| Option | Default | Description |
|:-------|:--------|:------------|
| `maxChunkDistance` | `3` | Maximum sort order difference between chunks that are merged into one result. |
| `maxParentChainDepth` | `10` | Maximum depth for parent context traversal. |
| `childLimit` | `3` | Maximum number of child chunks to include. |
| `precedingSiblingsLimit` | `1` | Number of preceding sibling chunks to include. |
| `subsequentSiblingsLimit` | `2` | Number of subsequent sibling chunks to include. |

### Decision Model (`decision`)

Settings for the optional decision stage of the `search_docs` MCP tool, which orders the results with a decision model and states whether they contain the answer. [Decision Model](../guides/decision-model.md) explains the stage and how to serve a model. The CLI `search` command and the web UI keep search order.

| Option | Default | Description |
|:-------|:--------|:------------|
| `baseUrl` | `""` | Address of the decision model server, without the route, such as `http://127.0.0.1:8741`. The server must serve `POST /v1/systemone`. Empty turns the stage off, and `search_docs` responds as without it. |
| `apiKey` | `""` | Sent as a bearer token to the decision model server when not empty. |
| `poolSize` | `50` | Results retrieved for ranking, from 1 to 100. When the caller's `limit` is larger, the stage retrieves `limit` results. Lower it for a server that handles one request at a time. |
| `keep` | `8` | Results the model reads together to choose the order, from 1 to 15. `keep` times `excerptChars` must fit the model's context. |
| `firstCutChars` | `1200` | Characters of each result the model reads when it grades the results one by one. `0` reads the whole result. |
| `excerptChars` | `8000` | Characters of each kept result the model reads when it chooses the order. |
| `answerThreshold` | `0.5` | Probability, from 0 to 1, at or above which the response says the answer is in the results. |
| `maxConcurrency` | `16` | Grading requests in flight at the same time. |
| `timeoutMs` | `20000` | Deadline for the whole stage (ms). When it passes, the results come back in search order. |
| `retryAfterMs` | `30000` | After a failure, the stage is skipped for this long (ms) and then tried again. |
| `traceFile` | `""` | File to which every lookup that reaches the ranker appends one JSON line: timings, token counts, each candidate's first-cut score and pick probability, its search, keep and final position, its length and whether its excerpts were cut at the match, the tuning settings applied (`excerptAnchor` to `verdictAttention`), the verdict, and the error when the ranker failed. The folder is created when missing; a failed write is logged and never fails the lookup. Empty writes nothing. |
| `excerptAnchor` | `start` | Where the excerpts the model grades and chooses from are cut: `start` reads each result from its start; `match` starts the excerpt at the chunk that matched the query, moved back near the end so it stays full. When the matched text is not found in the result, grading reads the matched text itself and choosing reads from the start. |
| `includeHeadings` | `false` | Puts a line with the page title and the matched chunk's heading path, such as `[Title > Section > Subsection]`, in front of each excerpt. The line does not count against `firstCutChars` or `excerptChars`. |
| `keepRule` | `first-cut` | Which results the model reads together: `first-cut` takes the best graded; `fused` grades the same way and then orders by `1/(10 + search rank) + 1/(10 + grading rank)`; `search` makes no grading request and takes the results in search order. The results not read follow in the same order. |
| `firstCutAttention` | `""` | Reading mode asked of the server when grading, `causal` or `bidirectional`, sent as `attention_mode`; the server must honour that field. Empty sends nothing, and the server uses its default. |
| `pickAttention` | `""` | Reading mode asked of the server when choosing, `causal` or `bidirectional`, sent as `attention_mode`. Empty sends nothing. |
| `verdictAttention` | `""` | Reading mode, `causal` or `bidirectional`, of the two yes/no questions read with the choice (whether the results contain the answer and answer every part). When set, they are sent in their own request, started together with the choice, which is sent alone in `pickAttention`; both must succeed. Needs a server that honours `attention_mode`. Empty asks all three in one request. |

### Librarian (`librarian`)

Settings for the optional answer stage of the `search_docs` MCP tool, which has a generative model write a short, cited answer from the top results. [Librarian](../guides/librarian.md) explains the stage, the answer format and what is checked. The CLI `search` command and the web UI return results.

| Option | Default | Description |
|:-------|:--------|:------------|
| `model` | `""` | The answer model as `provider:model`, such as `openai:Qwen3.6-35B-A3B-UD-Q4_K_XL` or `anthropic:claude-haiku-5-5`. Supported providers are `openai` (any OpenAI-compatible server) and `anthropic`; other LangChain provider names are passed on as given and are untested. Empty turns the stage off, and `search_docs` responds as without it. |
| `baseUrl` | `""` | Address of an OpenAI-compatible server, such as `http://127.0.0.1:8080/v1`. Empty uses the provider's default address. |
| `apiKey` | `""` | Key for the model. For `openai`, empty sends the placeholder key `not-needed` when `baseUrl` is set; `OPENAI_API_KEY`, `OPENAI_API_BASE` and `OPENAI_BASE_URL` are never used for the answer model. For `anthropic`, empty falls back to `ANTHROPIC_API_KEY`. Never written to the generated config file when it comes from the environment. |
| `sourceLimit` | `5` | Top results the model reads, from 1 to 20. When the caller's `limit` is smaller, the stage still retrieves `sourceLimit` results and returns `limit` of them. |
| `sourceChars` | `8000` | Characters of each result the model reads, at least 200. |
| `totalChars` | `40000` | Characters of all results together, at least 200. Results are dropped from the end until the rest fit. |
| `temperature` | `0.3` | Sampling temperature, from 0 to 2. Not sent to Anthropic models, which reject values other than their default. |
| `maxOutputTokens` | `1500` | Most tokens in the answer, at least 100. Anthropic models get 6000 tokens more, because their thinking counts against the same limit. |
| `requestOptions` | `""` | JSON object merged into the model request, such as `{"chat_template_kwargs":{"enable_thinking":false}}` for llama.cpp. |
| `promptFile` | `""` | File whose text replaces the built-in prompt. When it cannot be read, the built-in prompt is used and a warning is logged. |
| `supportThreshold` | `0.5` | With a decision model: probability of support, from 0 to 1, under which a statement of the answer is removed. |
| `timeoutMs` | `60000` | Deadline for the stage (ms). When it passes, the results come back with a note. |
| `retryAfterMs` | `30000` | After the model was unreachable or missed the deadline, the stage is skipped for this long (ms) and then tried again. |
| `maxConcurrency` | `2` | Answers written at the same time, from 1 to 64; further lookups wait in line. On a server that writes context lines, their requests take places in the same line, behind waiting answers. Set it to `1` for a model server that serves one request at a time. |
| `maxWaitMs` | `30000` | Longest wait in line (ms), from 0 to 600000. A lookup that would wait longer returns its results with a note that the answer model is busy, without pausing the stage. `0` never waits. The deadline (`timeoutMs`) starts when writing starts. |
| `traceFile` | `""` | File to which every lookup that reaches the answer stage appends one JSON line: how it ended (`answered`, `partial`, `not_found`, `failed`, `busy`, `skipped-verdict-no` or `no-results`) with the failure reason, the verdict and answer probability, timings of the search, the wait in line, the kind question, each answer model call and the checks, each of the first `sourceLimit` results with its pick probability and the text the model read, the model's reply, the statements with their support probabilities, the answer returned and the settings applied. The lines hold documentation text and answers. The folder is created when missing; a failed write is logged and never fails the lookup. Empty writes nothing. |
| `sourceAnchor` | `start` | Where a result longer than `sourceChars` is cut for the model: `start` keeps its first `sourceChars` characters; `match` keeps the `sourceChars` characters that start at the chunk that matched the search, moved back near the end so they stay full. A result whose matched chunk is unknown or not found in it is cut from the start. The statement check reads the same text, and `totalChars` applies to it. |

### Libraries (`libraries`)

Settings for choosing the library of a `search_docs` query that names none, and for searching the libraries of one family together. [Library Resolution](../guides/library-resolution.md) explains both. Choosing a library and searching a family need a decision model (`decision.baseUrl`).

| Option | Default | Description |
|:-------|:--------|:------------|
| `confidenceThreshold` | `0.8` | Probability, from 0 to 1, at or above which the indexed library the decision model picks is searched. Below it, the response lists the libraries that may fit instead of searching. A well-known library that is not indexed, picked at or above it, gets a response saying so. |
| `optionsPerQuestion` | `100` | Indexed libraries offered to the decision model in one question beside the reference names, from 2 to 200. With more libraries, the choice runs in rounds. |
| `familyLimit` | `3` | Libraries searched together, from 1 to 10: the searched one and up to `familyLimit - 1` siblings in name order. `1` searches no siblings. |
| `candidateLimit` | `8` | Libraries listed when no library is chosen, from 1 to 50. |
| `timeoutMs` | `5000` | Deadline for choosing the library (ms), a positive integer. When it passes, the response lists the libraries that may fit. |
| `catalogFile` | `""` | Path of the file that keeps the descriptions and families set with `describe_library`. Empty puts `library-catalog.json` in the directory of the saved model connections file. |

### Page Checks (`pageChecks`)

Settings for the checks a decision model makes of each page and chunk while a library is indexed, and for the index report every index and refresh run writes. [Index Report](../guides/index-report.md) explains the checks and the report. The checks need a decision model (`decision.baseUrl`); the report is written without one too.

| Option | Default | Description |
|:-------|:--------|:------------|
| `skipThreshold` | `0.2` | Probability, from 0 to 1, of the page holding documentation worth indexing under which a page of a no-content kind (error page, sign-in wall, consent notice, browser check) is not stored. `0` never skips a page. |
| `lowValueThreshold` | `0.5` | Probability, from 0 to 1, under which a stored page is listed in the report as low value. |
| `agentTextThreshold` | `0.5` | Probability, from 0 to 1, at or above which a chunk is marked as containing text addressed to AI agents. |
| `pageChars` | `6000` | Characters of a page the page check reads, from 500 to 40000. |
| `maxConcurrency` | `16` | Requests to the decision model in flight at the same time, from 1 to 64, shared by every job of the process. |
| `timeoutMs` | `10000` | Deadline of one request (ms), from 500 to 120000. A page or chunk whose request misses it is stored unchecked. |
| `retryAfterMs` | `30000` | After a failed request, pages and chunks are stored unchecked for this long (ms), from 0 to 3600000, and then the checks resume. |
| `listLimit` | `200` | Entries of each list in a report, from 10 to 5000. The full count is stated beside each list. |
| `reportDir` | `""` | Directory of the report files. Empty puts `index-reports` in the directory of the saved model connections file. |

### Refresh (`refresh`)

Settings for the scheduled refresh of indexed library versions and for the sitemap dates a refresh uses to skip fetches. [Refresh](../guides/refresh.md) explains what a refresh compares, when a page is not fetched and how the schedule picks a version. The variables are named `DOCS_MCP_REFRESH_*`, such as `DOCS_MCP_REFRESH_INTERVAL_HOURS`. Hours, minutes and days may be decimals.

| Option | Default | Description |
|:-------|:--------|:------------|
| `intervalHours` | `168` | A library version is refreshed on the schedule when its last completed index or refresh run is older than this many hours, from 0 to 8760. `0` turns the scheduled refresh off. |
| `tickMinutes` | `15` | How often the scheduler looks for a due version (minutes), from 1 to 1440. |
| `startupDelayMinutes` | `5` | Wait after the server starts before the scheduler first looks (minutes), from 0 to 1440. |
| `retryHours` | `24` | Wait after an attempt that did not complete before the same version is tried again (hours), from 0 to 8760. |
| `useSitemapDates` | `true` | Whether a refresh may skip fetching a stored page whose sitemap date lies before its stored copy. `false`, `0`, `no`, `off` and blank are false. |
| `sitemapDateMarginHours` | `24` | A page is skipped only when its sitemap date lies at least this many hours before its stored copy, from 0 to 720. |
| `fullCheckDays` | `30` | A refresh ignores sitemap dates and fetches every stored page when the last such full check is older than this many days, from 1 to 365. |

### Chunk Context (`chunkContext`)

Settings for the background pass that has the answer model (`librarian.model`) write one line of context per stored chunk, which becomes part of the chunk's embedding input. [Chunk Context](../guides/chunk-context.md) explains the line, when the pass runs and what it costs. The pass runs only with an answer model and with vector search. The variables are named `DOCS_MCP_CHUNK_CONTEXT_*`, such as `DOCS_MCP_CHUNK_CONTEXT_MAX_CONCURRENCY`.

| Option | Default | Description |
|:-------|:--------|:------------|
| `maxConcurrency` | `2` | Requests to the answer model in flight at the same time, from 0 to 16. `0` turns the pass off. Each request also takes a place in the answer model's line, so on a server that writes the lines itself at most the smaller of this and `librarian.maxConcurrency` are in flight, and waiting `search_docs` answers get a free place first. |
| `timeoutMs` | `300000` | Deadline of one request (ms), from 5000 to 1800000. A request that misses it leaves its chunks without a line. |
| `retryAfterMs` | `60000` | After a failed or late request, the pass waits this long (ms), from 0 to 3600000, and then continues with the next part of the library. |
| `maxOutputTokens` | `4000` | Most tokens in one reply, from 500 to 32000. One reply carries up to 40 lines. |
| `startupDelayMinutes` | `5` | Wait after the server starts before libraries indexed earlier are queued (minutes), from 0 to 1440. Decimals are allowed. |

### Model Connections (`connections`)

| Option | Default | Description |
|:-------|:--------|:------------|
| `editable` | `true` | Whether the web UI may save and clear model connections and test settings that are not saved. With `false`, the web UI shows the connections and their state, read-only. Saving is also refused in read-only mode and in a process that delegates its work to a separate worker. |

### Database (`db`)

| Option | Default | Description |
|:-------|:--------|:------------|
| `migrationMaxRetries` | `5` | Retries for database migrations on startup. |
| `migrationRetryDelayMs` | `300` | Delay between migration retries (ms). |

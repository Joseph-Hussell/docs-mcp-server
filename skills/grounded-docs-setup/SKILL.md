---
name: grounded-docs-setup
description: Set up, configure, upgrade or troubleshoot a Grounded Docs server (the docs-mcp-server fork that gives coding agents up-to-date library documentation over MCP). Covers building it from source with Docker, connecting an MCP client, adding an embedding model for hybrid search, and the model pipeline (decision model for ranking and library choice, answer model for written answers and context lines). Use this whenever someone wants to install, deploy, self-host or run Grounded Docs or docs-mcp-server, point it at an embedding, ranking or answer model, connect Claude Code, Cursor or another client to it, move it to another machine, or work out why it will not start, cannot reach a model, or returns poor results, even if they only say "my docs server" or "the documentation MCP".
---

# Grounded Docs setup

Grounded Docs is a documentation index that coding agents query over MCP: it crawls documentation sites, stores them, and answers `search_docs` with the passages (or, with a model configured, a short cited answer). It is a fork of `arabold/docs-mcp-server` and runs as one container built from source.

The setup has three levels. Each works on its own; each later level adds to the one before:

| Level | What it adds | Needs |
|---|---|---|
| 1. Basic | Crawling, storing, keyword search, the web UI, the MCP endpoint | Docker (or Node.js 22) |
| 2. Embeddings | Search by meaning as well as by words (hybrid search) | An embedding model behind an OpenAI-compatible API, or a cloud provider key |
| 3. Pipeline | Ranked results with a verdict, library choice, page checks at indexing, written cited answers, a line of context per chunk | A decision model (a GPU) and/or an answer model (local or cloud) |

## Before you start

Find out, from the person or by looking at the machine:

- **Which level they want.** Level 1 is useful on its own; most people want level 2; level 3 needs model servers they run or pay for.
- **Where it runs**: the operating system, whether Docker with Compose is installed (`docker compose version`; Ubuntu's `docker.io` package has no Compose plugin, which comes with `docker-compose-v2` or Docker's own packages), and whether only this machine or other machines will connect.
- **Which models already run**, at which addresses, and whether they need keys. Never invent an address or a key: ask, or leave a placeholder and say so. Keys go into `.env` (or the Models page), never into files you commit or messages you send elsewhere.

Explain what each level costs before setting it up: a crawl of a large site takes from minutes to hours and loads the embedding server; a cloud answer model is billed per question and for a background pass over every library (see level 3).

## Level 1: basic server

### Layout

Keep the deployment in its own folder, outside the source checkout, so that settings and keys never end up in the repository:

```
grounded-docs/
├── compose.yaml        copied from this skill's assets/compose.yaml
├── .env                copied from this skill's assets/env.example, then edited
└── docs-mcp-server/    a clone of the fork
```

```bash
mkdir grounded-docs && cd grounded-docs
git clone https://github.com/Joseph-Hussell/docs-mcp-server.git
git -C docs-mcp-server checkout <commit or branch to run>
cp docs-mcp-server/skills/grounded-docs-setup/assets/compose.yaml .
cp docs-mcp-server/skills/grounded-docs-setup/assets/env.example .env
```

If this skill was read from a checkout of the fork, that checkout is the source: clone it at the same commit rather than guessing one. Pin a commit for anything that should stay stable; a branch moves.

### Build and start

```bash
docker compose up -d --build
docker compose ps                      # STATUS should become "healthy" within a minute or two
docker compose logs -f grounded-docs   # Ctrl+C stops following, not the server
```

The first build takes several minutes (native modules are compiled; Chromium is installed for sites that need a browser). Keep `LOG_LEVEL=INFO` in `.env` (the example has it): without a terminal the server logs errors only, and the logs are where starts, jobs and model problems show. The container runs as user 1000 and keeps its state in two volumes: `grounded-docs-data` (the index) and `grounded-docs-config` (settings, saved model connections, index reports). Removing the container keeps them; `docker compose down -v` deletes them.

What the compose file does, so you can explain or adapt it:

- builds the image from `./docs-mcp-server` and names it `grounded-docs:local`;
- runs the default command: MCP endpoint, web UI and indexing jobs in one process. Upstream's own compose file splits these into three containers; in that split the Models page is locked and the refresh schedule and context lines run only in the worker, so the single container is the simpler choice;
- publishes port 6280 on `127.0.0.1` only;
- maps `host.docker.internal` to the host, so model servers on the same machine are reachable;
- checks `/api/ping` for health.

### Check it

Run the check script from this skill (Python 3, standard library only):

```bash
python docs-mcp-server/skills/grounded-docs-setup/scripts/check_server.py
python docs-mcp-server/skills/grounded-docs-setup/scripts/check_server.py --index
```

The first command checks the health endpoint, the MCP handshake and the tool list. `--index` also indexes one page of the Python documentation as the library `setup-check` and searches it; remove that library afterwards in the web UI or with the MCP tool `remove_docs`. Open the web UI at `http://localhost:6280` to see libraries, jobs and the Models page.

### Connect an MCP client

The endpoint is `http://localhost:6280/mcp` (Streamable HTTP).

- **Claude Code**: `claude mcp add --transport http grounded-docs http://localhost:6280/mcp` (add `--scope user` for every project).
- **Cursor** (`~/.cursor/mcp.json`) and most clients that take a URL: `{"mcpServers": {"grounded-docs": {"url": "http://localhost:6280/mcp"}}}`.
- **Claude Desktop** reads local (stdio) servers only: `{"mcpServers": {"grounded-docs": {"command": "npx", "args": ["-y", "mcp-remote", "http://localhost:6280/mcp"]}}}` in `claude_desktop_config.json`.
- Other clients: `docs/guides/mcp-clients.md` in the fork lists the exact file and keys for each (VS Code, Cline, Windsurf, Gemini CLI, Zed and more).

After connecting, the client lists tools such as `search_docs`, `scrape_docs`, `list_libraries` and `get_index_report`. The server also sends instructions that tell the agent how to ask and how to read responses.

### Adding the first libraries

`scrape_docs` with a library name and the docs' start URL indexes a site in the background; `get_job_info` follows the job and `get_index_report` shows afterwards what was indexed, skipped and missed. Use the docs root with a trailing slash (`https://example.com/docs/`): pages outside that path are not crawled. Leave the page and depth limits at their defaults so nothing is cut off. A library that a person or a project needs regularly is worth indexing completely; for a one-off question, `fetch_url` reads a page without indexing it.

### Reaching the server from other machines

The compose file publishes the port on `127.0.0.1` on purpose: anyone who can reach the port can use the MCP tools, the web UI and its API, which can index and delete documentation and change model settings. Only `/mcp` can be protected by the server's own authentication; the web UI and `/api` cannot. Whatever way you choose below, tell the person this, and do not expose the server to the public internet without a sign-in in front of it. To serve other machines:

- Prefer a private network (a VPN, Tailscale or a LAN) over the open internet. Either change the port line to that network's interface address or to `"6280:6280"` (a published Docker port bypasses host firewalls such as ufw, so `"6280:6280"` is open to the whole LAN), or keep `127.0.0.1` and forward to it from the private network, for example `tailscale serve --bg --http=6280 http://127.0.0.1:6280` on Tailscale.
- Put the web UI and `/api` behind a reverse proxy with sign-in; the server's own authentication protects only `/mcp`.
- For `/mcp` beyond a trusted network, turn on OAuth (`DOCS_MCP_AUTH_ENABLED`, `DOCS_MCP_AUTH_ISSUER_URL`, `DOCS_MCP_SERVER_PUBLIC_URL`, served over HTTPS); `docs/infrastructure/authentication.md` in the fork has the steps.
- A dotted host name (`docs.lan`) must be listed, or requests get HTTP 403: set `DOCS_MCP_SERVER_PUBLIC_URL` or add it to `DOCS_MCP_SERVER_ALLOWED_ORIGINS`.
- With models configured, `DOCS_MCP_CONNECTIONS_EDITABLE=false` stops visitors of the web UI from changing them.

### Without Docker

On a machine with Node.js 22 (exactly 22: the SQLite module is built for its ABI) and a C++ toolchain:

```bash
cd docs-mcp-server
npm ci
npm run build
DOCS_MCP_TELEMETRY=false npm start -- --protocol http --host 127.0.0.1 --port 6280
```

npm 12 and later skip dependencies' install scripts, which leaves the SQLite module without its binary: the server then fails with "Could not locate the bindings file". Fetch the prebuilt binary with `cd node_modules/better-sqlite3 && node ../prebuild-install/bin.js` (this downloads it; ask first), or use Docker, whose Node image is not affected.

Settings are the same environment variables as in `.env` (a `.env` file in the working directory is read too). The first start downloads a headless Chromium unless `PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1` is set. The index lives in the platform's data directory (on Linux `~/.local/share/docs-mcp-server`) unless `DOCS_MCP_STORE_PATH` names another.

## Level 2: embedding model

Without an embedding model, search matches words only. With one, it also matches meaning ("stop the database when nobody uses it" finds a page called "Scale to zero").

### Choose a model

- **Local**: an embedding model behind an OpenAI-compatible API (llama.cpp's server, Ollama, LM Studio, vLLM). EmbeddingGemma is a good small default (it has its own prompt templates, below).
- **Cloud**: OpenAI (`text-embedding-3-small`), or Vertex, Gemini, AWS Bedrock and Azure through their own variables (`docs/guides/embedding-models.md` in the fork).

Decide before indexing much: changing the model later deletes every vector, and each library has to be indexed again.

### Configure

In `.env`, uncomment and fill the embedding block:

```
DOCS_MCP_EMBEDDING_MODEL=embeddinggemma
OPENAI_API_BASE=http://host.docker.internal:8080/v1
OPENAI_API_KEY=not-needed
DOCS_MCP_EMBEDDINGS_QUERY_TEMPLATE=task: search result | query: {text}
DOCS_MCP_EMBEDDINGS_DOCUMENT_TEMPLATE=title: none | text: {text}
```

- From inside the container, `127.0.0.1` is the container itself. A model server on the same machine is `host.docker.internal`, and it must listen on an address the container can reach, not only on `127.0.0.1`. Many listen on loopback by default (Ollama does: set `OLLAMA_HOST=0.0.0.0` in its service, for example with `sudo systemctl edit ollama`; llama.cpp's server takes `--host 0.0.0.0`). Listening on `0.0.0.0` makes the model server reachable from the network too, unauthenticated, so firewall its port to the Docker bridge (`172.16.0.0/12`) where that matters. On another machine, use that machine's address.
- Alternative on Linux: run the container with `network_mode: host` (remove the `ports` and `extra_hosts` lines) and use `127.0.0.1` for model servers. The server then listens on the host directly, on all interfaces unless `DOCS_MCP_SERVER_HOST=127.0.0.1` (or a private network's address) is set in `.env`.
- `OPENAI_API_KEY` must be set even for a server that ignores keys.
- An embedding model running on a CPU can need more than the default 30 seconds per batch: `DOCS_MCP_EMBEDDINGS_REQUEST_TIMEOUT_MS=120000`.
- The two templates are the prompts EmbeddingGemma was trained with. Other model families have their own (Nomic: `search_query: {text}` / `search_document: {text}`; E5: `query: {text}` / `passage: {text}`); a model without such prompts gets no templates. The wrong pair degrades results silently.
- If the embedding server answers HTTP 413, lower `DOCS_MCP_EMBEDDINGS_BATCH_CHARS` (for example to 20000).

Then `docker compose up -d` (a changed `.env` needs the container recreated, which `up -d` does). The Models page in the web UI can set the same values and has a Test button; values set in `.env` win and show there as read-only. Use one or the other: `.env` for a setup you keep as files, the Models page for trying models out.

### An index that already exists

Libraries indexed without an embedding model, or with another one, have no usable vectors. On the first start with a new model the server refuses to start until the change is confirmed (in a container this shows as a restart loop). Make the new model reachable first: on confirmation the server sends it a test request before deleting anything, and keeps failing to start while it cannot reach it. Then add `DOCS_MCP_ACCEPT_MODEL_CHANGE=true` to `.env` for one start, run `docker compose up -d` (a `restart` does not re-read `.env`), and remove the line again. Nothing is lost before that confirmation; putting the old model back restores everything. Then index each library again (`scrape_docs` with `replace: true`; a refresh does not add vectors to unchanged pages).

### Check it

Index a small library (or use `check_server.py --index`) and ask `search_docs` a question whose words are not on the page. The server log shows the embedding model at start; a model that cannot be reached makes searches fall back to keyword search with `NOTE: Keyword search only: ...` in the response, and makes indexing fail.

## Level 3: the pipeline

Two more models, each optional and each turning on its own features:

| Model | Turns on | Typical setup |
|---|---|---|
| Decision model | `search_docs` ranks results and adds `ANSWER_IN_SOURCES: yes/no`; library choice when the caller names none; page checks at indexing (error pages and sign-in walls left out, text addressed to AI agents marked) | H2O-Lightning-4B on vLLM, on an NVIDIA GPU |
| Answer model | Written answers with numbered citations instead of raw passages; one line of context per chunk, written in the background, that improves search | A local chat model behind an OpenAI-compatible API, or a cloud model with a key |

Responses show what ran in their first lines (`MODE: ranked`, `MODE: answer`, `ANSWER_IN_SOURCES`, `CHECKED`). With neither model configured, responses are exactly level 2's.

### Decision model

The decision model answers `POST /v1/systemone` with labels and probabilities. The fork's `docs/guides/decision-model.md` has the recipes:

- **vLLM** (recommended): the model's own `serve.sh` with FP8 weights, which needs an NVIDIA RTX 40-series or newer card with about 12 GB; it serves on port 8741 by default and adds about 2 seconds per lookup.
- **llama.cpp** (any GPU with about 6 GB): slower, because it handles one request at a time; set `DOCS_MCP_DECISION_MAX_CONCURRENCY` no higher than its parallel slots.

```
DOCS_MCP_DECISION_BASE_URL=http://host.docker.internal:8741
```

The address has no `/v1` and no route. If the model is unreachable or slow, searches still answer in search order with a `NOTE`, and the checks pause for 30 seconds; nothing fails.

### Answer model

```
# local, OpenAI-compatible
DOCS_MCP_LIBRARIAN_MODEL=openai:<model name as the server knows it>
DOCS_MCP_LIBRARIAN_BASE_URL=http://host.docker.internal:8080/v1
DOCS_MCP_LIBRARIAN_REQUEST_OPTIONS={"chat_template_kwargs":{"enable_thinking":false}}

# or cloud
DOCS_MCP_LIBRARIAN_MODEL=anthropic:claude-haiku-5-5
ANTHROPIC_API_KEY=<key>
```

- The answer model has its own address and key; it never uses `OPENAI_API_BASE` or `OPENAI_API_KEY`.
- Turn thinking off for local models that think by default (the request option above works for Qwen and other models served by llama.cpp or vLLM); thinking costs time and adds little to a cited answer. For Claude models the server sends no thinking setting, so the model's own default applies; several current Claude models reject an explicit "thinking disabled".
- **Size it to the hardware.** A model that fits entirely in GPU memory is fast; one that spills into system memory is several times slower. Measured with a 35B mixture-of-experts model on a 12 GB card, where half of it ran on the CPU: about 5 to 6 generated tokens per second per request, written answers in about 15 seconds.
- A caller can still ask for passages with `format: "excerpts"`.

**Context lines** come with the answer model: in the background, the server sends every page of every library to it once and stores one line per chunk that says what the chunk is about. Measured on one library, the right page moved up in search for 12 of 22 questions and down for none. What it costs:

- Tokens: about 4.4 million input and 0.4 million output for a 1,180-page library, once per library and again for pages a refresh changes. With a cloud model, that is billed.
- Time: on the 12 GB card above, about two hours for that library.
- Capacity: while a pass runs it uses `DOCS_MCP_CHUNK_CONTEXT_MAX_CONCURRENCY` (2) requests of the model server, so live answers slow down; keep it below the server's parallel slots. `0` turns context lines off.

`get_index_report` shows how many chunks have a line.

### Refresh schedule and the index report

Without any model, the server refreshes each library every 168 hours (`DOCS_MCP_REFRESH_INTERVAL_HOURS`, `0` turns it off): unchanged pages cost a fetch, pages the sitemap dates as older than the stored copy are not fetched at all, and responses carry `CHECKED: <date>`. A refresh removes pages that now answer "not found", so a site that moves its documentation empties the library; `get_index_report` lists removed pages. Every index and refresh run writes a report (`get_index_report`); with a decision model it also lists skipped pages and pages with text addressed to AI agents.

### Check it

Ask `search_docs` a question about an indexed library and read the first lines: `MODE: ranked` and `ANSWER_IN_SOURCES` mean the decision model ran, `MODE: answer` means the answer model wrote the response. On the Models page, the Test button checks each connection and shows its state.

## Upgrading

```bash
git -C docs-mcp-server fetch
git -C docs-mcp-server checkout <new commit>
docker compose up -d --build
```

The index and settings stay in the volumes. Read the fork's change notes for anything that needs an index run; a changed embedding model or document template always does.

## Troubleshooting

| Symptom | Likely cause and fix |
|---|---|
| Container restarts; log says the embedding model changed | Make the new model reachable, confirm once with `DOCS_MCP_ACCEPT_MODEL_CHANGE=true` and `docker compose up -d`, remove it, re-index (level 2) |
| `docker compose logs` shows almost nothing | `LOG_LEVEL=INFO` is missing from `.env`; without a terminal the server logs errors only |
| `connect ECONNREFUSED` to a model at `127.0.0.1` or `localhost` | Inside the container that is the container: use `host.docker.internal`, and make the model server listen beyond loopback |
| Searches say `Keyword search only` | The embedding model could not be reached for the query; check its address from inside the container: `docker compose exec grounded-docs node -e "fetch('<OPENAI_API_BASE>/models').then(r=>console.log(r.status))"` |
| Indexing fails with HTTP 413 | Lower `DOCS_MCP_EMBEDDINGS_BATCH_CHARS` |
| HTTP 403 from another machine | Host name not allowed: set `DOCS_MCP_SERVER_PUBLIC_URL` or `DOCS_MCP_SERVER_ALLOWED_ORIGINS` |
| A docs site on a private address cannot be crawled | Blocked by default: `DOCS_MCP_SCRAPER_SECURITY_NETWORK_ALLOW_PRIVATE_NETWORKS=true`, or list the host in `DOCS_MCP_SCRAPER_SECURITY_NETWORK_ALLOWED_HOSTS` |
| Models page fields are read-only | The value comes from `.env`, which wins; or `DOCS_MCP_CONNECTIONS_EDITABLE=false` |
| `NOTE: A written answer was unavailable` | The answer model failed or was too slow (60 s); check its address, key and size; the response still carries the results |
| Answers or indexing slow on a local model | The model does not fit GPU memory, or context lines are being written (`docker compose logs` shows `Context lines for ...`) |
| Bind-mount permission errors | The container runs as uid 1000: `chown -R 1000:1000 <folder>`, or keep the named volumes |

## When you are done

Tell the person, in a few lines: which level is set up and which models are used, where settings live (`grounded-docs/.env`, or the Models page), where the data lives (the two volumes), the MCP address their clients use, who can reach the server (and that the web UI and its API have no sign-in), and what is not done (for example, libraries still to index, or a model they still need to start).

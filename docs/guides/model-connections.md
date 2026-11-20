# Model Connections

The Models page of the web UI connects the three models the server can use, tests each one, and shows whether it works. The settings it saves survive a restart. Every setting can also come from the server's environment instead; a setting from the environment is read-only on the page.

All three models are optional. Without any of them, the server indexes and searches documentation with full-text search.

| Model | What it adds | When a change applies |
|:------|:-------------|:----------------------|
| Embedding model | Turns text into vectors, so that a search finds pages by meaning and not only by matching words. | At the next start of the server |
| Decision model | Reads the search results of `search_docs`, puts the result that answers the question first, and says whether any result answers it. See [Decision Model](./decision-model.md). | At once |
| Answer model | Writes a short answer with references from the best results of `search_docs`. See [Librarian](./librarian.md). | At once |

## Connecting a Model

Open the web UI and choose **Models** in the sidebar. Each model has a card with its state, its settings and three buttons:

- **Test** sends real requests to the model with the values in the form, saved or not, and lists what it finds. A test changes nothing.
- **Save** stores the values that differ from the saved ones. An emptied field removes its saved value.
- **Remove saved settings** removes the values saved on the page; settings from the environment stay.

### Embedding Model

1. Enter the model as `openai:<name>`, for example `openai:embeddinggemma`. The `openai:` prefix also covers any server that speaks the OpenAI embeddings API, such as llama.cpp, Ollama or LM Studio.
2. For a server of your own, enter its address, which usually ends in `/v1`, such as `http://127.0.0.1:8080/v1`. Leave it empty for OpenAI.
3. Enter the key. A local server that checks no key accepts any text, but the server needs one to start.
4. Select **Test**. When the model belongs to a family that expects input templates, the result offers them: **Use these** fills both template fields.
5. Select **Save**. The server tests the values again and saves them only when the test passes.
6. Restart the server. A restart stops crawls that are running; start them again afterwards.

When the new model differs from the one the libraries were indexed with, the page asks for confirmation first: the stored vectors no longer match, and every library has to be indexed again. Embedding providers other than `openai` (Vertex AI, Gemini, AWS Bedrock, Azure) are set through the environment only; their card shows the model and its state. See [Embedding Models](./embedding-models.md).

### Decision Model

1. Enter the address of the server that serves the decision model, without `/v1`, such as `http://127.0.0.1:8741`. [Serving a Model](./decision-model.md#serving-a-model) describes llama.cpp and vLLM.
2. Enter a key only when the server checks one.
3. Optionally change **Results to rank** (50 by default). Fewer results make a lookup faster; [Sizing poolSize](./decision-model.md#sizing-poolsize) explains the trade-off.
4. Select **Test**, then **Save**. The next `search_docs` call uses the new settings.

### Answer Model

Choose where the model runs. The choice sets the provider part of the model and shows only the fields that apply:

| Choice | Model | Fields shown |
|:-------|:------|:-------------|
| OpenAI | `openai:<name>`, sent to OpenAI's own address | Model name, key |
| Anthropic | `anthropic:<name>`, sent to Anthropic | Model name, key |
| Local or other OpenAI-compatible server | `openai:<name>`, sent to the address you enter | Model name, server address, key, extra request settings |

Gateways such as LiteLLM or OpenRouter connect through the third choice. **Extra request settings** is a JSON object merged into every request; `{"chat_template_kwargs":{"enable_thinking":false}}` turns thinking off for a reasoning model on llama.cpp. Select **Test**, then **Save**; the next `search_docs` call uses the new settings.

## States

| State | Meaning |
|:------|:--------|
| Not set up | The model is not connected. |
| Not checked yet | The model is connected, and nothing has used or tested it since the start or the last change. |
| Working | The last use or test worked. |
| Not working | The last use or test failed; the card shows when and why. |
| Waiting for a restart | Embedding settings are saved and apply at the next start. |
| Rejected at start | The server could not start with the saved embedding settings (see [The Restart Guard](#the-restart-guard)). |

The decision and answer states also change while `search_docs` runs: a lookup that falls back to search order, or returns results without an answer because of a failure, marks the model as not working.

The embedding state follows searches the same way. A search whose query cannot be embedded marks the embedding model as not working, with the time and the reason; the next search that obtains an embedding marks it as working. Searches during the pause after a failure send no request and leave the state as it is. In a server that hands its work to a separate worker, the searches run in the worker, and the embedding state does not follow them.

### Keyword Results When the Embedding Model Is Down

A search embeds its query before it looks anything up. When the embedding model's server cannot be reached, answers with an error, or does not answer within `queryEmbedding.timeoutMs` (10 seconds by default), the search returns full-text (keyword) results instead of failing. For `queryEmbedding.retryAfterMs` afterwards (30 seconds by default), searches skip the embedding model and answer at once from the full-text index; the search after that tries the model again. The server logs one warning per failure. Indexing still needs the embedding model. [Configuration](../setup/configuration.md#query-embedding-queryembedding) lists both settings.

A `search_docs` response built from keyword results says so in its header, with the reason, whether or not a decision or answer model is connected:

```
MODE: search-order
NOTE: Keyword search only: the embedding model could not be reached. Results can miss pages that use other words than the query.
```

The reason is one of `the embedding model could not be reached`, `the embedding model's server answered with HTTP <status>` and `the embedding model did not answer within <n> ms`; it never contains text from the model's server. With a decision model, the note follows the `ANSWER_IN_SOURCES:` line; with a written answer, it follows `MODE: answer`. When the keyword search finds nothing, the note comes before the "No results found" line. An index without an embedding model searches full text as always, and its responses carry no note. The CLI `search` command and the web UI search return keyword results the same way, without the note.

## What a Test Checks

A failed request reports its HTTP status. It also reports the server's own error message, cut to 300 characters, when the response has one of the two common error formats (`{"error":{"message":…}}`, or vLLM's `{"object":"error","message":…}`). Nothing else of a response is shown.

### Embedding Test

The test embeds a short text and reports the vector size and the time. It then embeds one text as long as the largest piece the splitter produces (`splitter.maxChunkSize`), wrapped in the page text template, compares the model with the one the libraries were indexed with, and checks the templates. When the templates set are not the ones the model's family is trained with, the test warns and shows the expected ones.

| Code | What it means | What to do |
|:-----|:--------------|:-----------|
| `dimension` | The model answered with a vector of the stated size. | Nothing. |
| `model_missing` | No model is entered. | Enter one. |
| `provider_unsupported` | The model names a provider the page cannot test. | Set that provider through the environment. |
| `key_missing` | No key is entered; the server does not start without one. | Enter a key; a local server accepts any text. |
| `template_invalid` | A template lacks `{text}`. | Add `{text}` where the text goes, or empty the field. |
| `unreachable` | Nothing answered at the address. | Check the address, and that the server runs and is reachable from this server. |
| `timeout` | The server did not answer in time. | Check that the model is loaded; raise `embeddings.requestTimeoutMs` for a slow server. |
| `key_rejected` | The server refused the key (401 or 403). | Enter the right key. |
| `not_found` | The server has no such model or no embeddings route at this address (404). | Check the model name, and that the address ends in `/v1`. |
| `request_failed` | The server answered with another error. | Read the message; check the server's log. |
| `unexpected_response`, `empty_vector` | The server answered, but not with an embedding. | Check that the address points at an embeddings server. |
| `chunk_too_large` | The server rejected a text of the largest piece size. Indexing would fail on long pages. | Raise the server's batch or context size (llama.cpp: `--batch-size` and `--ubatch-size`), or lower `splitter.maxChunkSize`. |
| `long_text_rejected` | The long text failed for another reason. | Read the message; check the server's log. |
| `reindex_required` | The model or the vector size differs from the one the libraries were indexed with. | Saving needs confirmation; index every library again after the restart. |
| `template_suggestion` | The model family is trained with input templates, and none are set. | Select **Use these**. |
| `template_mismatch` | Templates are set, but they are not the ones the model family is trained with. Search works, with worse results. | Select **Use these**, then index the libraries again. |
| `document_template_changed` | The page text template differs from the one in use. | Libraries keep vectors made with the old template until they are indexed again. |

### Decision Test

The test asks one yes-or-no question with an obvious answer. It then times eight grading requests in parallel (fewer when `decision.maxConcurrency` is lower) and one request of the size of the final ordering step, with the same wording and sizes as a real lookup, and estimates the time the stage adds to each lookup.

| Code | What it means | What to do |
|:-----|:--------------|:-----------|
| `estimate` | The time the stage adds to a lookup, measured on an idle server. | Nothing. |
| `estimate_exceeds_timeout` | The estimate exceeds `decision.timeoutMs`, so lookups would fall back to search order. | Lower **Results to rank**, raise `decision.timeoutMs`, or use a faster server. |
| `context_length` | The server's context holds the ordering step. | Nothing. |
| `context_too_small` | The ordering step does not fit the server's context (counting three characters per token). | Raise the server's context, or lower `decision.keep` or `decision.excerptChars`. See [Fitting the Context](./decision-model.md#fitting-the-context). |
| `context_unknown` | The server reports no context length, so the fit was not checked. | Nothing, or check the fit by hand. |
| `base_url_missing` | No address is entered. | Enter one. |
| `unreachable`, `timeout`, `key_rejected`, `request_failed` | As for the embedding test. | As for the embedding test. |
| `route_missing` | The server has no `/v1/systemone` route (404). | Use llama.cpp from build 11773, or the shim in front of vLLM. |
| `malformed_answer` | The server answered, but not in the decision format. | Check that the address points at a decision model server. |
| `wrong_answer` | The model answered no to a question whose answer is plainly yes. | Check that the server runs the decision model with its template. |

### Answer Test

The test asks for a one-word reply with a small output limit.

| Code | What it means | What to do |
|:-----|:--------------|:-----------|
| `replied` | The model replied, in the stated time. | Nothing. |
| `configuration_invalid` | The settings cannot make a model, for example a model without a provider part or extra request settings that are not a JSON object. | Correct the named setting. |
| `empty_reply` | The model replied with no text. A reasoning model may spend its whole output on thinking. | For llama.cpp, set **Extra request settings** to `{"chat_template_kwargs":{"enable_thinking":false}}`. |
| `unreachable`, `timeout`, `key_rejected`, `not_found`, `request_failed` | As for the embedding test. | As for the embedding test. |

## Settings in the Environment

Each field has an environment variable. A variable that is defined when the server starts wins over the value saved on the page, and the page shows that field as read-only with "Set by the server's environment". The full order is: command line, environment (including a `.env` file), saved on the page, `config.yaml`, defaults. [Configuration](../setup/configuration.md#saved-model-connections) describes it.

| Model | Field | Variable |
|:------|:------|:---------|
| Embedding | Model | `DOCS_MCP_EMBEDDING_MODEL`, or `DOCS_MCP_APP_EMBEDDING_MODEL`, which wins over it |
| Embedding | Server address | `OPENAI_API_BASE` |
| Embedding | Key | `OPENAI_API_KEY` |
| Embedding | Search text template | `DOCS_MCP_EMBEDDINGS_QUERY_TEMPLATE` |
| Embedding | Page text template | `DOCS_MCP_EMBEDDINGS_DOCUMENT_TEMPLATE` |
| Decision | Server address | `DOCS_MCP_DECISION_BASE_URL` |
| Decision | Key | `DOCS_MCP_DECISION_API_KEY` |
| Decision | Results to rank | `DOCS_MCP_DECISION_POOL_SIZE` |
| Answer | Model | `DOCS_MCP_LIBRARIAN_MODEL` |
| Answer | Server address | `DOCS_MCP_LIBRARIAN_BASE_URL` |
| Answer | Key | `DOCS_MCP_LIBRARIAN_API_KEY`; for an `anthropic` model also `ANTHROPIC_API_KEY` |
| Answer | Extra request settings | `DOCS_MCP_LIBRARIAN_REQUEST_OPTIONS` |

While a key comes from the environment, the address of the same model cannot be changed on the page, so the key cannot be sent to another server.

A secret manager that injects environment variables, such as Infisical (`infisical run -- docs-mcp-server`), keeps keys out of every file on the server. To let nobody change the models from the page, set `connections.editable` to `false` (`DOCS_MCP_CONNECTIONS_EDITABLE=false`): the page then shows the connections and their states, read-only. Read-only mode and a server that hands its indexing to a separate worker lock the page the same way.

## The Restart Guard

Saved embedding settings stay unconfirmed until a start has opened the database with them. Just before the database opens, the server records an attempt; just after, it confirms the settings. A start that finds unconfirmed settings with an attempt already recorded knows that the previous start failed with them. It marks them rejected and starts with the embedding settings it last started with, kept from before the save; without such settings, it starts as if nothing were saved. A container with a restart policy therefore comes back on its own after one failed start, and the card shows "Rejected at start" with the reason. Saving again clears the mark and tries the settings again.

**Remove saved settings** on the embedding card discards a save that no start has confirmed yet and returns to the settings in use. Saved embedding settings that the running server uses cannot be removed, because the next start would use a different model than the stored vectors; supply the same settings through the environment, restart, and remove them afterwards.

## Where the Settings Are Stored

The page saves to `connections.json` in the configuration directory, next to the default `config.yaml`:

| Platform | Path |
|:---------|:-----|
| macOS | `~/Library/Preferences/docs-mcp-server/connections.json` |
| Linux | `$XDG_CONFIG_HOME/docs-mcp-server/connections.json`, which defaults to `~/.config/docs-mcp-server/connections.json` |
| Windows | `%APPDATA%\docs-mcp-server\Config\connections.json` |
| Docker image | `/config/docs-mcp-server/connections.json` |

`DOCS_MCP_CONNECTIONS_FILE` names another path. The file holds keys unencrypted, readable by its owner only where the platform supports file permissions. Keys never leave the server through the page: it shows only whether a key is set and where it comes from. [Infrastructure Security](../infrastructure/security.md#model-connections) describes what the page adds to a server without a sign-in. Deleting the file removes every saved setting.

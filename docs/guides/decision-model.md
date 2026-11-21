# Decision Model

A decision model reads a record and answers typed questions about it (pick one option, yes or no, a graded score) with a probability for every option, in one forward pass and without writing text. With one configured, the `search_docs` MCP tool puts the result that answers the question first and says whether any result answers it at all.

The stage is optional and off by default. Without it, `search_docs` returns results in the order hybrid search scores them, and its responses are the same as in a server without the stage. The CLI `search` command and the web UI always use search order.

## What the Stage Does

For each `search_docs` call, the stage:

1. retrieves `decision.poolSize` results (50 by default), or the caller's `limit` when that is larger;
2. has the model grade each result on its own: how well does the start of the result (`firstCutChars` characters) answer the question, on four levels from "unrelated" to "fully answers". Up to `maxConcurrency` of these requests run at the same time. Results with the same grade keep their search order;
3. has the model read the best `keep` results together (8 by default, each cut to `excerptChars` characters) and answer three questions in one request: which result answers the question best, whether the answer is in the results at all, and whether the results answer every part of the question;
4. returns the caller's `limit` results: the kept ones ordered by the model's choice, then the others in the order of step 2.

When there are no more results than `keep`, step 2 is skipped. Each result is ranked as returned; two results from the same page stay two results. [What the Model Reads](#what-the-model-reads) describes the settings that change where the excerpts start, which results step 3 reads and the reading mode of each request.

```mermaid
flowchart TD
    A[search_docs] --> B{Decision model configured and ranking auto}
    B -- no --> C[Search with the caller's limit and respond as without the stage]
    B -- yes --> D{Paused after a failure}
    D -- yes --> E[Search with the caller's limit and respond in search order with a note]
    D -- no --> F[Search with poolSize results]
    F --> G[Grade each result alone]
    G --> H[Read the best keep results together]
    H --> I[Respond with limit results in the model's order and the verdict]
    G -- failure or deadline --> J[Respond with the first limit results in search order with a note and pause]
    H -- failure or deadline --> J
```

Errors of the search itself, such as an unknown library or version, reach the caller as without the stage, and the model is not asked.

## What the Model Reads

Six settings change what the model reads in steps 2 and 3. Their defaults keep the steps as described above.

**Where the excerpts start.** With `decision.excerptAnchor: match`, the grading excerpt and the choosing excerpt of a long result both start at its best-matching chunk, the chunk that scored highest in the search, moved back near the end of the result so they stay full. When the chunk's text is not found in the result as returned, grading reads the chunk itself and choosing reads from the start. With `decision.includeHeadings: true`, a line such as `[Title > Section > Subsection]`, built from the page title and the chunk's heading path, goes in front of each excerpt; the last heading is left out when it repeats the title. The line does not count against `firstCutChars` or `excerptChars`.

**Which results are read together.** `decision.keepRule` chooses the `keep` results of step 3:

- `first-cut` (default) takes the best graded, as above;
- `fused` grades as above, then orders the results by `1/(10 + search rank) + 1/(10 + grading rank)`, ties by search rank, and takes the first `keep`;
- `search` makes no grading request: step 2 is skipped and step 3 reads search's first `keep`.

The results not read follow in the same order.

**Reading modes.** A two-way model can read a request `bidirectional` or `causal`. `decision.firstCutAttention`, `pickAttention` and `verdictAttention` send that mode as `attention_mode` in the requests they govern; empty sends nothing, and the server uses its default. When `verdictAttention` is set, step 3 becomes two requests started together over the same results: the choice alone, read in `pickAttention`, and the two yes/no questions, read in `verdictAttention`. Either failing fails the stage, as the one request does. In two-way mode the model reads the whole input once per question, so moving the yes/no questions to a one-way request makes their read the cheaper kind. These settings need a server that honours a per-request `attention_mode`, as H2O's vLLM build does. How a server that does not know the field responds has not been measured; leave them empty there.

### Measured Values

A tuning run of 263 questions over an index of three libraries, served by H2O's vLLM build two-way with FP8 weights, measured these values best:

```yaml
decision:
  excerptAnchor: match
  includeHeadings: true
  keepRule: search
  keep: 12
  verdictAttention: causal   # needs a server that honours attention_mode
  answerThreshold: 0.6
librarian:
  sourceAnchor: match
```

Of the 219 questions with a known right page, the right page came first for 179 and in the top 3 for 212, against 166 and 186 with the defaults, at a median of 1.90 s against 2.01 s. The 0.6 threshold brought wrong `yes` verdicts on the 44 unanswerable questions from 7 to 3. At `keep` 12 and `excerptChars` 8,000, about 4 % of lookups exceeded the engine's 20,480-token input, and the engine then selected the parts of the input that match the question. When a pick must never exceed that limit, use `keepRule: fused` with `keep: 8` instead (174 first places).

The code defaults are unchanged: an installation that sets nothing sees no change, and a server without per-request reading modes keeps working.

## Trace File

`decision.traceFile` names a file to which every lookup that reaches the ranker appends one JSON line: the query, library and version, timings, the token counts the server reported and whether it shortened the input, each candidate's grade, pick probability and positions, the settings applied, the verdict, and the error when the ranker failed. A line holds the query, never a key. The write is fire-and-forget: it never fails or delays a lookup, a failed write is logged once per file, and with the setting empty nothing is collected. The folder is created when missing.

## Enabling It

Point `decision.baseUrl` at a server that serves `POST /v1/systemone` (see [Serving a Model](#serving-a-model)):

```bash
DOCS_MCP_DECISION_BASE_URL="http://127.0.0.1:8741" \
npx @arabold/docs-mcp-server@latest
```

or in `config.yaml`:

```yaml
decision:
  baseUrl: http://127.0.0.1:8741
```

Set `decision.apiKey` (`DOCS_MCP_DECISION_API_KEY`) when the server expects a bearer token. [Configuration](../setup/configuration.md#decision-model-decision) lists every setting.

A caller turns the stage off for one request with `ranking: "off"` on `search_docs`; the response is then the same as without a decision model. The default is `ranking: "auto"`.

## The Response Header

A response the stage ordered begins with header lines, then a blank line and the result blocks in their usual format:

```
MODE: ranked
ANSWER_IN_SOURCES: yes (0.93)
BEST_SOURCE: https://neon.com/docs/introduction/branching (0.84)
ALL_PARTS_IN_SOURCES: yes (0.81)

------------------------------------------------------------
Result 1: https://neon.com/docs/introduction/branching
...
```

`ANSWER_IN_SOURCES` is `yes` when the model's probability that the results contain the answer is at least `decision.answerThreshold` (0.5 by default), and `no` otherwise. The number is that probability to two decimal places. After a `no`, a further line says the results are the closest matches and probably do not answer the question. The results are still returned: the verdict can be wrong, and the caller decides what to do with it.

After a `yes`, the `BEST_SOURCE` line names the page the model judged to answer best, which is the first result, and the probability the model gave that pick, to two decimal places. The pick is made among all the results the model read together, and the probability that none of them answers keeps its share, so the number says how sure the model is of this page, while `ANSWER_IN_SOURCES` says how sure it is that the answer is somewhere in the results. The line names the page by URL, because a written answer numbers its sources differently. After a `no` the line is left out. Nothing in the server acts on the number: the order of the results, the verdict and the written answer are the same whatever it is.

After a `yes`, the `ALL_PARTS_IN_SOURCES` line says whether the results the model read together answer every part of the question: `yes` when the model's probability is at least 0.5, a fixed value rather than a setting, and `no` otherwise, followed by that probability to two decimal places. It comes directly after the `BEST_SOURCE` line, or after the `ANSWER_IN_SOURCES` line when there is no best source. A question can ask for two things when the results cover only one: `ANSWER_IN_SOURCES` is then `yes`, and `ALL_PARTS_IN_SOURCES: no` says that part of the question is probably unanswered. The line does not catch a question whose topic the results cover while the one detail it asks for is missing, so a `yes` is no guarantee. A written answer carries the line too, next to its own `STATUS`; the two are not reconciled. After a `no` verdict the line is left out. Nothing in the server acts on it: the order of the results, the verdict and the written answer are the same whatever it says.

```
MODE: ranked
ANSWER_IN_SOURCES: no (0.07)
NOTE: These are the closest matches; they probably do not answer the question.
```

When the stage fails, the response begins with `MODE: search-order` and a `NOTE:` line giving the reason, and the results are the first `limit` in search order:

```
MODE: search-order
NOTE: Results are in search order: could not reach the decision model (ECONNREFUSED).
```

The stage fails when the model server cannot be reached, answers with an error status or with something the stage cannot use, or does not finish within `decision.timeoutMs` (20 seconds by default) for both steps together. After a failure the stage is skipped for `decision.retryAfterMs` (30 seconds by default), so a server that is down costs one timeout rather than one per lookup. During that time responses begin with `MODE: search-order` and a note that the stage is paused. The next call after the pause tries the model again.

A response without results, a response with `ranking: "off"` and a response from a server without a decision model have no header.

## Serving a Model

The stage speaks the `/v1/systemone` route. Two servers provide it for H2O-Lightning-4B (Apache-2.0, with GGUF and MLX builds).

### llama.cpp

llama.cpp serves `/v1/systemone` from build 11773. Run the model as its own instance, next to any embedding server:

```bash
llama serve -m h2o-lightning-4b-Q8_0.gguf --alias h2oai/h2o-lightning-4b \
  --host 127.0.0.1 --port 9932 -c 40960 -np 1 --no-kv-unified -ngl 99
```

This is the command of the measurements, run with build b12445 on Windows (`llama.exe`); pass the same options to the server binary of your build. Then set `decision.baseUrl` to `http://127.0.0.1:9932`. The Q8 file took about 5.8 GB of GPU memory at the full 40,960-token context.

With one slot (`-np 1`), llama.cpp answers the grading requests one after another, so a lookup takes longer than on vLLM. See [Sizing poolSize](#sizing-poolsize).

### vLLM

H2O-Lightning's own serving script starts vLLM and a shim in front of it; the shim serves `/v1/systemone`. Follow the model card to install it. The measurements behind the defaults used stock vLLM with FP8 weights, a 16,384-token context and up to 16 requests at a time on an RTX 4070 (12 GB):

```bash
export MAX_LEN=16384
export GPU_UTIL=0.72
export VLLM_ARGS="--quantization fp8_per_tensor --max-num-seqs 16"
bash h2o-lightning-4b/serve.sh
```

The shim listened on port 8741, so `decision.baseUrl` is `http://127.0.0.1:8741`. vLLM takes the grading requests in parallel; at the defaults the stage added about two seconds to a lookup. FP8 needs an RTX 40-series or newer card.

## Fitting the Context

The request that reads the kept results together holds `keep` results of up to `excerptChars` characters each, plus the question. At the defaults, eight results of 8,000 characters come to about 16,000 tokens at worst and about 5,000 at the median measured, which fits a 16,384-token context. Lower `keep` or `excerptChars` for a smaller context.

The H2O shim shortens a state that is too long instead of refusing it, so an overflow lowers the quality of the order without an error. On llama.cpp, the context of one slot is `-c` divided by `-np` when `--no-kv-unified` is set; that is the context the request must fit.

`keep` is at most 15, because the choice question adds a "none" option and a choice question has at most 16 options.

## Sizing poolSize

A lookup asks the model `poolSize` grading questions and one ordering question, all within `timeoutMs`. A server that takes the grading requests in parallel (vLLM) handles the default pool of 50 in about two seconds. A server that takes them one at a time (llama.cpp with one slot) takes several times as long, and a slow one can exceed `timeoutMs` on every lookup: every response then begins with `MODE: search-order` and a note that the model did not finish in time.

When that happens, lower `decision.poolSize` (for example to 20), or raise `decision.timeoutMs` if the extra wait is acceptable. A smaller pool gives the model fewer candidates to choose from: a result that search ranks below the pool size cannot be moved first.

`maxConcurrency` limits how many grading requests are in flight. Keep it at or below the number of requests the server takes at the same time (`--max-num-seqs` on vLLM, `-np` on llama.cpp); a higher value only queues them at the server.

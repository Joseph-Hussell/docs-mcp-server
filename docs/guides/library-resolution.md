# Library Resolution

`search_docs` takes `library` as an optional input. Without it, the server asks the [decision model](decision-model.md) which indexed library the query is about and searches that library when the model is sure. When the model is not sure, or no decision model is configured, the response lists the indexed libraries that may fit, and the caller repeats the call with `library` set.

With a decision model, a search also covers the other libraries of the searched library's family, such as `supabase-js` for `supabase`, and the decision model ranks the results of all of them together.

With a named library and no decision model, `search_docs` responds exactly as without this feature. The CLI `search` command and the web UI always search the library they are given.

## What Happens to a Query

```mermaid
flowchart TD
    A[search_docs] --> B{library given}
    B -- yes --> C{Decision model configured and ranking auto}
    C -- no --> D[Search the library]
    C -- yes --> E[Search the library and its siblings, rank together]
    B -- no --> F{version given}
    F -- yes --> G[Error: version needs library]
    F -- no --> H{Libraries indexed}
    H -- no --> I[No-library response: nothing indexed]
    H -- yes --> J{Decision model configured}
    J -- no --> K[No-library response with libraries sharing words with the query]
    J -- yes --> L[Ask the decision model which library]
    L -- failure or deadline --> K
    L -- none or below threshold --> M[No-library response with the model's closest libraries]
    L -- sure pick of a reference name --> N[No-library response: the library is not indexed]
    L -- sure pick --> E
```

### Choosing the Library

The server offers the decision model every library that has indexed documents, by name and description, together with the reference names and the option "None of these, or the question does not say", all in name order in one question.

The reference names are a fixed list of 43 well-known libraries, such as `react`, `stripe` and `django`, which are never searched. They give a question about a library that is not indexed somewhere to go, so the model does not push it onto an indexed library. A reference name is left out when an indexed library has the same name, or one of the two names starts with the other, compared lower-cased with letters and digits only (`next.js` and an indexed `nextjs`, `postgres` and `postgresql`).

One question holds up to `libraries.optionsPerQuestion` indexed libraries (100 by default) beside the reference names. With more libraries, the libraries are split into groups asked in parallel, each with the reference names; the picks that are indexed libraries go to the next round, and the last round is one question, again with the reference names. The pick of that question and its probability are the result.

The server searches the pick when it is an indexed library and its probability is at least `libraries.confidenceThreshold` (0.8 by default). A reference name picked at or above the threshold means the question is about a library that is not indexed, and the response says so without searching. The whole choice has one deadline, `libraries.timeoutMs` (5 seconds by default). A failure or a missed deadline counts as a failure of the decision connection, and the response lists libraries instead of returning an error.

A `version` without `library` is rejected: a version only means something for a named library.

### Searching a Family

When the decision model ranks a search, the server also searches up to `libraries.familyLimit - 1` other libraries of the family (2 by default, in name order) at their newest versions, with the same query and pool size. The results of all of them form one pool for the ranking. A family member whose search fails is left out; the search itself still succeeds. `version` applies only to the searched library.

Without ranking (no decision model, `ranking: "off"`, or the stage paused after a failure), only the searched library is searched, so results in search order never mix libraries.

## The Response

### Header Lines

A response from a chosen library or a family search has one or two more header lines after the mode line:

```
MODE: ranked
LIBRARY: neon (chosen from the question, 0.97)
ALSO_SEARCHED: neon-serverless
ANSWER_IN_SOURCES: yes (0.93)
BEST_SOURCE: https://neon.com/docs/introduction/branching (0.84)
ALL_PARTS_IN_SOURCES: yes (0.81)
```

`LIBRARY` appears only when the server chose the library; the number is the probability of the pick to two decimal places. `ALSO_SEARCHED` appears only when other libraries of the family were searched without an error. A response without results names the library searched in its `No results found` line.

### No Library Chosen

When no library is chosen, the server does not search, and the response says why and lists the closest libraries with their descriptions:

```
MODE: no-library
NOTE: No library was chosen: the question does not clearly identify one library (closest: neon, 0.47).

Call search_docs again with `library` set to one of the indexed libraries. Closest:
- neon: Neon Docs
- supabase
```

The reasons are:

| Reason | When |
|:-------|:-----|
| `no library was named` | No decision model is configured. |
| `the question does not say which library it is about` | The decision model picked "none" or a reference name below the threshold, or no question of a round picked an indexed library. |
| `the question appears to be about <name>, which is not indexed` | The decision model picked the reference name `<name>` at or above the threshold. |
| `the question does not clearly identify one library (closest: <name>, <p>)` | The picked indexed library's probability is below `libraries.confidenceThreshold`. |
| `no library was named and the decision model did not answer` | The decision model failed or missed the deadline. |
| `no library is indexed` | No library has indexed documents. |

After an answer of the decision model's last question, the list holds the indexed libraries of that question, most probable first; reference names are never listed. Otherwise it holds the libraries whose name or description contains the most distinct words of the query (words of three or more letters or digits), then the others, by name. The list has at most `libraries.candidateLimit` entries (8 by default). With nothing indexed, the list is replaced by `No documentation is indexed on this server yet.`

## Descriptions and Families

Every indexed library has a description and a family.

- **Description**: the one set with `describe_library`; otherwise the title of the library's root page, cut to 120 characters; otherwise empty. The root page is the page whose URL is the source URL the library was indexed from (ignoring a trailing slash); otherwise the page with the lowest depth, first by URL. The title is read once per library and index date.
- **Family**: a library with a family label set belongs to exactly the libraries with the same label (ignoring case). A library without a label shares a family with the other libraries without one that were indexed from the same site and whose names begin with the same word.
  - The site is the host of the source URL without a leading `www.` or `docs.`; for `github.com` it includes the owner (`github.com/supabase`).
  - The first word is the name up to the first `-`, `_`, `.`, `/` or space, lower-cased, without a leading `@`.
  - A library without an `http` or `https` source URL has no family by rule.

So `supabase` indexed from `https://supabase.com/docs/guides/` and `supabase-js` from `https://supabase.com/llms/js.txt` are one family, while `react` from `react.dev` and `react-native` from `reactnative.dev` are not.

### Setting Them with describe_library

The `describe_library` MCP tool reports a library's description and family and where each comes from. Given `description` or `family`, it sets them first; an empty string removes what was set.

```
Library: neon
Description: Serverless Postgres that scales to zero (set here)
Family: by rule (same site and same first word of the name)
Searched together with: neon-serverless
```

A description is one line of at most 300 characters; a family label is at most 60 characters. A short description that names what the library does helps the decision model with questions that do not name a product. `describe_library` rejects a library that does not exist with the same error as a search of it, and is not available in read-only mode. A library that exists but has no indexed documents yet, such as one still being scraped, takes the values and reports them without siblings.

Values set with `describe_library` are kept in `library-catalog.json`, in the directory of the saved model connections file (`connections.json`), or at `libraries.catalogFile`. The file holds only values that were set, keyed by library name, and survives restarts, re-indexing and removing and re-adding a library. Changes to the file on disk are read on the next lookup; a file that cannot be read is moved aside as `library-catalog.json.invalid-<time>` and read as empty. The list of libraries with their descriptions and families is kept for 30 seconds.

## Settings

| Setting | Default | Effect |
|:--------|:--------|:-------|
| `libraries.confidenceThreshold` | `0.8` | Probability at or above which a pick is searched. |
| `libraries.optionsPerQuestion` | `100` | Indexed libraries per question, beside the reference names. |
| `libraries.familyLimit` | `3` | Libraries searched together, the searched one included. `1` searches no siblings. |
| `libraries.candidateLimit` | `8` | Libraries listed when none is chosen. |
| `libraries.timeoutMs` | `5000` | Deadline for choosing the library (ms). |
| `libraries.catalogFile` | `""` | Path of the catalog file; empty puts it beside `connections.json`. |

Each setting has an environment variable named after its path, such as `DOCS_MCP_LIBRARIES_CONFIDENCE_THRESHOLD`. [Configuration](../setup/configuration.md#libraries-libraries) lists them with their ranges.

A search without `library` makes one request to the decision model for up to 100 libraries, and a few more in rounds for more. A family search grades up to `familyLimit` pools in the decision stage, within the same `decision.timeoutMs`. On a slow decision server, lower `libraries.familyLimit` or `decision.poolSize`.

## How the Defaults Were Measured

The defaults come from tests on 2026-11-19 against H2O-Lightning-4B on vLLM. With only the indexed libraries as options, the model was overconfident when few were indexed: through the built server with three libraries (`neon`, `supabase`, `supabase-js`), 5 of 22 questions that name no product were sent to `supabase` at 0.85 to 0.91, and 3 of 10 questions that name a product fell below the threshold because siblings shared the probability.

With the same three libraries plus the reference names, in one question:

| Questions | Result at threshold 0.8 |
|:----------|:------------------------|
| 10 that name an indexed product | 10 sent to the right library, probability 0.90 to 0.99 |
| 22 that name no product (all about Neon) | 21 no library, 1 sent to `neon` (0.92, right), 0 sent to a wrong library |
| 4 about nothing indexed | 0 searched; "useEffect cleanup function in React" picked the reference name `react` at 0.99 |

The threshold of 0.8 lies between the lowest right pick (0.90) and the highest wrong pick (0.76). In an earlier test, one question with 123 names scored as well as rounds of 15, and its probabilities separated better for questions that name no product (0.31 to 0.52, against 0.51 to 0.70 in rounds), so one question holds up to 100 libraries. The option keys are `l1`, `l2`, … rather than names, so a name with unusual characters cannot break the request.

The numbers rest on a few dozen questions; the threshold and the question size are settings for that reason.

---
status: draft
priority: medium
depends-on: [2026-10-18-chat.md]
packages: [modules/ai, modules/anthropic, modules/openai, modules/conversation, modules/ai-chat, modules/ui, modules/ui-react, modules/ui-react-radix, modules/text, modules/embedding, modules/vector-store, modules/vector-store-memory, modules/vector-store-pgvector, modules/retrieval, examples/chat-with-sources, apps/authoring-agent]
refinement: not-ready
---

# Cited answers in the AI chat

## Problem

A chat reply cannot say where its answer came from. The chat can draw a "Sources" list, and the contract has a `citation` part, but nothing produces one:
- **Providers drop citations.** Anthropic's citations are kept only for replay and never yielded. No document is sent with citations enabled, and no search result block exists. OpenAI maps none.
- **Tool results cannot be cited.** A search or retrieval tool returns plain text to the model, with no way to mark a passage as citable.
- **Citations would vanish on reload.** The agent records a reply as plain text, so any part shown live is lost when the conversation is read back.
- **A citation needs a URL.** A document has no valid shape, and citations without one are dropped silently.
- **No retrieval.** Nothing splits a document into passages, indexes it, or turns a question into matching passages.
- **Re-indexing is unsafe.** A vector store can only upsert by id and delete by filter, so replacing a document's passages either leaves stale ones that get cited or a moment where the document is missing, and two racing re-indexes can leave both.

## Constraints

None.

## Surface

**Added**
- `Ai.Source` / `Conversation.Source` — `{ url, title, mediaType? }`, what a citation points at.
- `source` on `ai` `text` and `file` parts — marks the part citable.
- `modules/ai/conformance/source-markers.json` — vectors for the `[src<n>]` source-marker codec.
- `[src<n>]` — the marker a model without native citations is asked to write.
- `ERR_AGENT_TOOL_RESULT_INVALID` — a tool's `result:` produced a value that is not a string, a part or a list of parts.
- module `text`, kind `Text.Split` (`chunkSize`, `chunkOverlap`; `{ text }` → `{ chunks }`) — cuts text into chunks.
- `TEXT_SPLIT_OVERLAP_TOO_LARGE` / `ERR_TEXT_SPLIT_OVERLAP_TOO_LARGE` — `chunkOverlap` not below `chunkSize`.
- `batchSize` on `Embedding.Model` — the most texts one embedding request carries; each backend's schema sets its own default (`OpenAI.EmbeddingModel`: 256).
- `VectorStore.GroupedStore` — a store that replaces a group of records atomically.
- `VectorStore.Replace` — `{ group, revision?, items: [{ vector, metadata? }] }` → `{ ids, outcome: replaced | superseded }`.
- `replace` — a member of the `@telorun/vector-store` store interface.
- a `group_key` column and its index in the `vector-store-pgvector` table, and a `<table>_groups` table (`group_key`, `revision`) holding each group's revision and tombstone.
- module `retrieval` — `Retrieval.Corpus` (`model`, `store`).
- `Retrieval.Index` (`corpus`) — `{ url, title, mediaType?, passages, revision? }` → `{ outcome }`.
- `Retrieval.Search` (`corpus`, `topK`) — `{ query }` → `{ passages: [{ text, url, title, mediaType?, score }] }`.
- `Retrieval.Delete` (`corpus`) — `{ url, revision? }` → `{ outcome }`.
- `Ui.Chat` `show.citations` / `show.sources` — draw the markers / the sources list.
- `chatCitation` — keyed text, a marker's accessible name.
- `chat-citation`, `chat-source-number` — renderer parts.
- `examples/chat-with-sources`.

**Changed**
- A `citation` part, in `ai` and in `conversation` and on the `ai-chat` wire, is `{ type: citation, source, quote? }`.
- `Ai.Tools.result` — typed as a string, a sendable part (`text`, `image`, `audio`, `video`, `file`) or a list of them.
- `onToolError` on `Ai.Agent` / `Ai.AgentStream` — an invalid `result:` mapping is not a tool error and always fails the invocation.
- `Ai.Agent` / `Ai.AgentStream` — the recorded assistant message keeps every part in order.
- A `citation` part, and a `text` part whose text is empty, in a request is never sent to the model; Anthropic's exception keeping an empty text in a tool result goes.
- Anthropic requests — a sourced text part is a `search_result` block, a sourced file a document block, with citations enabled; returned citations are yielded.
- OpenAI chat and responses — citations are yielded from source markers.
- `ai-chat` — each upload sent to the model carries its filename and `attachment:<id>` as its source, `conversations/<conversation>/attachments/<id>` on the wire.
- `chat-source` — one entry per source, holding that source's `chat-source-quote`s.
- The chat transcript export — writes `[n]` markers and the numbered sources list.

**Removed**
- `citation` — the untyped object on an `ai` `citation` part, replaced by `source` and `quote`.
- `url`, `title` — the flat keys of a `conversation` `citation` part, replaced by `source`.

## Vocabulary

`+0 −0`. None. Every new term is a module kind, key or shape, looked up on the hub; no built-in kind, key, annotation, tag, fragment, CEL root or catalog function changes. The examples' optional map entry (`{?'mediaType': p.?mediaType}`) and `json(...)` already exist.

## Impact

**Performance:** A re-index is one locked transaction on pgvector, proportional to the document's passages; embedding requests are split by `batchSize`; providers without native citations scan streamed text once for markers; search is unchanged.
**Complexity:** One citation shape on each side of `ai-chat` and two new renderer parts; a marker codec pinned by vectors; Anthropic block-mapping rules; the agent recording every part; a typed `result:`; an atomic, revision-ordered `replace` with tombstones in each vector backend (pgvector: one groups table) and one shared contract fixture; a batching loop in `embedding`; a small `text` controller; a `retrieval` module with no controller; `chatCitation` in fourteen languages.

## Solution

**A source is something a reader can follow**: `{ url, title, mediaType? }`, `url` a URI reference.
- For a web page, `url` and `title` are the page's.
- For a document, `title` is its filename and `url` downloads it; `mediaType` marks the link as a download.
- A client resolves a relative `url` as it resolves a media part's — against the conversation endpoint's base — so an author writes a root-relative (`/documents/handbook.pdf`) or absolute URL. The renderer's link-address rule draws an unsafe scheme as plain text.
- It is `Ai.Source` in `ai` and `Conversation.Source` in `conversation`, the same fields. `ai-chat` translates an attachment's url (`attachment:<id>` ↔ `conversations/<conversation>/attachments/<id>`) with the mapping it already applies to media urls, including sourced parts inside forwarded tool results.

**A citation is a part** `{ type: citation, source, quote? }`, in `ai`, in `conversation` and on the wire, placed in the reply's ordered parts right after the text it supports, with no character offsets.

**The recorded assistant message keeps every part in order.** `Ai.Agent` and `Ai.AgentStream` fold the text and reasoning deltas and each content part into the message they record. Citations, reasoning and refusals then survive a reload.

**Two parts in a request are never sent to a model**, whatever the provider — two rules in `@telorun/ai`, applied before source numbering and before any provider mapping:
- a citation part: a recorded citation has no faithful encoding (OpenAI has no slot; Anthropic needs locations Telo does not keep), and the source it named is still offered by its sourced part;
- a `text` part whose text is empty, sourced or not: it carries nothing, and a provider such as Anthropic refuses an empty block, so one search hit without a snippet would fail the round. This replaces the `anthropic` module's own rule and ends its exception for tool results. A tool message left with no parts still answers its call.

**Citable content is any `text` or `file` part carrying `source`**: a tool result, a user's attachment, resolved content. The request's sources are its sourced parts, replayed history included. The rest is per provider:
- **Anthropic:** maps a sourced text part to a `search_result` block and a sourced file to a document block, with citations enabled. It yields each returned citation, resolved to the request's own source, after its text, with `cited_text` as `quote`. Its documented all-or-none rules are met:
  - in a request carrying any sourced part, every document block has citations enabled, sourced or not;
  - in a tool result holding any sourced text part, every text part is a `search_result`; an unsourced one takes the tool call's id as its source and the tool's name as its title;
  - a citation located in a block with no Telo source yields no part; a location naming no block of the request is `ERR_MODEL_RESPONSE_INVALID`.
- **Providers without native citations** (OpenAI chat and responses, any later one): use one shared source-marker codec from `@telorun/ai`.
  - It labels each sourced part `[src<n>]` where it stands, numbered by first appearance in the request, and adds a fixed instruction to cite with them. While history replays unchanged, a source keeps its number across tool rounds and turns, and the prompt-cache prefix stays stable.
  - It turns each marker naming an offered source into a citation part as the text streams. A marker naming no offered source stays in the text as written.
  - Its behaviour is pinned by vectors in `modules/ai/conformance/source-markers.json`.
- **A request with a response format** (`Ai.StructuredOutput`, or an agent round sent with an output schema) enables no citations and applies no codec, for every provider: sourced parts go as their plain content and no citation part is yielded. The call is never refused.

**Authors compose; the agent names no domain.**
- **Web search** is a `WebSearch.Engine` (e.g. `Brave.WebSearchEngine`) mounted through `Ai.Tools`, and **retrieval** is a `Retrieval.Search`, likewise.
- **Each tool's `result:` maps the answer to sourced parts.** `Ai.Tools.result` becomes typed — a string, an `Ai.ContentPart` of a sendable type (`text`, `image`, `audio`, `video`, `file`), or a list of them — so a misspelt `source` or a `citation` part is refused before the app runs. A value meant as JSON is written `json(...)`, which the field's description, hover and docs say; omitting `result:` still writes the whole output as JSON.
- **A `dyn` value is judged at run**, as every typed `inputs:` is: one of the wrong shape fails with `ERR_AGENT_TOOL_RESULT_INVALID`, naming the tool, the first invalid path and `json(...)`. It is a fault in the manifest, not a tool error, so it fails the invocation whatever `onToolError` says, instead of reaching the model as a tool failure it would retry.
- **Attachments are citable automatically:** `ai-chat` marks each upload it sends the model with its filename as title and `attachment:<id>` as url, which reaches the client as `conversations/<conversation>/attachments/<id>`, a route that refuses a file of another conversation.

**Retrieval** comes as two new modules, both MIT, each with docs and a README, over one new `vector-store` level.
- **`text`** — operations on text values, beside `collection` and `stream`:
  - `Text.Split` cuts `{ text }` into `{ chunks: [string] }` of at most `chunkSize` code points, by a closed algorithm the `text` docs state in full so every kernel cuts alike — the recursive character splitter, with no locale-dependent segmentation:
    - pieces, coarsest first: a blank line; a line break (`\r\n`, `\n`, `\r`); a sentence end (`.`, `!`, `?` followed by whitespace, or `。`, `！`, `？`); Unicode `White_Space`; finally a hard cut at code points. A separator stays with the piece before it;
    - pieces merge greedily while the spanned text fits `chunkSize`; a larger piece is split at the next level;
    - each chunk is the input substring it spans, trimmed, so a quote matches the source verbatim; an empty chunk is dropped, so empty text yields no chunks;
    - the next chunk starts at the latest piece boundary sharing at most `chunkOverlap` code points with the previous one — exact at the code-point level.
  - A `chunkOverlap` not below `chunkSize` is refused at check and at creation.
  - Its consumers include retrieval, where chunks become passages, and map-reduce summarising of a long document with `Ai.Text` (one call per chunk, then one over the summaries), which imports neither `embedding` nor `retrieval`.
- **`embedding`** — `Embedding.Query` and `Embedding.Passage` send at most the model's `batchSize` texts per request, in order, summing the usage. `batchSize` is declared on `Embedding.Model`; each backend's schema sets its default — `OpenAI.EmbeddingModel`'s is 256, under both of the API's per-request limits for passages up to about 4,000 characters.
- **`VectorStore.GroupedStore`** extends `VectorStore.Store` with an atomic `replace`. `VectorStore.Replace` names it in its `store` slot and replaces every record of a `group`:
  - A reader sees the group's previous records or its new ones, never both and never neither.
  - Calls on one group take effect one at a time. A failed or crashed call leaves the previous records untouched.
  - A call whose `revision` is lower than the group's stored revision answers `superseded` and changes nothing; a call without `revision` always replaces and clears the stored revision.
  - Empty `items` removes the group's records. With a `revision`, the group's revision stays behind as a tombstone, so a late, older call cannot bring a removed document back; without one, nothing stays. The store mints the ids.
  - `vector-store-memory` swaps the group in one step and keeps the revision in a per-group entry. `vector-store-pgvector` runs one transaction under a per-group advisory lock — read the revision from `<table>_groups`, delete the group's records, insert in batches, write the revision, commit — and creates the `group_key` column, its index and the groups table at start-up when absent, under one advisory lock so replicas booting together do not race. A record written before the column existed has no group and is never touched by `replace`.
  - A backend without multi-record atomicity implements only `VectorStore.Store`; a corpus over it is `REFERENCE_KIND_MISMATCH` at check.
- **`retrieval`** (imports `embedding`, `vector-store`; not `ai`) declares only templated kinds and ships no controller:
  - **`Retrieval.Corpus`** pairs one `Embedding.Model` with one `VectorStore.GroupedStore` (`model`, `store`), so `Index` and `Search` over one corpus use one model.
  - **`Retrieval.Index`** (`corpus`) takes `{ url, title, mediaType?, passages, revision? }` and answers `{ outcome }`: `Embedding.Passage`, then `VectorStore.Replace` with `group` the `url` and each record's metadata `{ text, url, title, mediaType? }`. With no passages — a scanned PDF with no text layer, an emptied page — it skips embedding and replaces with no items, so the document's old passages stop being cited.
  - **`Retrieval.Search`** (`corpus`, `topK`) takes `{ query }` and answers `{ passages: [{ text, url, title, mediaType?, score }] }`: `Embedding.Query`, then `VectorStore.Match`, the stored metadata held to the output at the boundary.
  - **`Retrieval.Delete`** (`corpus`) takes `{ url, revision? }`, answers `{ outcome }`, and is `VectorStore.Replace` with no items.
  - **`revision`** is a monotonic integer per document — its version counter, or its modification time as an integer — passed to both `Index` and `Delete` by a pipeline that can deliver out of order.
  - **A document is its `url`.** There is no separate document id. The source fields are flat, as in `WebSearch.Results`; the author's `result:` builds `source` from them.
  - **Ingestion is a `Telo.Sequence`:** extract the text (`PDF.Text`, `Ocr.Recognizer`, plain text), split it, index it.

**The chat UI** follows the Perplexity / ChatGPT pattern:
- **Markers:** numbered superscripts (`chat-citation`) sit where each citation is. Each opens its source in a new tab, or downloads a document. The source's title is its accessible name, through the keyed text `chatCitation`.
- **Sources list:** the existing `chat-sources` list under the reply holds one `chat-source` per source, numbered by `chat-source-number`, showing its title link and its `chat-source-quote`s.
- **Numbering:** per reply, by first citation, one number per URL, never renumbered while streaming.
- **Switches:** `Ui.Chat.show.citations` and `Ui.Chat.show.sources`, both on by default.
- **Export:** the transcript export writes `[n]` markers and each reply's numbered list.
- **Themes:** the default and Radix themes style `chat-citation` and `chat-source-number`.

## Examples

### A chat that cites the web and its own documents

`examples/chat-with-sources/telo.yaml`. The handbook PDF and the FAQ ship in `documents/`, served at `/documents/<file>` and indexed at boot; a reply cites a web page, a handbook passage (downloading the PDF) or an uploaded file.

```yaml
kind: Telo.Application
metadata:
  name: ChatWithSources
  version: 1.0.0
  categories: [AI, UI]
  description: |
    Ask a question and get an answer that shows where it came from: numbered
    markers in the reply open the web page, the company handbook or the file you
    uploaded, and a sources list under each reply quotes the passages used.

    Run with the keys in the environment:
        ANTHROPIC_API_KEY=sk-ant-... OPENAI_API_KEY=sk-... BRAVE_API_KEY=...
requires: { telo: ">=0.133.0" }
lang: en
imports:
  Http: ../../modules/http-server
  HttpClient: ../../modules/http-client
  Anthropic: ../../modules/anthropic
  OpenAI: ../../modules/openai
  Brave: ../../modules/brave
  PDF: ../../modules/pdf
  Text: ../../modules/text
  VectorStoreMemory: ../../modules/vector-store-memory
  Retrieval: ../../modules/retrieval
  AiConversationSql: ../../modules/ai-conversation-sql
  Chat: ../../modules/ai-chat
  RecordStreamSql: ../../modules/record-stream-sql
  BlobFs: ../../modules/blob-fs
  MediaType: ../../modules/media-type
  SQLite: ../../modules/sqlite
  Ui: ../../modules/ui
  UiReact: ../../modules/ui-react
targets:
  - name: indexHandbook
    invoke:
      kind: Telo.Sequence
      inputType: { kind: Telo.JsonSchema, schema: { type: object, required: [data], properties: { data: { x-telo-type: Telo.Bytes } } } }
      steps:
        - name: extracted
          invoke: { kind: PDF.Text }
          inputs: { data: !cel "inputs.data" }
        - name: indexed
          invoke: !ref indexDocument
          inputs:
            url: /documents/handbook.pdf
            title: Employee handbook
            mediaType: application/pdf
            text: !cel "steps.extracted.result.text"
    inputs: { data: !include-bytes ./documents/handbook.pdf }
  - name: indexFaq
    invoke: !ref indexDocument
    inputs:
      url: /documents/faq.md
      title: Frequently asked questions
      mediaType: text/markdown
      text: !include-text ./documents/faq.md
  - !ref server
  - name: openChat
    invoke: !ref openChat
    inputs:
      url: !cel "resources.site != null ? resources.site.url : resources.server.status.localUrl"
ports: { http: { env: PORT, protocol: http, default: 8080 } }
needs: { site: { kind: Telo.PublicUrl, optional: true, parameters: { port: http } } }
variables:
  stateDir:
    env: STATE_DIR
    type: string
    x-telo-type: { name: Telo.HostPath, entry: directory }
    default: .data/chat-with-sources
  # Each API, or a gateway or test stand-in in front of it.
  anthropicUrl: { env: ANTHROPIC_BASE_URL, type: string, default: "https://api.anthropic.com/v1" }
  openaiUrl: { env: OPENAI_BASE_URL, type: string, default: "https://api.openai.com/v1" }
  braveUrl: { env: BRAVE_BASE_URL, type: string, default: "https://api.search.brave.com" }
secrets:
  anthropicApiKey: { env: ANTHROPIC_API_KEY, type: string }
  openaiApiKey: { env: OPENAI_API_KEY, type: string }
  braveApiKey: { env: BRAVE_API_KEY, type: string }
---
# Indexed with the model it is searched with; the memory store replaces a
# document's passages in one step.
kind: Retrieval.Corpus
metadata: { name: corpus }
model:
  kind: OpenAI.EmbeddingModel
  model: text-embedding-3-small
  # Below the default of 256, for a gateway that takes fewer inputs per request.
  batchSize: 128
  request:
    kind: HttpClient.Request
    client:
      kind: OpenAI.Client
      baseUrl: !cel "variables.openaiUrl"
      credential: { kind: HttpClient.BearerToken, token: !cel "secrets.openaiApiKey" }
store: { kind: VectorStoreMemory.Store, metric: cosine, dimensions: 1536 }
---
# Shared by both boot targets: split, then replace the document's passages.
kind: Telo.Sequence
metadata: { name: indexDocument }
inputType:
  kind: Telo.JsonSchema
  schema:
    type: object
    required: [url, title, mediaType, text]
    properties:
      url: { type: string }
      title: { type: string }
      mediaType: { type: string }
      text: { type: string }
steps:
  - name: split
    invoke: { kind: Text.Split, chunkSize: 1200, chunkOverlap: 200 }
    inputs: { text: !cel "inputs.text" }
  - name: index
    invoke: { kind: Retrieval.Index, corpus: !ref corpus }
    inputs:
      url: !cel "inputs.url"
      title: !cel "inputs.title"
      mediaType: !cel "inputs.mediaType"
      passages: !cel "steps.split.result.chunks"
outputs: { outcome: !cel "steps.index.result.outcome" }
---
kind: SQLite.Connection
metadata: { name: db }
file: !cel "variables.stateDir.joinPath('chat.sqlite')"
---
kind: Chat.Conversation
metadata: { name: conversation }
agent:
  kind: Anthropic.AgentStream
  system: |
    Answer from the handbook, the web or the user's files, and cite every claim
    with the sources your tools and the user's files provide.
  maxSteps: 6
  toolProviders:
    - provider:
        kind: Anthropic.Tools
        tools:
          - name: web_search
            description: Search the web; returns ranked pages with a snippet each.
            parameters:
              type: object
              additionalProperties: false
              required: [query]
              properties: { query: { type: string, description: "What to search for." } }
            tool:
              kind: Brave.WebSearchEngine
              request:
                kind: HttpClient.Request
                client:
                  kind: HttpClient.Client
                  baseUrl: !cel "variables.braveUrl"
                  credential: { kind: HttpClient.ApiKeyHeader, header: X-Subscription-Token, key: !cel "secrets.braveApiKey" }
            inputs: { query: !cel "arguments.query", count: 5 }
            result: !cel >-
              result.results.map(r,
                {'type': 'text', 'text': r.snippet, 'source': {'url': r.url, 'title': r.title}})
          - name: search_handbook
            description: Search the company handbook and FAQ; returns the best matching passages.
            parameters:
              type: object
              additionalProperties: false
              required: [question]
              properties: { question: { type: string, description: "The question, in the user's words." } }
            tool: { kind: Retrieval.Search, corpus: !ref corpus, topK: 5 }
            inputs: { query: !cel "arguments.question" }
            result: !cel >-
              result.passages.map(p,
                {'type': 'text', 'text': p.text,
                 'source': {'url': p.url, 'title': p.title, ?'mediaType': p.?mediaType}})
  model:
    kind: Anthropic.MessagesModelStream
    model: claude-sonnet-5-5
    maxTokens: 4096
    request:
      kind: HttpClient.Request
      client:
        kind: Anthropic.Client
        baseUrl: !cel "variables.anthropicUrl"
        credential: { kind: HttpClient.ApiKeyHeader, header: x-api-key, key: !cel "secrets.anthropicApiKey" }
    accepts:
      - { type: file, mediaTypes: [application/pdf], maxBytes: 33554432 }
store: { kind: AiConversationSql.Store, connection: !ref db }
journal:
  kind: RecordStreamSql.Journal
  store: { kind: RecordStreamSql.JournalStore, connection: !ref db, table: chat_journal }
  retention: 168h
  markerRetention: 24h
blobs: { kind: BlobFs.Store, root: !cel "variables.stateDir.joinPath('attachments')" }
detector: { kind: MediaType.Detector }
attachments: { maxBytes: 10485760, maxPerMessage: 4, pendingRetention: 24h }
---
kind: Http.Server
metadata: { name: server }
listen: { port: !cel "ports.http" }
mounts:
  - path: /api/chat
    mount: { kind: Chat.Api, conversation: !ref conversation }
  - path: /documents
    mount: { kind: Http.Static, root: !module-path ./documents }
  - path: /
    mount:
      kind: UiReact.App
      title: Ask the handbook
      theme: !ref UiReact.defaultTheme
      pages:
        - kind: Ui.Page
          path: /
          width: full
          children:
            - kind: Ui.Placement
              fill: true
              element:
                kind: Ui.Chat
                source: { kind: Ui.ConversationSource, conversation: !ref conversation, basePath: /api/chat }
                conversation: { parameter: conversation }
                placeholder: Ask about leave, expenses or anything on the web — or drop a PDF
                starters:
                  - How many days of parental leave do I get?
                  - What changed in the EU AI Act this year?
                  - { prompt: Does the attached contract match the handbook's notice period?, onChoose: fill }
                show: { citations: true, sources: true }
---
kind: Telo.OpenUrl
metadata: { name: openChat }
```

### A reply read back

Reading the conversation after a reply that cited the handbook twice and a web page once (`GET /api/chat/conversations/c1/entries`, the assistant entry's `parts`):

```json
[
  { "type": "text", "text": "Parental leave is 20 weeks" },
  { "type": "citation", "source": { "url": "/documents/handbook.pdf", "title": "Employee handbook", "mediaType": "application/pdf" }, "quote": "Employees receive 20 weeks of paid parental leave." },
  { "type": "text", "text": ", above the EU minimum of four months" },
  { "type": "citation", "source": { "url": "https://eur-lex.europa.eu/eli/dir/2019/1158/oj", "title": "Directive (EU) 2019/1158" } },
  { "type": "text", "text": ", and can be split into two blocks" },
  { "type": "citation", "source": { "url": "/documents/handbook.pdf", "title": "Employee handbook", "mediaType": "application/pdf" }, "quote": "Leave may be taken in up to two blocks." },
  { "type": "text", "text": "." }
]
```

The chat draws markers 1, 2, 1 and a two-entry list; entry 1 downloads the PDF and holds both quotes. Before, the same part was `{ "type": "citation", "url": "/documents/handbook.pdf", "title": "Employee handbook", "quote": "…" }`, and nothing produced it.

### A tool `result:` that returns JSON

Before — any object was accepted and written as JSON:

```yaml
kind: Telo.Application
metadata: { name: RatesAgent }
imports:
  HttpClient: ../../modules/http-client
  Anthropic: ../../modules/anthropic
targets:
  - name: ask
    invoke: !ref agent
    inputs: { prompt: Convert 250 EUR to PLN. }
secrets: { anthropicApiKey: { env: ANTHROPIC_API_KEY, type: string } }
---
kind: Anthropic.Agent
metadata: { name: agent }
toolProviders:
  - provider:
      kind: Anthropic.Tools
      tools:
        - name: convert_currency
          description: Convert an amount at the latest ECB reference rate.
          parameters:
            type: object
            additionalProperties: false
            required: [amount, from, to]
            properties: { amount: { type: number }, from: { type: string }, to: { type: string } }
          tool: { kind: HttpClient.Request, throwOnHttpError: true, inputs: { url: https://api.frankfurter.dev/v1/latest } }
          inputs:
            query: { amount: !cel "string(arguments.amount)", base: !cel "arguments.from", symbols: !cel "arguments.to" }
          result: !cel "{'rates': result.body.rates, 'date': result.body.date}"
model:
  kind: Anthropic.MessagesModel
  model: claude-haiku-5-5
  maxTokens: 1024
  request:
    kind: HttpClient.Request
    client:
      kind: Anthropic.Client
      baseUrl: https://api.anthropic.com/v1
      credential: { kind: HttpClient.ApiKeyHeader, header: x-api-key, key: !cel "secrets.anthropicApiKey" }
```

After — the same manifest with the one line changed, since `result:` is now a string, a part or a list of parts:

```yaml
kind: Telo.Application
metadata: { name: RatesAgent }
imports:
  HttpClient: ../../modules/http-client
  Anthropic: ../../modules/anthropic
targets:
  - name: ask
    invoke: !ref agent
    inputs: { prompt: Convert 250 EUR to PLN. }
secrets: { anthropicApiKey: { env: ANTHROPIC_API_KEY, type: string } }
---
kind: Anthropic.Agent
metadata: { name: agent }
toolProviders:
  - provider:
      kind: Anthropic.Tools
      tools:
        - name: convert_currency
          description: Convert an amount at the latest ECB reference rate.
          parameters:
            type: object
            additionalProperties: false
            required: [amount, from, to]
            properties: { amount: { type: number }, from: { type: string }, to: { type: string } }
          tool: { kind: HttpClient.Request, throwOnHttpError: true, inputs: { url: https://api.frankfurter.dev/v1/latest } }
          inputs:
            query: { amount: !cel "string(arguments.amount)", base: !cel "arguments.from", symbols: !cel "arguments.to" }
          result: !cel "json({'rates': result.body.rates, 'date': result.body.date})"
model:
  kind: Anthropic.MessagesModel
  model: claude-haiku-5-5
  maxTokens: 1024
  request:
    kind: HttpClient.Request
    client:
      kind: Anthropic.Client
      baseUrl: https://api.anthropic.com/v1
      credential: { kind: HttpClient.ApiKeyHeader, header: x-api-key, key: !cel "secrets.anthropicApiKey" }
```

### Refusals at check

With `search_handbook`'s `result:` reading `p.sorce`, `Text.Split`'s `chunkOverlap: 1200` and the Before mapping left unchanged:

```
$ telo check ./examples/chat-with-sources/telo.yaml

telo.yaml:168:37  error  Chat.Conversation/conversation:
  CEL at 'agent.toolProviders[0].provider.tools[1].result':
  'p.sorce' is not defined
  (available: text, url, title, mediaType, score)
  CEL_UNKNOWN_FIELD
telo.yaml:110:50  error  Text.Split: chunkOverlap (1200) must be below chunkSize (1200).
  TEXT_SPLIT_OVERLAP_TOO_LARGE

$ telo check ./rates-agent.yaml

rates-agent.yaml:28:19  error  Anthropic.Agent/agent:
  CEL at 'toolProviders[0].provider.tools[0].result':
  map(string, dyn) is not assignable to string | Ai.ContentPart | list(Ai.ContentPart)
  CEL_TYPE_ERROR
```

A `dyn` value — `result.body` of an HTTP call, whose body may be any JSON — passes the check and is judged at run. With the Before mapping written `result: !cel "result.body"`, the first call fails the run, though `onToolError` is `feedback`:

```
$ telo run ./rates-agent.yaml

error  ERR_AGENT_TOOL_RESULT_INVALID  Anthropic.Agent/agent: tool 'convert_currency'
  result at '/' is an object, not a string, a content part or a list of them;
  write a value meant as JSON as json(...)
```

That is why the in-repo `result.body` mappings migrate to `json(result.body)` with the map literals.

### Re-indexing pages a docs system pushes

A docs system calls this API on every save and delete, at least once and not always in order; `revision` is the page's version counter.

```yaml
kind: Telo.Application
metadata: { name: HandbookIndex }
imports:
  Http: ../../modules/http-server
  HttpClient: ../../modules/http-client
  OpenAI: ../../modules/openai
  Text: ../../modules/text
  VectorStoreMemory: ../../modules/vector-store-memory
  Retrieval: ../../modules/retrieval
targets: [!ref server]
ports: { http: { env: PORT, protocol: http, default: 8080 } }
variables:
  openaiUrl: { env: OPENAI_BASE_URL, type: string, default: "https://api.openai.com/v1" }
secrets: { openaiApiKey: { env: OPENAI_API_KEY, type: string } }
---
kind: Retrieval.Corpus
metadata: { name: corpus }
model:
  kind: OpenAI.EmbeddingModel
  model: text-embedding-3-small
  request:
    kind: HttpClient.Request
    client:
      kind: OpenAI.Client
      baseUrl: !cel "variables.openaiUrl"
      credential: { kind: HttpClient.BearerToken, token: !cel "secrets.openaiApiKey" }
store: { kind: VectorStoreMemory.Store, metric: cosine, dimensions: 1536 }
---
kind: Http.Api
metadata: { name: pagesApi }
routes:
  - request:
      method: PUT
      path: /pages/{slug}
      schema:
        params: { type: object, required: [slug], properties: { slug: { type: string } } }
        body:
          type: object
          required: [title, text, revision]
          properties: { title: { type: string }, text: { type: string }, revision: { type: integer } }
    inputs:
      slug: !cel "request.params.slug"
      title: !cel "request.body.title"
      text: !cel "request.body.text"
      revision: !cel "request.body.revision"
    handler:
      kind: Telo.Sequence
      inputType:
        kind: Telo.JsonSchema
        schema:
          type: object
          required: [slug, title, text, revision]
          properties: { slug: { type: string }, title: { type: string }, text: { type: string }, revision: { type: integer } }
      steps:
        - name: split
          invoke: { kind: Text.Split, chunkSize: 1200, chunkOverlap: 200 }
          inputs: { text: !cel "inputs.text" }
        - name: index
          invoke: { kind: Retrieval.Index, corpus: !ref corpus }
          inputs:
            url: !interpolate "/pages/${{ inputs.slug }}"
            title: !cel "inputs.title"
            passages: !cel "steps.split.result.chunks"
            revision: !cel "inputs.revision"
      outputs: { outcome: !cel "steps.index.result.outcome" }
    returns:
      - status: 200
        content: { application/json: { body: { outcome: !cel "result.outcome" } } }
  - request:
      method: DELETE
      path: /pages/{slug}
      schema:
        params: { type: object, required: [slug], properties: { slug: { type: string } } }
        query: { type: object, required: [revision], properties: { revision: { type: string, pattern: "^[0-9]+$" } } }
    handler: { kind: Retrieval.Delete, corpus: !ref corpus }
    inputs:
      url: !interpolate "/pages/${{ request.params.slug }}"
      revision: !cel "int(request.query.revision)"
    returns:
      - status: 200
        content: { application/json: { body: { outcome: !cel "result.outcome" } } }
---
kind: Http.Server
metadata: { name: server }
listen: { port: !cel "ports.http" }
mounts: [{ path: /api, mount: !ref pagesApi }]
```

A page saved at revision 12, emptied at 13, deleted at 14, then a redelivered save of revision 12:

```
PUT /api/pages/parental-leave   {"title":"Parental leave","text":"Employees receive 20 weeks of paid parental leave.","revision":12}
200 {"outcome":"replaced"}

PUT /api/pages/parental-leave   {"title":"Parental leave","text":"","revision":13}
200 {"outcome":"replaced"}          # no chunks: the page's passages are removed, nothing is embedded

DELETE /api/pages/parental-leave?revision=14
200 {"outcome":"replaced"}

PUT /api/pages/parental-leave   {"title":"Parental leave","text":"Employees receive 20 weeks of paid parental leave.","revision":12}
200 {"outcome":"superseded"}        # revision 14's tombstone keeps the page deleted
```

### Replacing a group directly

`VectorStore.Replace` on its own — a product's image vectors, re-embedded when the catalogue changes and removed when the product is withdrawn. Calls arrive out of order from a queue; the late ones carry older revisions and change nothing:

```yaml
kind: Telo.Application
metadata: { name: ProductImages }
imports:
  VectorStore: ../../modules/vector-store
  VectorStoreMemory: ../../modules/vector-store-memory
  Assert: ../../modules/assert
targets:
  - name: reindex
    invoke:
      kind: Telo.Sequence
      steps:
        - name: current
          invoke: { kind: VectorStore.Replace, store: !ref images }
          inputs:
            group: sku-1042
            revision: 7
            items:
              - { vector: [0.12, 0.80, 0.31], metadata: { view: front } }
              - { vector: [0.10, 0.77, 0.35], metadata: { view: side } }
        - name: late
          invoke: { kind: VectorStore.Replace, store: !ref images }
          inputs:
            group: sku-1042
            revision: 6
            items: [{ vector: [0.50, 0.50, 0.50], metadata: { view: front } }]
        - name: withdrawn
          invoke: { kind: VectorStore.Replace, store: !ref images }
          inputs: { group: sku-1042, revision: 9, items: [] }
        - name: redelivered
          invoke: { kind: VectorStore.Replace, store: !ref images }
          inputs:
            group: sku-1042
            revision: 8
            items: [{ vector: [0.11, 0.79, 0.30], metadata: { view: front } }]
        - name: verify
          invoke: { kind: Assert.Equals }
          inputs:
            actual:
              current: !cel "steps.current.result.outcome"
              late: !cel "steps.late.result.outcome"
              withdrawn: !cel "steps.withdrawn.result.outcome"
              redelivered: !cel "steps.redelivered.result.outcome"
            expected: { current: replaced, late: superseded, withdrawn: replaced, redelivered: superseded }
---
kind: VectorStoreMemory.Store
metadata: { name: images }
metric: cosine
dimensions: 3
```

After `late` the group holds the two revision-7 records, and at the end it holds none — revision 9's tombstone keeps the redelivered revision 8 from bringing the product back.

## Decisions

- **Source separate from citation, anchored by position.** Offsets differ per kernel language and break while text streams. A per-message source list with citations by id stores numbering, which is presentation.
- **One citation shape on both sides of `ai-chat`.** A flat `conversation` part would be a second spelling that every client regroups by URL and `ai-chat` re-flattens whenever `Source` grows.
- **Native citations stay inside the provider.** Only the provider built the request, so only it can resolve its own locations. The agent owns no ids or numbering.
- **One codec for providers without native citations.** A copy per provider would drift; markers are `[src<n>]`, since `[n]` and `[^n]` are text and Markdown a model also writes legitimately.
- **An unresolvable marker stays as text.** The codec never loses or invents text; failing the reply would turn a weak model's common slip into a failed turn.
- **No guard on unoffered sources.** The shipped providers resolve only the request's own sources, so a check would guard only a faulty provider.
- **`source` on existing parts, not a new citable part type.** A new type would leave attachments uncitable or need a third spelling.
- **Composition over agent slots.** `webSearch:` or `retrieval:` on the agent would make every new source of passages an agent change. A bridging tool kind per engine and store multiplies.
- **Web search uses Telo's own engines**, never a provider's built-in search tool. That is the user's decision. OpenAI's and Gemini's native annotations exist only for their built-in tools, so they do not apply.
- **A response format turns citations off rather than refusing.** A schema-bound answer has nowhere to put a citation, and refusing would force authors to strip `source` from tools shared between a chat and an extractor.
- **Passage text lives in the vector record**, as in Chroma and Qdrant payloads. A separate store would add a join per search.
- **Replacement is the store's atomic operation, at its own level.** Only the store can keep a replacement invisible until complete, and a level lets a backend that cannot do it be refused at check. Rejected:
  - a lock-free write-then-reconcile protocol over store primitives: readers see both versions for the whole write, and a crash leaves a partial version visible;
  - deterministic ids upserted and the tail pruned, serialised by a lease: in-place overwrites still show mixed passages, and a lease's loser drops a newer version;
  - delete-then-insert: the document is missing for the whole write;
  - a separate record manager: a second database to run.
- **`retrieval` has no controller.** Each kind composes existing kinds and opens as steps in the editor; it runs on any kernel that has controllers for `embedding`, `vector-store` and `text`. Text and sources stay out of `vector-store`, which holds any vectors.
- **`retrieval` does not import `ai`.** Plain semantic search needs no model, so its results carry the source fields flat and the author's `result:` builds `source`.
- **`result:` is typed, and JSON is explicit.** Implicit JSON cannot coexist with catching a misspelt part key: a part's `sorce` and a data object's extra keys look alike. Telling them apart by `type` misreads real data — GitHub's contents API returns `[{type: file, …}]` records — and two exclusive keys (`result:` / `parts:`) for the one value fed to the model is the sibling pair kind design refuses.
- **A split is fully specified, not locale-aware.** Unicode segmentation differs between Node's ICU and a Rust crate, so kernels would cut differently; the module's own `Assert.Equals` tests then judge every kernel, with no separate vector file.
- **Splitting is a `text` operation**, not part of `embedding` or `retrieval`, so a summariser splits text without importing embedding machinery. It answers `chunks`, the word splitters converge on and `Collection.Chunk` uses; an indexed chunk is a passage, as in `Embedding.Passage`.
- **A revisioned removal leaves a tombstone.** Under at-least-once delivery a removal is one more event in a document's stream; with no version left behind, a redelivered older index call would bring a deleted document back to be cited. Without `revision`, the last call to commit wins, so a slow, older re-index could replace a newer one. The tombstone is the group's revision row, kept until a call without `revision` clears it.
- **An empty document is removed, not refused.** `Retrieval.Index` cannot tell an emptied document from an extraction that found no text; refusing would keep the old passages cited and make every pipeline branch around the error.
- **An empty text part is dropped, not refused.** A search engine's empty snippet is routine output `telo check` cannot see; refusing would turn it into a run-time failure every author codes around.
- **Batching belongs to the embedding model.** The request limit is the provider's, declared once on the model, instead of restated in every manifest that embeds.
- **No URL is minted.** An attachment's URL is the conversation's existing attachment route and its guard; a corpus document's URL is the application's own route. There are no signed links.
- **Markers open the source, not the list entry.** In a chat the reader wants the source, and a list jump breaks when the list is hidden.
- **Left out:**
  - page-level citations, hover previews;
  - reranking, hybrid or keyword search, filters on search;
  - indexing chat attachments, crawling the web;
  - an embedding backend beyond OpenAI.
- **Refusals and floors:**
  - **The new shapes are refused in both halves** by their schemas and the modules' own rules: `SCHEMA_VIOLATION` / `ERR_INPUT_INVALID` / `ERR_OUTPUT_INVALID`, `CEL_TYPE_ERROR` / `ERR_AGENT_TOOL_RESULT_INVALID`, `TEXT_SPLIT_OVERLAP_TOO_LARGE` / `ERR_TEXT_SPLIT_OVERLAP_TOO_LARGE`, `REFERENCE_KIND_MISMATCH`.
  - **No kernel or analyzer surface changes**, so no `requires:` floor, which is verified by execution.
- **Bookkeeping:**
  - **Docs:** `ai` (citation and empty text parts in input are not sent; a response format means no citations; `result:` takes `json(...)`; `onToolError` never covers an invalid mapping), `anthropic`, `openai`, `conversation`, `ai-chat`, `ui-react` chat and styling, `embedding`, `vector-store` (the `GroupedStore` contract) and its two backends, the two new modules.
  - **Primer and hub guides:** the authoring-agent primer, and the `build-ui` and `design-library` hub guides.
  - **Translations:** `chatCitation` in the fourteen `Ui.<language>Translations`.
  - **Benefits ledger:** "Cited answers" and "Search over your own documents".
  - **Release fragments:** one `Added` per module.
  - **In-repo mappings:** every `result:` that yields a map — `result.body` of an HTTP call, or a map literal such as `examples/chat`'s `wikipedia_lookup` — is wrapped in `json(...)`.
  - **Example catalogue:** `examples/chat-with-sources` is listed once in `examples/examples.json`, has the five-section README whose "Try this" steps each link a test, and keeps its live test in `tests/live/`; its other tests point `ANTHROPIC_BASE_URL`, `OPENAI_BASE_URL` and `BRAVE_BASE_URL` at stand-ins.

**Verify**
- **Reload:** a reply citing two sources reloads with text, citation, text, citation in streaming order, and a reasoning part survives too.
- **Providers agree:** the same agent against Anthropic and against OpenAI yields citations with equal sources.
- **Replay:** a second turn replaying a cited reply reaches the Anthropic and OpenAI stand-ins with no citation content; in one agent run, a source first offered in round 1 has the same `[src<n>]` in round 3's request.
- **Markers:** `[src9]` with three sources offered stays in the text and yields no citation part; an empty sourced part takes no number.
- **Empty text:** the example, with a fixture engine returning one empty snippet, completes the round; the Anthropic stand-in receives no empty block.
- **Anthropic mapping** (over HTTP against a stand-in): a sourced and an unsourced PDF are both sent with citations enabled; a tool result with a sourced and an unsourced text holds only `search_result` blocks; a location naming block 7 of 2 fails with `ERR_MODEL_RESPONSE_INVALID`.
- **Response format:** `Ai.StructuredOutput` over a sourced part sends no `citations` and no `[src` instruction, and returns its value.
- **Typed `result:`:** the check refusals above, and a `citation` part in `result:` is `CEL_TYPE_ERROR`; `result: !cel "result.body"` over an untyped body passes check, then fails the invocation with `ERR_AGENT_TOOL_RESULT_INVALID` under `onToolError: feedback`, the model stand-in receiving no tool result; `json(result.body)` over a GitHub-contents-shaped body reaches the model as JSON text.
- **Attachments:** `examples/chat`, with only its `result:` mappings migrated, cites its PDF attachments, and the citation on the wire reads `conversations/<id>/attachments/<id>`.
- **Batching:** a 3,000-passage `Embedding.Passage` call against a stand-in refusing more than 256 inputs succeeds in 12 requests, with vectors in input order.
- **Replace** (one shared contract fixture in `modules/vector-store/tests/__fixtures__/`, run by both backends):
  - a replace with fewer items leaves exactly its own records;
  - two concurrent replaces leave exactly one complete set;
  - a reader polling during a replace never sees a mix or an empty group;
  - a lower `revision` answers `superseded` and changes nothing;
  - a replace failing mid-write leaves the previous set;
  - empty `items` removes the group;
  - a removal at revision 9 followed by revision 8 answers `superseded` and leaves the group empty;
  - a removal without revision followed by revision 8 answers `replaced`;
  - on pgvector, the groups table holds no row for a group last replaced without a revision.
- **Retrieval:**
  - re-indexing with fewer passages leaves exactly the new ones;
  - re-indexing with `passages: []` makes the URL unsearchable, answers `replaced`, and sends no embedding request;
  - `Retrieval.Delete` at revision 9 followed by `Retrieval.Index` at revision 8 answers `superseded`, and the URL stays unsearchable;
  - a search returns each passage's `url` as indexed;
  - a `result:` reading `p.sorce` off `Retrieval.Search` is refused at `telo check`;
  - a `Retrieval.Corpus` whose `store` only extends `VectorStore.Store` is `REFERENCE_KIND_MISMATCH`;
  - `modules/retrieval` declares no `controllers:`, has no `nodejs/` directory, and imports neither `ai` nor `conversation`.
- **Text:** one `Assert.Equals` test per splitting rule in `modules/text/tests/` — each separator level, a separator kept with the piece before it, CRLF, fullwidth stops, a word longer than `chunkSize`, overlap at a piece level and at code points, a 10-emoji word with `chunkSize: 4` giving 4, 4 and 2 code points, `"a.b. c"` keeping `a.b.` together, whitespace-only input giving no chunks; `Text.Split` with `chunkOverlap` equal to `chunkSize` is refused at `telo check` and at creation; a summarising test splits text with `Text.Split` and no `embedding` import.
- **Chat UI:**
  - a reply citing A, B, A shows markers 1, 2, 1 and two `chat-source` entries, the first holding two quotes;
  - with `show.sources: false` the markers still open their sources;
  - a document marker downloads.
- **Themes:** the default and Radix themes pass conformance with the new parts.
- **Example:** `examples/chat-with-sources` passes `telo check` and `pnpm run check:examples`; its tests run against stand-in Anthropic, OpenAI and Brave endpoints.

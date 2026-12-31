---
status: draft
priority: medium
depends-on: []
packages: [modules/ai, modules/anthropic, modules/openai, modules/conversation, modules/ai-chat, modules/ui, modules/ui-react, modules/ui-react-radix, modules/text, modules/embedding, modules/vector-store, modules/vector-store-memory, modules/vector-store-pgvector, modules/retrieval, examples/chat-with-sources, docs]
refinement: not-ready
---

# Cited answers in the AI chat

## Problem

A chat reply cannot say where its answer came from. The chat can draw a "Sources" list, and the contract has a `citation` part, but nothing produces one:
- **Providers drop citations.** Anthropic's citations are kept only for replay and never yielded. No document is sent with citations enabled, and no search result block exists. OpenAI maps none.
- **Tool results cannot be cited.** A search or retrieval tool returns plain text to the model, with no way to mark a passage as citable.
- **Citations would vanish on reload.** The agent records a reply as plain text, so any part shown live is lost when the conversation is read back.
- **A citation needs a URL.** A document has no valid shape, and citations without one are dropped silently.
- **A citation breaks the text.** The chat ends a text block at every citation part, so a sentence cited in the middle would be drawn as two paragraphs.
- **No retrieval.** Nothing splits a document into passages, indexes it, or turns a question into matching passages.
- **Re-indexing is unsafe.** A vector store can only upsert by id and delete by filter, so replacing a document's passages either leaves stale ones that get cited or a moment where the document is missing, and two racing re-indexes can leave both.

## Constraints

None.

## Surface

**Added**
- `Ai.Source` / `Conversation.Source` — `{ url, title, mediaType? }`, what a citation points at.
- `source` on `ai` `text` and `file` parts — marks the part citable; on a part a resolver replaces, it carries over to the `text` or `file` part it answers with.
- `modules/ai/conformance/source-markers.json` — vectors for the `[src<n>]` source-marker codec.
- `[src<n>]` — the marker a model without native citations is asked to write.
- module `text`, kind `Text.Split` (`chunkSize`, `chunkOverlap`; `{ text }` → `{ chunks }`) — cuts text into chunks.
- `TEXT_SPLIT_OVERLAP_TOO_LARGE` / `ERR_TEXT_SPLIT_OVERLAP_TOO_LARGE` — `chunkOverlap` not below `chunkSize`.
- `batchSize` on `Embedding.Model` — the most texts one embedding request carries; each backend's schema sets its own default (`OpenAI.EmbeddingModel`: 256).
- `VectorStore.GroupedStore` — a store that replaces a group of records atomically.
- `VectorStore.Replace` — `{ group, version?, items: [{ vector, metadata? }] }` → `{ ids, outcome: applied | superseded }`.
- `replace` — a member of the `@telorun/vector-store` store interface.
- a `group_key` column and its index in the `vector-store-pgvector` table, and a `<table>_groups` table (`group_key`, `version`) holding each group's version and tombstone.
- module `retrieval` — `Retrieval.Corpus` (`model`, `store`).
- `Retrieval.Index` (`corpus`) — `{ url, title, mediaType?, passages, version? }` → `{ outcome }`.
- `Retrieval.Search` (`corpus`, `topK`) — `{ query }` → `{ passages: [{ text, url, title, mediaType?, score }] }`.
- `Retrieval.Delete` (`corpus`) — `{ url, version? }` → `{ outcome }`.
- `Ui.Chat` `show.citations` / `show.sources` — draw the markers / the sources list.
- `chatCitation` — keyed text with the value `title`, a marker's accessible name.
- `chat-citation`, `chat-source-number` — renderer parts.
- `examples/chat-with-sources`.

**Changed**
- A `citation` part, in `ai` and in `conversation` and on the `ai-chat` wire, is `{ type: citation, source, quote? }`.
- `Ai.Tools.result` — a `text` or `file` part whose `source` makes it invalid fails the call as a tool error, instead of the whole answer being written as JSON.
- `Ai.Agent` / `Ai.AgentStream` — the recorded assistant message keeps every part in order; a reply that is only text stays a string.
- `Ai.Message` / `Ai.SystemPrompt` — a part of a system message takes no `source`.
- `maxToolResultBytes` — a text part cut at the limit keeps its other keys, `source` and `cacheBreakpoint` included.
- An assistant turn sent to a model — reasoning is left out, a refusal is sent as text, a citation only as a source marker; no model kind refuses a turn because of a part a model produced.
- A blank `text` part, or a blank string content, is never sent to a model; the text parts of an assistant turn are sent joined; Anthropic's exception for tool results goes.
- `VectorStoreMemory.Store`, `VectorStorePgvector.Store` — extend `VectorStore.GroupedStore`, so a slot asking for one accepts them.
- Anthropic requests — a sourced text part is a `search_result` block, a sourced file a document block, with citations enabled; returned citations are yielded.
- OpenAI chat and responses — citations are yielded from source markers.
- `ai-chat` — each `file` upload sent to the model carries its filename and `attachment:<id>` as its source, `conversations/<conversation>/attachments/<id>` on the wire.
- `chat-source` — one entry per source, holding that source's `chat-source-quote`s.
- `Ui.Chat` — text on both sides of a citation is one Markdown text, on the page, in the copy button and in the transcript export.
- The chat transcript export and `chat.copyTranscript` — write `[n]` markers and each reply's numbered sources list, and every address absolute, media included.

**Removed**
- `citation` — the untyped object on an `ai` `citation` part, replaced by `source` and `quote`.
- `url`, `title` — the flat keys of a `conversation` `citation` part, replaced by `source`.
- `maxEntries` on `VectorStoreMemory.Store` — the store no longer evicts; delete old records with `VectorStore.Removal`.

## Vocabulary

`+0 −0`. None. Every new term is a module kind, key or shape, looked up on the hub; no built-in kind, key, annotation, tag, fragment, CEL root or catalog function changes. The examples' optional map entry (`{?'mediaType': p.?mediaType}`) already exists.

## Impact

**Performance:** A re-index is one locked transaction on pgvector, proportional to the document's passages; embedding requests are split by `batchSize`; providers without native citations scan streamed text once for markers; search is unchanged.
**Complexity:** One citation shape on each side of `ai-chat` and two new renderer parts; a marker codec pinned by vectors; Anthropic block-mapping rules; the agent recording every part and one shared rule reducing an assistant turn for a model; one check on sourced tool results; joining and placing markers on the parsed Markdown, for the page and the export; one address writer in the export; an atomic, version-ordered `replace` with tombstones in each vector backend (pgvector: one groups table) and one shared contract fixture; a batching loop in `embedding`; a small `text` controller; a `retrieval` module with no controller; `chatCitation` in fourteen languages.

## Solution

**A source is something a reader can follow**: `{ url, title, mediaType? }`.
- `url` is a non-empty string, kept and compared exactly as given: an absolute address, which may be an IRI and need not be percent-encoded, or a root-relative path. No format is checked; the renderer's link-address rule decides what is linked.
- `title` is required and may be blank, as when a search engine reports none. A source's **label** is its title, or its `url` when the title is blank; the marker's accessible name, the sources list, the export and the `title` of an Anthropic `search_result` all use the label.
- For a web page, `url` and `title` are the page's.
- For a document, `title` is its filename and `url` downloads it; `mediaType` marks the link as a download.
- A client resolves a relative `url` as it resolves a media part's — against the conversation endpoint's base — so an author writes a root-relative (`/documents/handbook.pdf`) or absolute URL. The renderer's link-address rule draws an unsafe scheme as plain text.
- It is `Ai.Source` in `ai` and `Conversation.Source` in `conversation`, the same fields. `ai-chat` translates an attachment's url (`attachment:<id>` ↔ `conversations/<conversation>/attachments/<id>`) with the mapping it already applies to media urls, including sourced parts inside forwarded tool results.

**A citation is a part** `{ type: citation, source, quote? }`, in `ai`, in `conversation` and on the wire, placed in the reply's ordered parts right after the text it supports, with no character offsets.

**The recorded assistant message keeps every part in order.** `Ai.Agent` and `Ai.AgentStream` fold the text and reasoning deltas and each content part into the message they record. Citations, reasoning and refusals then survive a reload.

**One shared rule in `@telorun/ai` prepares a request for any model**, so a stored conversation continues on any model. A text is *blank* when it holds nothing but Unicode `White_Space`; a message whose content is a string is judged as one text part. In order:
1. in a system, user or tool message, a blank text part, sourced or not, is left out, before sources are numbered: a provider such as Anthropic refuses one, so a search hit without a snippet would fail the round and every later turn;
2. in an assistant turn, reasoning is left out (a provider that needs it back keeps it in `providerState`), a refusal becomes text, and a recorded citation is left out for a provider with native citations, since Anthropic needs locations Telo does not keep. The source-marker codec writes it back as its marker while the request still offers its source, and leaves it out otherwise, so the model reads its earlier answers cited as it wrote them;
3. the adjacent text parts of that turn are joined exactly as written, with nothing put between them, keeping a `cacheBreakpoint` any of them carried; a blank result is left out.

A tool message left with nothing still answers its call; any other message left with neither content nor calls is not sent. This replaces the `anthropic` module's own rule and ends its exception for tool results.

Media in an assistant turn is not in the shared rule, since an image-editing model needs its own picture back: a model kind that cannot take it back leaves it out, and the model contract page says so.

**Citable content is any `text` or `file` part of a `user` or `tool` message carrying `source`**: a tool result, a user's attachment, resolved content. The shapes refuse `source` on a part of a system message, since no provider gives one an identity a citation could name; retrieved context to be cited goes in a `user` message. A part cut by `maxToolResultBytes` keeps its `source`. A `source` on a part the resolver replaces carries over to the part it answers with, as `cacheBreakpoint` does, because the caller knows what a reader can open; one answered as an image drops it. The request's sources are its sourced parts, replayed history included. The rest is per provider:
- **Anthropic:** maps a sourced text part to a `search_result` block and a sourced file to a document block, with citations enabled. It yields each returned citation, resolved to the request's own source, after its text, with `cited_text` as `quote`. Its documented all-or-none rules are met:
  - in a request carrying any sourced part, every document block has citations enabled, sourced or not; its `title` is the part's `name`, left out when blank;
  - in a tool result holding any sourced text part, every text part is a `search_result`; an unsourced one takes the tool call's id as its source and the tool's name as its title;
  - a citation located in a block with no Telo source yields no part; a location naming no block of the request is `ERR_MODEL_RESPONSE_INVALID`.
- **Providers without native citations** (OpenAI chat and responses, any later one): use one shared source-marker codec from `@telorun/ai`.
  - It labels each sourced part `[src<n>]` where it stands, numbered by first appearance in the request, and adds a fixed instruction to cite with them. While history replays unchanged, a source keeps its number across tool rounds and turns, and the prompt-cache prefix stays stable.
  - It turns each marker naming an offered source into a citation part as the text streams, and a recorded citation back into its marker, neither trimming nor adding whitespace, so a reply round-trips exactly. A marker naming no offered source stays in the text as written.
  - Its behaviour is pinned by vectors in `modules/ai/conformance/source-markers.json`.
- **A request with a response format** (`Ai.StructuredOutput`, or an agent round sent with an output schema) enables no citations and applies no codec, for every provider: sourced parts go as their plain content and no citation part is yielded. The call is never refused.

**Authors compose; the agent names no domain.**
- **Web search** is a `WebSearch.Engine` (e.g. `Brave.WebSearchEngine`) mounted through `Ai.Tools`, and **retrieval** is a `Retrieval.Search`, likewise.
- **Each tool's `result:` maps the answer to sourced parts.** `result:` keeps its meaning: a string, a part or a list of parts, and anything else is written as JSON.
- **A malformed `source` fails the call.** A value, or an item of a list, whose `type` is `text` or `file` and which has a `source` but is not a valid part is an ordinary tool error under `onToolError`, naming the tool and the invalid path. Otherwise one hit with a null title would silently turn the whole answer into JSON and its citations would vanish.
  - Data that merely has a `source` key, such as a news API's articles, is still written as JSON.
  - `telo check` catches a misspelt field read (`p.sorce`), not a misspelt part key: a part written with `sorce` is sent as JSON, which shows in the tool's card. The `result:` description and the `ai` docs say so.
- **Attachments are citable automatically:** `ai-chat` marks each `file` upload it sends the model — an image is not citable — with its filename (its media type when it was stored without one) as title and `attachment:<id>` as url, which reaches the client as `conversations/<conversation>/attachments/<id>`, a route that refuses a file of another conversation.

**Retrieval** comes as two new modules, both MIT, each with docs and a README, over one new `vector-store` level.
- **`text`** — operations on text values, beside `collection` and `stream`:
  - `Text.Split` cuts `{ text }` into `{ chunks: [string] }` of at most `chunkSize` code points, by a closed algorithm the `text` docs state in full so every kernel cuts alike — the recursive character splitter, with no locale-dependent segmentation:
    - pieces, coarsest first: a blank line; a line break (`\r\n`, `\n`, `\r`); a sentence end (`.`, `!`, `?` followed by whitespace, or `。`, `！`, `？`); Unicode `White_Space`; finally a hard cut at code points. A separator stays with the piece before it;
    - a piece longer than `chunkSize` is replaced by its pieces at the next level, down to single code points, so cutting works over one list of pieces, none longer than `chunkSize`;
    - a chunk takes pieces in order while the text it spans, measured before trimming, fits `chunkSize`; cutting ends with the chunk that takes in the last piece;
    - each chunk is the input substring it spans, trimmed, so a quote matches the source verbatim; an empty chunk is dropped, so empty text yields no chunks;
    - the next chunk starts at the earliest piece boundary from which the text repeated from the previous chunk is at most `chunkOverlap` code points and, together with the next piece, fits `chunkSize`. When no whole piece can be repeated, it starts where the previous chunk ended: `chunkOverlap` is an upper bound, and a piece is never cut to reach it.
  - A `chunkOverlap` not below `chunkSize` is refused at check and at creation.
  - Its consumers include retrieval, where chunks become passages, and map-reduce summarising of a long document with `Ai.Text` (one call per chunk, then one over the summaries), which imports neither `embedding` nor `retrieval`.
- **`embedding`** — `Embedding.Query` and `Embedding.Passage` send at most the model's `batchSize` texts per request, in order, summing the usage. `batchSize` is declared on `Embedding.Model`; each backend's schema sets its default — `OpenAI.EmbeddingModel`'s is 256, under both of the API's per-request limits for passages up to about 4,000 characters.
- **`VectorStore.GroupedStore`** extends `VectorStore.Store` with an atomic `replace`. `VectorStore.Replace` names it in its `store` slot and replaces every record of a `group`:
  - A reader sees the group's previous records or its new ones, never both and never neither.
  - Calls on one group take effect one at a time. A failed or crashed call leaves the previous records untouched.
  - A call whose `version` is lower than the group's stored version answers `superseded` and changes nothing; a call without `version` always replaces and clears the stored version. Any other call answers `applied`.
  - Empty `items` removes the group's records. With a `version`, the group's version stays behind as a tombstone, so a late, older call cannot bring a removed document back; without one, nothing stays. The store mints the ids.
  - A grouped store never drops a record on its own: a record leaves only through `Replace`, `Removal` or a write to its id. So `vector-store-memory` loses its `maxEntries` eviction.
  - `vector-store-memory` swaps the group in one step and keeps the version in a per-group entry. `vector-store-pgvector` runs one transaction under a per-group advisory lock — read the version from `<table>_groups`, delete the group's records, insert in batches, write the version, commit — and creates the `group_key` column, its index and the groups table at start-up when absent, under one advisory lock so replicas booting together do not race. A record written before the column existed has no group and is never touched by `replace`.
  - A backend without multi-record atomicity implements only `VectorStore.Store`; a corpus over it is `REFERENCE_KIND_MISMATCH` at check.
- **`retrieval`** (imports `embedding`, `vector-store`; not `ai`) declares only templated kinds and ships no controller:
  - **`Retrieval.Corpus`** pairs one `Embedding.Model` with one `VectorStore.GroupedStore` (`model`, `store`), so `Index` and `Search` over one corpus use one model. Written on each kind instead, two different models would ruin every result with no error anywhere.
  - **`Retrieval.Index`** (`corpus`) takes `{ url, title, mediaType?, passages, version? }` and answers `{ outcome }`: `Embedding.Passage`, then `VectorStore.Replace` with `group` the `url` and each record's metadata `{ text, url, title, mediaType? }`. With no passages — a scanned PDF with no text layer, an emptied page — it skips embedding and replaces with no items, so the document's old passages stop being cited.
  - **`Retrieval.Search`** (`corpus`, `topK`) takes `{ query }` and answers `{ passages: [{ text, url, title, mediaType?, score }] }`: `Embedding.Query`, then `VectorStore.Match`, the stored metadata held to the output at the boundary.
  - **`Retrieval.Delete`** (`corpus`) takes `{ url, version? }`, answers `{ outcome }`, and is `VectorStore.Replace` with no items.
  - **`version`** is a monotonic integer per document — its version counter, or its modification time as an integer — passed to both `Index` and `Delete` by a pipeline that can deliver out of order.
  - **A document is its `url`.** There is no separate document id. The source fields are flat, as in `WebSearch.Results`; the author's `result:` builds `source` from them.
  - **Ingestion is a `Telo.Sequence`:** extract the text (`PDF.Text`, `Ocr.Recognizer`, plain text), split it, index it.

**The chat UI** follows the Perplexity / ChatGPT pattern:
- **Text:** text parts separated only by citations are joined into one Markdown source and parsed once, so a citation never changes how the text reads. The copy button and the export use the same join.
- **Marker positions:** each marker is placed on the parsed text at its offset, which the renderer computes from the part order and nothing stores:
  - in a paragraph, heading, list item or table cell: exactly there;
  - inside a code span, link or image: directly after it;
  - inside a code block or raw HTML: directly after the block;
  - between two blocks: at the end of the one before.
- **Markers:** numbered superscripts (`chat-citation`) sit where each citation is. Each opens its source in a new tab, or downloads a document. The source's label is its accessible name, through the keyed text `chatCitation`.
- **Sources list:** the existing `chat-sources` list under the reply holds one `chat-source` per source, numbered by `chat-source-number`, showing its label as the link and its `chat-source-quote`s.
- **Numbering:** per reply, by first citation, one number per URL, never renumbered while streaming.
- **Switches:** `Ui.Chat.show.citations` and `Ui.Chat.show.sources`, both on by default.
- **Export:** the transcript export and `chat.copyTranscript` write `[n]` where the page places each marker, and close each citing reply with a bold `chatSources` title and an ordered list `1. [label](url)`, without quotes.
  - The title line keeps the list from merging into a numbered list that ends the reply.
  - Every address, media included, is the one the page links, made absolute against the page's origin; one the page would not link, or that does not parse as a URL, is written as its label alone. Making an address absolute percent-encodes it; one holding a parenthesis is written `<…>`. Markdown characters in a label are escaped.
  - `show.citations` and `show.sources` do not change the export, as `show.toolDetail` does not. A message's own copy button writes no markers.
- **Themes:** the default and Radix themes style `chat-citation` and `chat-source-number`.

## Examples

### A chat that cites the web and its own documents

`examples/chat-with-sources/telo.yaml`. The handbook PDF and the FAQ ship in `documents/`, served at `/documents/<file>` and indexed at boot; a reply cites a web page, a handbook passage (downloading the PDF) or an uploaded file.

```yaml
kind: Telo.Application
metadata:
  name: ChatWithSources
  version: 1.0.0
  purpose: example
  categories: [AI, UI]
  description: |
    Ask a question and get an answer that shows where it came from: numbered
    markers in the reply open the web page, the company handbook or the file you
    uploaded, and a sources list under each reply quotes the passages used.

    Run with the keys in the environment:
        ANTHROPIC_API_KEY=sk-ant-... OPENAI_API_KEY=sk-... BRAVE_API_KEY=...

    The page is open to anyone who can reach it and every message is a paid
    model call, so the whole app shares one hourly allowance of messages, each
    request body is size-limited and each reply token-limited; put
    authentication in front before exposing it.
requires: { telo: ">=0.133.0" }
lang: en
imports:
  Http: ../../modules/http-server
  RateLimit: ../../modules/rate-limit
  CacheMemory: ../../modules/cache-memory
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
  Scheduler: ../../modules/scheduler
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
  - !ref journalExpiry
  - !ref attachmentExpiry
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
  messageLimit:
    env: MESSAGE_LIMIT
    type: integer
    minimum: 1
    default: 60
    description: How many messages the whole app sends to the model per hour, whoever writes them.
  # Each API, or a gateway or test stand-in in front of it.
  anthropicUrl: { env: ANTHROPIC_BASE_URL, type: string, default: "https://api.anthropic.com/v1" }
  openaiUrl: { env: OPENAI_BASE_URL, type: string, default: "https://api.openai.com/v1" }
  braveUrl: { env: BRAVE_BASE_URL, type: string, default: "https://api.search.brave.com" }
secrets:
  anthropicApiKey: { env: ANTHROPIC_API_KEY, type: string }
  openaiApiKey: { env: OPENAI_API_KEY, type: string }
  braveApiKey: { env: BRAVE_API_KEY, type: string }
translations: { catalogs: [!ref wording] }
---
# What a screen reader says for a marker.
kind: Ui.Translations
metadata: { name: wording }
lang: en
messages: { chatCitation: "Open the source: {$title}" }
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
kind: RecordStreamSql.Journal
metadata: { name: journal }
store: { kind: RecordStreamSql.JournalStore, connection: !ref db, table: chat_journal }
retention: 168h
markerRetention: 24h
---
kind: Scheduler.Interval
metadata: { name: journalExpiry }
every: 1h
invoke: { kind: RecordStreamSql.JournalExpiry, journal: !ref journal }
---
# Removes uploads no message sent within a day, and a deleted conversation's files.
kind: Scheduler.Interval
metadata: { name: attachmentExpiry }
every: 1h
invoke: { kind: Chat.AttachmentExpiry, conversation: !ref conversation }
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
journal: !ref journal
blobs: { kind: BlobFs.Store, root: !cel "variables.stateDir.joinPath('attachments')" }
detector: { kind: MediaType.Detector }
attachments: { maxBytes: 10485760, maxPerMessage: 4, pendingRetention: 24h }
---
kind: Http.Server
metadata: { name: server }
listen: { port: !cel "ports.http" }
maxBodyBytes: 65536
mounts:
  - path: /api/chat
    mount: { kind: Chat.Api, conversation: !ref conversation }
    # The page is open, so one key serves every visitor: the allowance is the app's.
    # Every POST is counted but an upload and a stop.
    guard:
      invoke:
        kind: Telo.Sequence
        inputType:
          kind: Telo.JsonSchema
          schema: { type: object, required: [method, path], properties: { method: { type: string }, path: { type: string } } }
        steps:
          - name: allowance
            if: !cel "inputs.method == 'POST' && !inputs.path.matches('^/api/chat/(attachments|turns/trn_[0-9A-Za-z]{22}/cancel)$')"
            then:
              - name: spend
                invoke:
                  kind: RateLimit.Guard
                  store: { kind: CacheMemory.Store }
                  limit: !cel "variables.messageLimit"
                  window: 1h
                inputs: { key: messages }
              - name: refuse
                if: !cel "!steps.spend.result.allowed"
                then:
                  - name: spent
                    throw:
                      code: ERR_MESSAGES_SPENT
                      displayMessage: The message allowance is spent; try again later.
                      data: { retryAfter: !cel "string(steps.spend.result.retryAfter)" }
      inputs: { method: !cel "request.method", path: !cel "request.path" }
      catches:
        - when: !cel "error.code == 'ERR_MESSAGES_SPENT'"
          status: 429
          headers: { Retry-After: !cel "error.data.retryAfter" }
          content: { application/problem+json: {} }
  - path: /documents
    mount: { kind: Http.Static, root: !module-path ./documents }
  - path: /
    mount:
      kind: UiReact.App
      title: Ask the handbook
      theme: !ref UiReact.defaultTheme
      stylesheets: [!module-path ./citations.css]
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

`examples/chat-with-sources/citations.css`, drawing the markers as small chips and the list's numbers to match:

```css
[data-telo-part="chat-citation"] { padding-inline: var(--telo-space-xs); border-radius: var(--telo-radius-md); border: 1px solid var(--telo-color-border); }
[data-telo-part="chat-source-number"] { color: var(--telo-color-muted); }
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

The chat draws one paragraph with markers 1, 2, 1 and a two-entry list; entry 1 downloads the PDF and holds both quotes. A citation of an uploaded contract reads `"source": { "url": "conversations/c1/attachments/att_7", "title": "contract.pdf", "mediaType": "application/pdf" }`. Before, the same part was `{ "type": "citation", "url": "/documents/handbook.pdf", "title": "Employee handbook", "quote": "…" }`, and nothing produced it.

### The exported transcript

The reply above with one more claim, cited to an uploaded contract, exported from the page at `https://hr.acme.example`. Before, with the parts in today's flat shape:

```markdown
## Assistant

Parental leave is 20 weeks

[handbook.pdf](/documents/handbook.pdf)

, above the EU minimum of four months

[oj](https://eur-lex.europa.eu/eli/dir/2019/1158/oj)

, and can be split into two blocks

[handbook.pdf](/documents/handbook.pdf)

. Your contract grants 16 weeks

[att_7](/api/chat/conversations/c1/attachments/att_7)

.
```

After:

```markdown
## Assistant

Parental leave is 20 weeks[1], above the EU minimum of four months[2], and can be split into two blocks[1]. Your contract grants 16 weeks[3].

**Sources**

1. [Employee handbook](https://hr.acme.example/documents/handbook.pdf)
2. [Directive (EU) 2019/1158](https://eur-lex.europa.eu/eli/dir/2019/1158/oj)
3. [contract.pdf](https://hr.acme.example/api/chat/conversations/c1/attachments/att_7)
```

### What each provider is sent, and what comes back

The second turn of a conversation whose first answer cited the handbook. **OpenAI** (`POST /chat/completions`), where the recorded citation is its marker again and the new passage takes the next number:

```json
{
  "model": "gpt-5.5",
  "stream": true,
  "messages": [
    { "role": "system", "content": "Answer from the handbook.\n\nSome content is labelled [src<n>]. After each statement it supports, write its label exactly as given, such as [src1]. Never write a label you were not given." },
    { "role": "user", "content": "How long is parental leave?" },
    { "role": "assistant", "content": null, "tool_calls": [{ "id": "call_1", "type": "function", "function": { "name": "search_handbook", "arguments": "{\"question\":\"parental leave\"}" } }] },
    { "role": "tool", "tool_call_id": "call_1", "content": [{ "type": "text", "text": "[src1] Employees receive 20 weeks of paid parental leave." }] },
    { "role": "assistant", "content": "Parental leave is 20 weeks[src1]." },
    { "role": "user", "content": "And who approves it?" },
    { "role": "assistant", "content": null, "tool_calls": [{ "id": "call_2", "type": "function", "function": { "name": "search_handbook", "arguments": "{\"question\":\"who approves parental leave\"}" } }] },
    { "role": "tool", "tool_call_id": "call_2", "content": [{ "type": "text", "text": "[src2] Leave requests are approved by your manager." }] }
  ]
}
```

The reply streams `Your manager approves it[src2], see also [src9].` and is recorded with the unknown marker left as text:

```json
[
  { "type": "text", "text": "Your manager approves it" },
  { "type": "citation", "source": { "url": "/documents/faq.md", "title": "Frequently asked questions", "mediaType": "text/markdown" } },
  { "type": "text", "text": ", see also [src9]." }
]
```

**Anthropic** (`POST /messages`), the same turn; the recorded citation is left out:

```json
{
  "model": "claude-sonnet-5-5",
  "max_tokens": 4096,
  "stream": true,
  "system": "Answer from the handbook.",
  "messages": [
    { "role": "user", "content": "How long is parental leave?" },
    { "role": "assistant", "content": [{ "type": "tool_use", "id": "toolu_1", "name": "search_handbook", "input": { "question": "parental leave" } }] },
    { "role": "user", "content": [{ "type": "tool_result", "tool_use_id": "toolu_1", "content": [
      { "type": "search_result", "source": "/documents/handbook.pdf", "title": "Employee handbook", "content": [{ "type": "text", "text": "Employees receive 20 weeks of paid parental leave." }], "citations": { "enabled": true } }
    ] }] },
    { "role": "assistant", "content": [{ "type": "text", "text": "Parental leave is 20 weeks." }] },
    { "role": "user", "content": "And who approves it?" },
    { "role": "assistant", "content": [{ "type": "tool_use", "id": "toolu_2", "name": "search_handbook", "input": { "question": "who approves parental leave" } }] },
    { "role": "user", "content": [{ "type": "tool_result", "tool_use_id": "toolu_2", "content": [
      { "type": "search_result", "source": "/documents/faq.md", "title": "Frequently asked questions", "content": [{ "type": "text", "text": "Leave requests are approved by your manager." }], "citations": { "enabled": true } }
    ] }] }
  ]
}
```

The reply's text block carries the citation

```json
{ "type": "search_result_location", "search_result_index": 1, "source": "/documents/faq.md", "title": "Frequently asked questions", "cited_text": "Leave requests are approved by your manager.", "start_block_index": 0, "end_block_index": 1 }
```

and is recorded as its text followed by

```json
{ "type": "citation", "source": { "url": "/documents/faq.md", "title": "Frequently asked questions", "mediaType": "text/markdown" }, "quote": "Leave requests are approved by your manager." }
```

### A malformed source

With `web_search`'s `result:` writing `'source': {'uri': r.url, 'title': r.title}`, which `telo check` does not see, the call fails and the model reads:

```
Error: tool 'web_search' result at '/0/source/url' is required: a source is { url, title, mediaType? }
```

The card in the chat reads "Failed"; under `onToolError: throw` the run fails. Before, the whole answer was written as JSON and nothing was citable.

### Refusals at check

With `search_handbook`'s `result:` reading `p.sorce` and `Text.Split`'s `chunkOverlap: 1200`:

```
$ telo check ./examples/chat-with-sources/telo.yaml

telo.yaml:168:37  error  Chat.Conversation/conversation:
  CEL at 'agent.toolProviders[0].provider.tools[1].result':
  'p.sorce' is not defined
  (available: text, url, title, mediaType, score)
  CEL_UNKNOWN_FIELD
telo.yaml:110:50  error  Text.Split: chunkOverlap (1200) must be below chunkSize (1200).
  TEXT_SPLIT_OVERLAP_TOO_LARGE
```

A `source` in a system message is refused, here in retrieved context an application passes to a model itself:

```yaml
kind: Telo.Application
metadata: { name: LeaveAnswer }
imports:
  HttpClient: ../../modules/http-client
  Anthropic: ../../modules/anthropic
targets:
  - name: answer
    invoke:
      kind: Anthropic.Text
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
    inputs:
      messages:
        - role: system
          content:
            - type: text
              text: Employees receive 20 weeks of paid parental leave.
              source: { url: "https://acme.example/handbook", title: Employee handbook }
        - { role: user, content: How long is parental leave? }
secrets: { anthropicApiKey: { env: ANTHROPIC_API_KEY, type: string } }
```

```
$ telo check ./leave-answer.yaml

leave-answer.yaml:26:15  error  /messages/0/content/0/source is not allowed here
  CONTRACT_INPUTS_MISMATCH
```

The same part in the `user` message passes and is cited. A list built by an expression is refused at the call with `ERR_INPUT_INVALID`.

### Re-indexing pages a docs system pushes

A docs system calls this API on every save and delete, at least once and not always in order; `version` is the page's own counter.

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
          required: [title, text, version]
          properties: { title: { type: string }, text: { type: string }, version: { type: integer } }
    inputs:
      slug: !cel "request.params.slug"
      title: !cel "request.body.title"
      text: !cel "request.body.text"
      version: !cel "request.body.version"
    handler:
      kind: Telo.Sequence
      inputType:
        kind: Telo.JsonSchema
        schema:
          type: object
          required: [slug, title, text, version]
          properties: { slug: { type: string }, title: { type: string }, text: { type: string }, version: { type: integer } }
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
            version: !cel "inputs.version"
      outputs: { outcome: !cel "steps.index.result.outcome" }
    returns:
      - status: 200
        content: { application/json: { body: { outcome: !cel "result.outcome" } } }
  - request:
      method: DELETE
      path: /pages/{slug}
      schema:
        params: { type: object, required: [slug], properties: { slug: { type: string } } }
        query: { type: object, required: [version], properties: { version: { type: string, pattern: "^[0-9]+$" } } }
    handler: { kind: Retrieval.Delete, corpus: !ref corpus }
    inputs:
      url: !interpolate "/pages/${{ request.params.slug }}"
      version: !cel "int(request.query.version)"
    returns:
      - status: 200
        content: { application/json: { body: { outcome: !cel "result.outcome" } } }
---
kind: Http.Server
metadata: { name: server }
listen: { port: !cel "ports.http" }
mounts: [{ path: /api, mount: !ref pagesApi }]
```

A page saved at version 12, emptied at 13, deleted at 14, then a redelivered save of version 12:

```
PUT /api/pages/parental-leave   {"title":"Parental leave","text":"Employees receive 20 weeks of paid parental leave.","version":12}
200 {"outcome":"applied"}

PUT /api/pages/parental-leave   {"title":"Parental leave","text":"","version":13}
200 {"outcome":"applied"}          # no chunks: the page's passages are removed, nothing is embedded

DELETE /api/pages/parental-leave?version=14
200 {"outcome":"applied"}

PUT /api/pages/parental-leave   {"title":"Parental leave","text":"Employees receive 20 weeks of paid parental leave.","version":12}
200 {"outcome":"superseded"}        # version 14's tombstone keeps the page deleted
```

### Replacing a group directly

`VectorStore.Replace` on its own — a product's image vectors, re-embedded when the catalogue changes and removed when the product is withdrawn. Calls arrive out of order from a queue; the late ones carry older versions and change nothing:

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
            version: 7
            items:
              - { vector: [0.12, 0.80, 0.31], metadata: { view: front } }
              - { vector: [0.10, 0.77, 0.35], metadata: { view: side } }
        - name: late
          invoke: { kind: VectorStore.Replace, store: !ref images }
          inputs:
            group: sku-1042
            version: 6
            items: [{ vector: [0.50, 0.50, 0.50], metadata: { view: front } }]
        - name: withdrawn
          invoke: { kind: VectorStore.Replace, store: !ref images }
          inputs: { group: sku-1042, version: 9, items: [] }
        - name: redelivered
          invoke: { kind: VectorStore.Replace, store: !ref images }
          inputs:
            group: sku-1042
            version: 8
            items: [{ vector: [0.11, 0.79, 0.30], metadata: { view: front } }]
        - name: verify
          invoke: { kind: Assert.Equals }
          inputs:
            actual:
              current: !cel "steps.current.result.outcome"
              late: !cel "steps.late.result.outcome"
              withdrawn: !cel "steps.withdrawn.result.outcome"
              redelivered: !cel "steps.redelivered.result.outcome"
            expected: { current: applied, late: superseded, withdrawn: applied, redelivered: superseded }
---
kind: VectorStoreMemory.Store
metadata: { name: images }
metric: cosine
dimensions: 3
```

After `late` the group holds the two version-7 records, and at the end it holds none — version 9's tombstone keeps the redelivered version 8 from bringing the product back.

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
- **`result:` is not typed as parts.** `telo check` reads neither a `.map(...)` mapping nor an undeclared key in a map literal, so a typed union would miss the misspelt `source` it exists for, while forcing `json(...)` around every map and record list and failing `result.body` at run. Teaching the analyzer both would change verdicts for every typed slot in every module.
- **A malformed `source` is a tool error, not a failure of the run.** A CEL failure in the same mapping already is one, `Ai.RunTask` promises a failing tool is an answer, and one hit with a null title must not end a user's turn.
- **An assistant turn is reduced in one place, not per provider.** Per provider is how one shipped mapping came to refuse what the others drop. Recording only text and citations instead would lose reasoning and refusals on reload.
- **A codec provider reads its own markers back.** An uncited history would teach the model to stop citing as the conversation grows.
- **`source` is refused in a system message, not ignored.** Ignoring it silently loses the citation; moving the part into a user turn changes its authority and the cached prefix.
- **The export lists sources as an ordered list**, not footnotes or reference links, whose labels are file-wide while numbering restarts in every reply; without quotes, since one can be a whole passage.
- **The text is joined, not cited at block ends.** Providers cite mid-sentence, so moving a marker to the end of its block attaches it to the wrong claim. A placeholder put into the text would change how Markdown parses and could show up inside code.
- **`Retrieval.Delete` is its own kind**, not `Retrieval.Index` with no passages: a deletion has no title to give, and a title required only when there are passages could not be checked before the run.
- **A split is fully specified, not locale-aware.** Unicode segmentation differs between Node's ICU and a Rust crate, so kernels would cut differently; the module's own `Assert.Equals` tests then judge every kernel, with no separate vector file.
- **Splitting is a `text` operation**, not part of `embedding` or `retrieval`, so a summariser splits text without importing embedding machinery. It answers `chunks`, the word splitters converge on and `Collection.Chunk` uses; an indexed chunk is a passage, as in `Embedding.Passage`.
- **A versioned removal leaves a tombstone.** Under at-least-once delivery a removal is one more event in a document's stream; with no version left behind, a redelivered older index call would bring a deleted document back to be cited. Without `version`, the last call to commit wins, so a slow, older re-index could replace a newer one. The tombstone is the group's version row, kept until a call without `version` clears it.
- **An empty document is removed, not refused.** `Retrieval.Index` cannot tell an emptied document from an extraction that found no text; refusing would keep the old passages cited and make every pipeline branch around the error.
- **A blank text part is dropped, not refused.** A search engine's blank snippet is routine output `telo check` cannot see; refusing would turn it into a run-time failure every author codes around. A part holding only a separator goes with it, so a separator is written inside a text.
- **A source's address and title are taken as reported.** They are a third party's data: a format check on `url`, or a minimum length on `title`, would let one hit fail a whole search, and encoding in each `result:` is work for every author. An optional `title` would be a second spelling of the blank one engines report.
- **The memory store has no eviction.** Evicting single records would leave a document half-present, and evicting groups would make one vanish with no error. An index is not a cache.
- **An overlap repeats whole pieces.** Without one, a statement straddling a cut is in no single passage and is never found; an exact count would cut words.
- **Batching belongs to the embedding model.** The request limit is the provider's, declared once on the model, instead of restated in every manifest that embeds.
- **No URL is minted.** An attachment's URL is the conversation's existing attachment route and its guard; a corpus document's URL is the application's own route. There are no signed links.
- **Markers open the source, not the list entry.** In a chat the reader wants the source, and a list jump breaks when the list is hidden.
- **Left out:**
  - page-level citations, hover previews;
  - reranking, hybrid or keyword search, filters on search;
  - indexing chat attachments, crawling the web;
  - an embedding backend beyond OpenAI;
  - passing a subagent's citations to its parent: a subagent answers with text;
  - citing the text a background task or a `textTools` call returns: both are told to the model as one text. An author who needs a search tool cited every time leaves it out of `background`.
- **Refusals and floors:**
  - **The new shapes are refused in both halves** by their schemas and the modules' own rules: `SCHEMA_VIOLATION` / `CONTRACT_INPUTS_MISMATCH` / `ERR_INPUT_INVALID` / `ERR_OUTPUT_INVALID`, `TEXT_SPLIT_OVERLAP_TOO_LARGE` / `ERR_TEXT_SPLIT_OVERLAP_TOO_LARGE`, `REFERENCE_KIND_MISMATCH`.
  - **No kernel or analyzer surface changes**, so no module's `requires:` floor moves; the example's is the one `examples/chat` measures for `Telo.OpenUrl`.
- **Bookkeeping:**
  - **Docs:** `ai` (what of an assistant turn is sent, media included; blank text is not sent; a response format means no citations; a malformed `source` in `result:`; no `source` in a system message; background and `textTools` results are not citable), `anthropic`, `openai`, `conversation`, `ai-chat`, `ui` and `ui-react` chat (the export's addresses and list included) and styling, `embedding`, `vector-store` (the `GroupedStore` contract) and its two backends (`maxEntries` leaves the memory one), the two new modules.
  - **Primer:** `docs/authoring-primer.md` replaces its `citation` part key with `source` and `quote`, and says in one sentence that `source` on a `text` or `file` part makes it citable. Nothing goes into the hub guides: `build-ui` and `design-library` are at their 32,768-byte bound, and the kinds' own descriptions carry the rest.
  - **Translations:** `chatCitation` in the fourteen `Ui.<language>Translations`.
  - **Benefits ledger:** "Cited answers" and "Search over your own documents".
  - **Release fragments:** one `Added` per module; `vector-store-memory`'s states that `maxEntries` is gone and what to write instead.
  - **Example catalogue:** `examples/chat-with-sources` is listed once in `examples/examples.json`, has the five-section README whose "Try this" steps each link a test, and keeps its live test in `tests/live/`; its other tests point `ANTHROPIC_BASE_URL`, `OPENAI_BASE_URL` and `BRAVE_BASE_URL` at stand-ins.

**Verify**
- **Reload:** a reply citing two sources reloads with text, citation, text, citation in streaming order, and a reasoning part survives too; a reply that is only text is recorded as a string.
- **Providers agree:** the same agent against Anthropic and against OpenAI yields citations with equal sources.
- **Replay:** a second turn replaying a cited reply reaches the Anthropic stand-in with no citation content and the OpenAI stand-in with the same `[src<n>]` the model wrote, gone when its source is no longer offered; in one agent run, a source first offered in round 1 has the same `[src<n>]` in round 3's request.
- **Any model:** a conversation whose Anthropic reply held reasoning continues on `OpenAI.ChatModel` with only the text sent; a refusal is the assistant's text in the next request; an assistant turn holding an image fails on no shipped kind.
- **Resolved content:** a sourced `file` whose scheme the resolver answers, answered as text, reaches the Anthropic stand-in as a `search_result`.
- **System message:** a literal sourced part in one is `CONTRACT_INPUTS_MISMATCH` naming `source`, and `ERR_INPUT_INVALID` when built at run, before any request is sent.
- **Cut result:** a sourced passage cut by `maxToolResultBytes` reaches the Anthropic stand-in as a `search_result` with its own source and title.
- **Markers:** `[src9]` with three sources offered stays in the text and yields no citation part; a blank sourced part takes no number.
- **Blank text:** the example, with a fixture engine returning one snippet of `""` and one of `" "`, completes the round, and the Anthropic stand-in receives no blank block; after a reply of only `\n\n` the next turn succeeds and that reply is not sent.
- **Joined text:** a recorded reply `A`, citation, ` `, citation, `\n`, `B` reaches the Anthropic stand-in as one text block and the OpenAI stand-in as `A[src1] [src2]\nB`.
- **Reported sources:** a hit whose url is `https://pl.wikipedia.org/wiki/Łódź (miasto)` is cited, linked on the page and one working link in the export; a hit with `title: ''` completes the round, the marker, the list, the export and the Anthropic block's title reading its URL; `title: null` and `url: ''` are failed tool results.
- **Anthropic mapping** (over HTTP against a stand-in): a sourced and an unsourced PDF are both sent with citations enabled; a tool result with a sourced and an unsourced text holds only `search_result` blocks; a location naming block 7 of 2 fails with `ERR_MODEL_RESPONSE_INVALID`.
- **Response format:** `Ai.StructuredOutput` over a sourced part sends no `citations` and no `[src` instruction, and returns its value.
- **Tool results:** `source: { uri }` in a `.map(...)` gives a failed result naming `/0/source/url` under `feedback`, fails the run under `throw`, and ends a background task as `failed`; `{ articles: [{ title, source: { id, name } }] }` and a GitHub-contents list reach the model as JSON; every `result:` in the repo passes unchanged.
- **Attachments:** `examples/chat`, unchanged, cites its PDF attachments, sends an uploaded PNG with no `source`, and the citation on the wire reads `conversations/<id>/attachments/<id>`.
- **Batching:** a 3,000-passage `Embedding.Passage` call against a stand-in refusing more than 256 inputs succeeds in 12 requests, with vectors in input order.
- **Replace** (one shared contract fixture in `modules/vector-store/tests/__fixtures__/`, run by both backends):
  - a replace with fewer items leaves exactly its own records;
  - two concurrent replaces leave exactly one complete set;
  - a reader polling during a replace never sees a mix or an empty group;
  - a lower `version` answers `superseded` and changes nothing;
  - a replace failing mid-write leaves the previous set;
  - empty `items` removes the group;
  - a removal at version 9 followed by version 8 answers `superseded` and leaves the group empty;
  - a removal without version followed by version 8 answers `applied`;
  - after 1,000 further groups are written, the first still answers whole, and `maxEntries` on `VectorStoreMemory.Store` is refused at `telo check`;
  - on pgvector, the groups table holds no row for a group last replaced without a version.
- **Retrieval:**
  - re-indexing with fewer passages leaves exactly the new ones;
  - re-indexing with `passages: []` makes the URL unsearchable, answers `applied`, and sends no embedding request;
  - `Retrieval.Delete` at version 9 followed by `Retrieval.Index` at version 8 answers `superseded`, and the URL stays unsearchable;
  - a search returns each passage's `url` as indexed;
  - a `result:` reading `p.sorce` off `Retrieval.Search` is refused at `telo check`;
  - a `Retrieval.Corpus` whose `store` only extends `VectorStore.Store` is `REFERENCE_KIND_MISMATCH`;
  - `Retrieval.Index` without `title` is refused at `telo check`;
  - `modules/retrieval` declares no `controllers:`, has no `nodejs/` directory, and imports neither `ai` nor `conversation`.
- **Text:** one `Assert.Equals` test per splitting rule in `modules/text/tests/` — each separator level, a separator kept with the piece before it, CRLF, fullwidth stops, a word longer than `chunkSize`, overlap at a piece level and at code points (the first three below), a 10-emoji word with `chunkSize: 4` giving 4, 4 and 2 code points, `"a.b. c"` keeping `a.b.` together, whitespace-only input giving no chunks; `Text.Split` with `chunkOverlap` equal to `chunkSize` is refused at `telo check` and at creation; a summarising test splits text with `Text.Split` and no `embedding` import. Exact outputs:
  - `chunkSize: 20`, `chunkOverlap: 8` over `"Intro.\n\nOne two three four five six seven."` gives `["Intro.\n\nOne two", "One two three four", "four five six seven."]`;
  - `chunkSize: 10`, `chunkOverlap: 5` over `"abcd efgh ijklmnopq"` gives `["abcd efgh", "ijklmnopq"]`, since `efgh ` leaves no room for the next piece;
  - `chunkSize: 4`, `chunkOverlap: 1` over `"abcdefghij"` gives `["abcd", "defg", "ghij"]`.
- **Chat UI:**
  - a reply citing A, B, A shows markers 1, 2, 1 and two `chat-source` entries, the first holding two quotes, in one paragraph;
  - a citation in a list item and in a table cell keeps the list and the table whole, and one inside a fence is drawn after it with the code unchanged;
  - the copy button gives the cited sentence as one paragraph;
  - with `show.sources: false` the markers still open their sources;
  - a document marker downloads.
- **Export:**
  - the example reply exports exactly as shown, and `chat.copyTranscript` gives the same text;
  - a reply ending in a numbered list, exported and parsed, has two lists, the sources list starting at 1;
  - a citation inside a fence puts `[1]` after it; two citing replies each number from 1;
  - a `javascript:` source is its title without a link; an image attachment's address is absolute, a mount prefix included.
- **Themes:** the default and Radix themes pass conformance with the new parts.
- **Example:** `examples/chat-with-sources` passes `telo check` and `pnpm run check:examples`; its tests run against stand-in Anthropic, OpenAI and Brave endpoints.

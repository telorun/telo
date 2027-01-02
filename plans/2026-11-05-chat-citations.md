---
status: draft
priority: medium
depends-on: [2027-01-01-document-text-extraction.md]
packages: [modules/ai, modules/anthropic, modules/openai, modules/conversation, modules/ai-chat, modules/ai-mcp, modules/ui, modules/ui-react, modules/ui-react-radix, modules/embedding, modules/vector-store-pgvector, examples/chat-with-sources, docs]
refinement: not-ready
---

# Cited answers in the AI chat

## Problem

A chat reply cannot say where its answer came from. The chat can draw a "Sources" list, and the contract has a `citation` part, but nothing produces one:
- **Providers drop citations.** Anthropic's citations are kept only for replay and never yielded. No document is sent with citations enabled, and no search result block exists. OpenAI maps none.
- **Tool results cannot be cited.** A search tool returns plain text to the model, with no way to mark a passage as citable. An author can have the model write Markdown links instead, which needs prompt rules, trusts the model to copy each address, carries no quote and cannot reach an uploaded file.
- **Citations would vanish on reload.** The agent records a reply as plain text, so any part shown live is lost when the conversation is read back.
- **A citation breaks the text.** The chat ends a text block at every citation part, so a sentence cited in the middle would be drawn as two paragraphs.
- **A citation cannot show the document's own words.** An agent that searches summaries or chunks and then reads the document by line numbers has no way to say which lines or page a claim rests on, so a reader sees neither and, on OpenAI, no quote to check.
- **Uploads are only what the model reads.** The chat offers exactly the file types its model accepts, so a Word file is refused, and a scan is read as well or as badly as each provider happens to. Neither can be cited by line.

Two gaps beside it, met by every application that searches its own documents:
- **Bulk embedding is batched by hand.** `Embedding.Passage` sends every text in one request, so an application with more passages than its provider takes writes its own loop.
- **Replacing a document's vectors is undocumented.** On pgvector, `VectorStore.Removal` and `VectorStore.Record` in one `Sql.Transaction` are atomic, and no page says so.

## Constraints

None.

## Surface

**Added**
- `source` on `ai` `text` and `file` parts — `{ url, title }`; marks the part citable.
- `lines` on an `ai` sourced `text` part — `{ start, page?, recognized?, urlTemplate? }`; the line its text starts at, its page, that it was read from an image, and the address of a line or page with `{line}` or `{page}` in it.
- `[src<n>]`, `[src<n>:L<a>]`, `[src<n>:L<a>-L<b>]` — the markers a model without native citations is asked to write, for a source, a line and a range.
- `textExtractions` on `Chat.Conversation`'s `attachments` — `[{ mediaTypes, extract }]`; the upload types read as text, and what reads each.
- `maxTextBytes` on `Chat.Conversation`'s `attachments` — the most text one upload gives the model; 400000 when omitted.
- `attachments/<id>.text` — the blob holding what was read from an upload, removed with it.
- `batchSize` on `Embedding.Model` — the most texts one embedding request carries; each backend's schema sets its own default (`OpenAI.EmbeddingModel`: 256).
- `chat-citation`, `chat-source-location` — the renderer parts drawing a marker and a cited place in the sources list.
- `chatSourceLines`, `chatSourcePages` (each `start`, `end`, `count`), `chatSourceRecognized` — keyed texts wording cited lines, cited pages, and that a quote was read from an image.
- `examples/chat-with-sources`.

**Changed**
- A `citation` part, in `ai` and in `conversation` and on the `ai-chat` wire, is `{ type: citation, source, lines?, pages?, quote? }`, with `lines` `{ start, end, url?, recognized? }` and `pages` `{ start, end, url? }`.
- `Ai.Tools.result` — a `text` or `file` part that has a `source` and is not valid fails the call as a tool error, instead of the whole answer being written as JSON.
- `Ai.Agent` / `Ai.AgentStream` — the recorded assistant message keeps every part in order; a reply that is only text stays a string.
- `Ai.Message` / `Ai.SystemPrompt` — a part of a system message takes no `source`.
- `maxToolResultBytes` — a text part cut at the limit keeps its other keys, `source` and `cacheBreakpoint` included; one with `lines` is cut between lines.
- `Ai.Text`, `Ai.TextStream`, `Ai.Agent`, `Ai.AgentStream`, `Ai.StructuredOutput` — leave reasoning and unsourced blank text out of the messages a model is sent, give a sourced blank text its source's label, and send a refusal as text.
- `Ai.Model` / `Ai.ModelStream` contract — an assistant turn holds only text and citation parts beside its calls; the text is sent joined. Anthropic's exception for blank text in tool results goes.
- Anthropic requests — a sourced text part is a `search_result` block, a sourced file a document block, with citations enabled; returned citations are yielded.
- OpenAI chat and responses — citations are yielded from source markers.
- `Chat.Conversation` — offers for upload the types `textExtractions` names beside those its model accepts.
- `ai-chat` — each `file` upload, or the text read from it, is sent to the model with its filename and `attachment:<id>` as its source, `conversations/<conversation>/attachments/<id>` on the wire.
- `chat-source` — one entry per source, holding that source's `chat-source-location`s and `chat-source-quote`s.
- `Ui.Chat` — a cited page of a PDF upload opens in a new tab instead of downloading.
- `Ui.Chat` — text on both sides of a citation is one Markdown text, on the page, in the copy button and in the transcript export.
- The chat transcript export and `chat.copyTranscript` — write each citation in place as ` ([label](address))`, and every address absolute, media included.

**Removed**
- `citation` — the untyped object on an `ai` `citation` part, replaced by `source` and `quote`.
- `url`, `title` — the flat keys of a `conversation` `citation` part, replaced by `source`.

## Vocabulary

`+0 −0`. None. Every new term is a key of a module's kind or shape, looked up on the hub.

## Impact

**Performance:** An upload read as text costs one extraction, minutes for a long scan, on the first turn that carries it, and its text is sent with every later turn. Embedding requests are split by `batchSize`; providers without native citations scan streamed text once for markers; nothing else on a hot path.
**Complexity:** One citation part shape; one marker codec with a map of the lines it sent; Anthropic block-mapping rules, lines included; the agent recording every part and one rule in the `ai` operations reducing messages for a model; one check on sourced tool results; placing markers on the parsed Markdown, for the page and the export; two renderer parts; three texts in fourteen languages; one click handler showing a PDF upload in a tab; one list, one size limit and one stored blob per upload in `ai-chat`; a batching loop in `embedding`. No new module, kind, table or diagnostic code.

## Solution

**A source is something a reader can follow**: `{ url, title }`, written inline in both modules' shapes.
- `url` is a non-empty string, kept and compared exactly as given. An author writes one of two forms: an absolute address, which may be an IRI and need not be percent-encoded, or a path starting with `/`; either may end in a fragment when the source is a place inside a document (`/handbook#leave`). No format is checked; the renderer's link-address rule decides what is linked, and the key's description states the leading slash.
- `title` is required and may be blank, as when a search engine reports none. A source's **label** is its title, or its `url` when the title is blank; the marker, the sources list, the export and the `title` of an Anthropic `search_result` all use the label.
- A third form exists only on the wire: `ai-chat` writes an attachment's url (`attachment:<id>`) as `conversations/<conversation>/attachments/<id>`, with the mapping it already applies to media urls, sourced parts inside forwarded tool results included. A client resolves it against the conversation endpoint's base, as it does a media part's.

**A citation is a part** `{ type: citation, source, lines?, pages?, quote? }`, in `ai`, in `conversation` and on the wire, placed in the reply's ordered parts right after the text it supports, with no character offsets. It does not prove the source supports the claim; the quote lets a reader check.

**A citation names the lines it rests on, and the pages they are on.** A sourced text part whose `lines.start` says where it begins is cited by line: the citation carries the first and last line (1-based, both included), their address, and those lines word for word as `quote`. Telo copies them from the part it sent, by one rule for every provider: blank lines at both ends of the range are dropped and the range narrowed to match, and the rest is copied unchanged, indentation included. A range of only blank lines cites the source alone. The model never writes a quote.
- Every provider is sent such a part with `[L<n>] ` before each line, blank ones included, so the model can find its way by number. The numbers never reach a quote.
- A reading within one page, or of a document without pages, is one part, however long, of consecutive lines counted up from `start`, without numbers in its text. Two stretches are two parts with one `url`.
- `urlTemplate` is an address with `{line}`, `{page}` or both in it, filled from the range's first line; `{page}` requires `page`. With `{line}` it is the citation's `lines.url` (`/handbook#L{line}`); with only `{page}` it is its `pages.url` (`/files/lease.pdf#page={page}`).
- A part without `lines` is cited as a whole: with a quote on Anthropic, which returns one, and without on a codec provider.
- `page` is the page the part is on, counted from the file's first. A reading over several pages is one part per page, its `start` counting on. A citation's `pages` run from its first line's page to its last's, and are left out when either has none. It is `recognized` when any of its lines is.
- The model is shown a part's page after its label (`[src1] contract.pdf, page 4`, or the `title` of a `search_result`), so it can find its way by page too. A citation's `title` never holds it.
- A quote longer than 2,000 characters is left out, so a claim about a whole document does not store it; the lines and their address stay.
- The shapes refuse `lines` without `source` and on a `file` part; a tool's value with `lines` and no `source` is sent as JSON. A blank part that takes its label as text loses its `lines`.

**Search finds, reading is cited.** A search hit — a summary or a chunk, with the lines it stands for — is returned without a `source`, so it gets no label and no provider can cite it. A second tool reads the document by line numbers and returns the sourced part. The tool descriptions tell the model to read before it answers; the `ai` docs show the pair, an index of summaries included.

**The recorded assistant message keeps every part in order.** `Ai.Agent` and `Ai.AgentStream` fold the text and reasoning deltas and each content part into the message they record. Citations, reasoning and refusals then survive a reload.

**The `ai` operations reduce every message before calling the model**, so a stored conversation continues on any model kind, third-party and non-Node ones included. All four operations already pass their messages through one content-resolution step; the rule lives there. A text is *blank* when it holds nothing but Unicode `White_Space`; a message whose content is a string is judged as one text part. Per message, in order:
1. references are resolved, as today;
2. in a system, user or tool message, a blank text part without a `source` is left out, since a provider such as Anthropic refuses one; a blank part with a `source` takes the source's label as its text, so a search hit without a snippet still reaches the model;
3. in an assistant turn, reasoning is left out (a provider that needs it back keeps it in `providerState`) and a refusal becomes text;
4. a tool message left with nothing still answers its call; any other message left with neither content nor calls is not sent.

The failed answer `Ai.StructuredOutput` adds to its own conversation when it asks for a repair goes through the same rule.

**A model kind then meets only text and citation parts in an assistant turn**, which the model contract page states. It sends the text parts joined exactly as written, with nothing put between them, and a `cacheBreakpoint` any of them carried moves to the joined text. A provider with native citations leaves a recorded citation out, since Anthropic needs locations Telo does not keep; the source-marker codec writes it back as its marker while the request still offers its source, and leaves it out otherwise, so the model reads its earlier answers cited as it wrote them. Anthropic keeps its own blank-text check, since a manifest can call a model kind directly; its exception for tool results goes.

**Citable content is any `text` or `file` part of a `user` or `tool` message carrying `source`**: a tool result, a user's attachment, resolved content. The shapes refuse `source` on a part of a system message, since no provider gives one an identity a citation could name; retrieved context to be cited goes in a `user` message. A part cut by `maxToolResultBytes` keeps its `source`. One with `lines` keeps them and the whole lines that fit; when its first line alone does not fit, it is cut as any text is and loses its `lines`. A `source` on a part the resolver replaces carries over to the part it answers with, as `cacheBreakpoint` does, because the caller knows what a reader can open; one answered as an image drops it. The request's sources are its sourced parts, replayed history included. The rest is per provider:
- **Anthropic:** maps a sourced text part to one `search_result` whose `content` is one text block per line, each keeping its line break and the blank lines after it, leading blank lines going with the first, so the blocks rejoin to the text sent and none is blank; and a sourced file to a document block; both with citations enabled. It yields each returned citation, resolved to the request's own source, after its text. For a part with `lines`, the cited blocks' positions give the range, and the quote is copied by the rule above. For any other part, `quote` is `cited_text` trimmed at both ends. A citation of a text that is the label itself carries no `quote`. A `page_location`, which a PDF sent as a file gets, gives `pages`, its exclusive end made inclusive. A statement resting on two pages comes back as one citation per page. Its documented all-or-none rules are met:
  - in a request carrying any sourced part, every document block has citations enabled, sourced or not; its `title` is the part's `name`, left out when blank;
  - in a tool result holding any sourced text part, every text part is a `search_result`; an unsourced one, such as the notice ending a result cut by `maxToolResultBytes`, takes the tool call's id as its source and the tool's name as its title;
  - a citation located in a block with no Telo source yields no part; one naming no block of the request yields no part and a `warn` log.
- **Providers without native citations** (OpenAI chat and responses, any later one): use one shared source-marker codec from `@telorun/ai`.
  - It labels each sourced part where it stands, every time: a text part starts with a line `[src1] Employee handbook (/handbook)`, or `[src1] <url>` when the title is blank; a file is preceded by a text part `[src1] contract.pdf`, without an address, since an upload's means nothing to a model; text read from an upload is labelled without one too. Without the title and address a model would know less about a cited search hit than about today's JSON. A part whose text is the label itself is sent as the label line alone. A label line always starts a line, also where a provider sends several parts as one string. `maxToolResultBytes` does not count these lines.
  - `<n>` is one number per distinct `url`, by first appearance in the request, so a source keeps its number across tool rounds and turns while history replays unchanged.
  - A fixed instruction to cite with the labels is appended to the system message of a request holding a sourced part. The first sourced part of a conversation therefore changes the system message once; from then on the prompt-cache prefix is stable.
  - A marker's range is looked up in every reading of that `url` the request holds, the latest first. A range not wholly offered, reversed, or on a source without lines yields a citation of the source alone, so no line is claimed that was not sent; so does a marker without a range. Several ranges are several markers.
  - It turns each marker naming an offered source into a citation part as the text streams, holding text back from a `[` only while it can still become a marker, and a recorded citation back into its marker, its range included, without title or address, and neither trimming nor adding whitespace, so a reply round-trips exactly. A marker naming no offered source stays in the text as written. The codec reads markers in the reply only; a tool's arguments pass as the model wrote them.
- **A request with a response format** (`Ai.StructuredOutput`) enables no citations and applies no codec, for every provider: sourced parts go as their plain content and no citation part is yielded. The call is never refused.
- **`Ai.Text`** answers only text, so its citations are dropped and its text holds no marker; `Ai.TextStream` and the agents yield them. Its docs say so.

**Authors compose; the agent names no domain.**
- **Web search** is a `WebSearch.Engine` (e.g. `Brave.WebSearchEngine`) mounted through `Ai.Tools`, and **search over an application's own documents** is a `Telo.Sequence` of `Embedding.Query` and `VectorStore.Match`, likewise, beside one that reads lines. A declared `outputType` is what lets `telo check` read a sequence's fields in `result:`.
- **Each tool's `result:` maps the answer to sourced parts.** `result:` keeps its meaning: a string, a part or a list of parts, and anything else is written as JSON.
- **A malformed `source` fails the call.** A value, or an item of a list, whose `type` is `text` or `file` and which has a `source` but is not a valid part, its `lines` included, is an ordinary tool error under `onToolError`, naming the tool and the invalid path. Otherwise one hit with a null title would silently turn the whole answer into JSON and its citations would vanish.
  - Data that merely has a `source` key, such as a news API's articles, or a file listing with a line count, is still written as JSON.
  - `telo check` catches a misspelt field read (`result.txt`), not a misspelt part key: a part written with `sorce` is sent as JSON, which shows in the tool's card. The `result:` description and the `ai` docs say so.
- **Uploads are citable automatically.** `ai-chat` gives each `file` upload — an image is not citable — its filename (its media type when it was stored without one) as title and `attachment:<id>` as url, which reaches the client as `conversations/<conversation>/attachments/<id>`, a route that refuses a file of another conversation.
- **An upload whose type `textExtractions` names is sent as numbered text**, and cited by line on every provider. Each entry holds a `Codec.TextExtraction`, such as `PDF.Text` or `Docx.Text` with a `recognizer` for scans. `ai-chat` names no format and no engine.
  - The chat offers these types beside the model's own, and the extraction wins where both name a type. The model is never sent the file.
  - **Read once.** The first turn that carries the file reads it, and the answer is kept in the conversation's `blobs` beside it. Later turns and other replicas read that, so the lines of an old citation stay right. `Chat.AttachmentExpiry` removes it with the file.
  - Each segment is one sourced text part. Its `lines.start` counts on through the document; its `page` is the segment's, and a segment with a `confidence` is `recognized`. An unsourced note before it says which lines were recognized, how surely, and that they may hold misread characters; another says how many images were not read.
  - Text over `maxTextBytes` is cut between lines, by the rule `maxToolResultBytes` has, and the model is told "lines 1–5,210 of 14,032 are given".
  - **A file that cannot be read does not fail the turn**, which would break every later one. `ERR_DOCUMENT_UNREADABLE` and `ERR_DOCUMENT_TOO_LARGE` are kept as the answer and the model is told, as it is when a file holds no text. `ERR_RECOGNITION_FAILED` is not kept: the turn fails and sending again tries again.
  - Stopping the turn stops the reading. While it runs the person sees the chat's usual waiting state.
- **Any other `file` upload goes to the model as the file**, and has no lines: a PDF is cited with its page and a quote on Anthropic, and with neither on a codec provider.
- **An MCP server's tool is citable once wrapped.** `AiMcp.ToolProvider` has no `result:`, so its results carry no `source`. The `ai-mcp` docs show the recipe: exclude the tool from the provider and declare it in `Ai.Tools` over the MCP client, passing an `isError` answer on as text.

**Searching own documents needs no new kind.** Two additions make the existing ones enough:
- **`Embedding.Query` and `Embedding.Passage`** send at most the model's `batchSize` texts per request, in order, summing the usage. `batchSize` is declared on `Embedding.Model`; each backend's schema sets its default — `OpenAI.EmbeddingModel`'s is 256, under both of the API's per-request limits for passages up to about 4,000 characters. It is independent of citations.
- **Docs.** `Embedding.Passage`'s page shows the ways to cut a document with CEL: by page (`PDF.Text` answers `pages`), by lines, by section or paragraph (`split`), and by overlapping window (`substring`, which counts characters as `size` does; `slice` counts UTF-16 units). `vector-store-pgvector`'s page gains "Replacing a document": embed first, then in one `Sql.Transaction` write the application's own document row, remove the document's vectors and record the new ones. Writing the row first makes a second replacement of the same document wait for the first; without it both commit and both sets stay. An application whose updates arrive out of order compares a version on that row.

**The chat UI** follows the Perplexity / ChatGPT pattern:
- **Text:** text parts separated only by citations are joined into one Markdown source and parsed once, so a citation never changes how the text reads. The copy button and the export use the same join.
- **Marker positions:** each marker is placed on the parsed text at its offset, which the renderer computes from the part order and nothing stores:
  - in a paragraph, heading, list item or table cell: exactly there;
  - inside a code span, link or image: directly after it;
  - inside a code block or raw HTML: directly after the block;
  - between two blocks: at the end of the one before.
- **Markers:** numbered superscripts (`chat-citation`) sit where each citation is. The accessible name is the number, the source's label and the place as the list words it.
- **Opening a source:** a citation opens `lines.url`, else `pages.url`, else `source.url`, in a new tab. The link-address rule draws an unsafe scheme as plain text.
- **Opening an upload:** it downloads as `chat-attachment` does, credential included, except a citation with `pages`, which opens a tab at the page. The tab is opened in the click itself, then the file is fetched, and bytes that are a PDF are shown there, always typed `application/pdf` and never by what the server or sender says, since the tab has the chat's own origin. Its `opener` is cleared. Where the browser shows no PDFs, refuses the tab, or the bytes are something else, the file downloads; a failed fetch closes the tab and shows its error where a failed download's does.
- **Sources list:** the existing `chat-sources` list under the reply holds one `chat-source` per source, numbered by the list itself, showing its label as the link to `source.url`. Under it stands each distinct place once (`chat-source-location`), then its `chat-source-quote`s with line breaks kept. A place is worded by its pages when it has any, then by its lines where `lines.url` opens them: "pages 4–5", "lines 12–18", "page 4, lines 120–124". A place with neither, as in a Word file, shows its quote alone, since nobody can find line 212 in one. A `recognized` quote is marked "text read from an image" (`chatSourceRecognized`). A quote with no place stands alone, each distinct one once.
- **Numbering:** per reply, by first citation, one number per `source.url`, never renumbered while streaming; two markers with one number may open different lines.
- **Export:** the transcript export and `chat.copyTranscript` write ` ([label](address))` where the page places each marker, ` ([label, lines 12–18](address))` or ` ([label, pages 4–5](address))`, by the same wording. An upload's address names no page, since it downloads. Every address, media included, is the one the page links, made absolute against the page's origin; one the page would not link, or that does not parse as a URL, is written as its label alone. A message's own copy button writes no citations.
- **Themes:** the default and Radix themes style `chat-citation` and `chat-source-location`. An application hides or restyles a part from its stylesheet.

## Examples

### A chat that cites the web and its own documents

`examples/chat-with-sources/telo.yaml`. The handbook ships as `documents/handbook.md`; a page at `/handbook` shows it with an anchor per line. It is indexed at boot in chunks of 20 lines. The model searches it for where to look, reads those lines and cites them. A reply also cites web pages, and PDF and Word files a person uploads, scans included.

```yaml
kind: Telo.Application
metadata:
  name: ChatWithSources
  version: 1.0.0
  purpose: example
  categories: [AI, UI]
  description: |
    Ask a question and get an answer that shows where it came from: numbered
    markers in the reply open the web page, the exact line of the company
    handbook or the file you uploaded, and a sources list under each reply quotes
    the lines used.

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
  Html: ../../modules/html
  PDF: ../../modules/pdf
  Docx: ../../modules/docx
  Tesseract: ../../modules/tesseract
  Embedding: ../../modules/embedding
  VectorStoreMemory: ../../modules/vector-store-memory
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
  # 20 lines per entry, embedded with where they stand.
  - name: indexHandbook
    invoke:
      kind: Telo.Sequence
      steps:
        - { name: read, invoke: !ref handbookLines }
        - name: chunks
          value: !cel >-
            range((size(steps.read.result.lines) + 19) / 20).map(i, {
              'from': i * 20 + 1, 'to': min([i * 20 + 20, size(steps.read.result.lines)]),
              'text': slice(steps.read.result.lines, i * 20, min([i * 20 + 20, size(steps.read.result.lines)])).join('\n')})
            .filter(c, trim(c.text) != '')
        - name: embedded
          invoke: { kind: Embedding.Passage, model: !ref embedder }
          inputs: { input: !cel "steps.chunks.result.map(c, c.text)" }
        - name: stored
          invoke: { kind: VectorStoreMemory.Record, store: !ref handbook }
          inputs:
            items: !cel >-
              enumerate(steps.chunks.result).map(c, {
                'id': 'line-' + string(c.value.from), 'vector': steps.embedded.result.embeddings[c.index],
                'metadata': {'from_line': c.value.from, 'to_line': c.value.to, 'text': c.value.text}})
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
---
kind: Telo.Sequence
metadata: { name: handbookLines }
outputType:
  kind: Telo.JsonSchema
  schema: { type: object, required: [lines], properties: { lines: { type: array, items: { type: string } } } }
steps:
  - { name: text, value: !include-text ./documents/handbook.md }
outputs: { lines: !cel "steps.text.result.split('\\n')" }
---
# The handbook with an anchor per line, which is where a citation opens.
kind: Http.Api
metadata: { name: handbookPage }
routes:
  - request: { path: /, method: GET }
    handler: !ref handbookLines
    returns:
      - status: 200
        content:
          text/html:
            body: !cel >-
              '<!doctype html><meta charset="utf-8"><title>Employee handbook</title><style>:target{background:#ffeb99}</style><pre>'
                + enumerate(result.lines).map(l, '<span id="L' + string(l.index + 1) + '">' + Html.escape(l.value) + '</span>').join('\n') + '</pre>'
---
# The handbook is searched with the model it was indexed with.
kind: OpenAI.EmbeddingModel
metadata: { name: embedder }
model: text-embedding-3-small
request:
  kind: HttpClient.Request
  client:
    kind: OpenAI.Client
    baseUrl: !cel "variables.openaiUrl"
    credential: { kind: HttpClient.BearerToken, token: !cel "secrets.openaiApiKey" }
---
kind: VectorStoreMemory.Store
metadata: { name: handbook }
metric: cosine
dimensions: 1536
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
            description: >-
              Finds where the handbook speaks of something. A hit only shows where to look and cannot be cited: read its lines with read_handbook before you answer.
            parameters:
              type: object
              additionalProperties: false
              required: [query]
              properties: { query: { type: string, description: "What to look for." } }
            tool:
              kind: Telo.Sequence
              inputType: { kind: Telo.JsonSchema, schema: { type: object, required: [query], properties: { query: { type: string } } } }
              steps:
                - name: embedded
                  invoke: { kind: Embedding.Query, model: !ref embedder }
                  inputs: { input: !cel "inputs.query" }
                - name: nearest
                  invoke: { kind: VectorStoreMemory.Match, store: !ref handbook, topK: 5 }
                  inputs: { vector: !cel "steps.embedded.result.embeddings[0]" }
              outputs: { hits: !cel "steps.nearest.result.matches.map(m, m.metadata)" }
            inputs: { query: !cel "arguments.query" }
            # No source, so a hit is never cited.
            result: !cel "result.hits"
          - name: read_handbook
            description: Reads lines of the handbook, both ends included, at most 200 at a time. Cite the lines you rely on.
            parameters:
              type: object
              additionalProperties: false
              required: [from_line, to_line]
              properties: { from_line: { type: integer, minimum: 1 }, to_line: { type: integer, minimum: 1 } }
            tool:
              kind: Telo.Sequence
              inputType: { kind: Telo.JsonSchema, schema: { type: object, required: [from, to], properties: { from: { type: integer }, to: { type: integer } } } }
              outputType:
                kind: Telo.JsonSchema
                schema:
                  type: object
                  additionalProperties: false
                  required: [text, from, total]
                  properties: { text: { type: string }, from: { type: integer }, total: { type: integer } }
              steps:
                - { name: read, invoke: !ref handbookLines }
                - name: last
                  value: !cel "min([inputs.to, inputs.from + 199, size(steps.read.result.lines)])"
              outputs:
                text: !cel >-
                  inputs.from > steps.last.result ? '' : slice(steps.read.result.lines, inputs.from - 1, steps.last.result).join('\n')
                from: !cel "inputs.from"
                total: !cel "size(steps.read.result.lines)"
            inputs: { from: !cel "int(arguments.from_line)", to: !cel "int(arguments.to_line)" }
            result: !cel >-
              [{'type': 'text', 'text': result.text,
                'source': {'url': '/handbook', 'title': 'Employee handbook'},
                'lines': {'start': result.from, 'urlTemplate': '/handbook#L{line}'}}].filter(p, trim(p.text) != '')
              + [{'type': 'text', 'text': 'The handbook has ' + string(result.total) + ' lines.'}]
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
store: { kind: AiConversationSql.Store, connection: !ref db }
journal: !ref journal
blobs: { kind: BlobFs.Store, root: !cel "variables.stateDir.joinPath('attachments')" }
detector: { kind: MediaType.Detector }
attachments:
  maxBytes: 10485760
  maxPerMessage: 4
  pendingRetention: 24h
  maxTextBytes: 200000
  textExtractions:
    - { mediaTypes: [application/pdf], extract: { kind: PDF.Text, recognizer: !ref ocr } }
    - mediaTypes: [application/vnd.openxmlformats-officedocument.wordprocessingml.document]
      extract: { kind: Docx.Text, recognizer: !ref ocr }
---
# Reads the text on scans. English is bundled; another language is one import.
kind: Tesseract.Recognizer
metadata: { name: ocr }
languages: [!ref Tesseract.eng]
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
  - { path: /handbook, mount: !ref handbookPage }
  - path: /
    mount:
      kind: UiReact.App
      title: Ask the handbook
      theme: !ref UiReact.defaultTheme
      router:
        kind: Ui.PageRouter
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
                  placeholder: Ask about leave, expenses or anything on the web — or drop a PDF or Word file
                  starters:
                    - How many days of parental leave do I get?
                    - What changed in the EU AI Act this year?
                    - { prompt: Does the attached contract match the handbook's notice period?, onChoose: fill }
---
kind: Telo.OpenUrl
metadata: { name: openChat }
```

An application that wants the markers as small chips and no quotes says so in a stylesheet listed under `UiReact.App`'s `stylesheets:`:

```css
[data-telo-part="chat-citation"] { padding-inline: var(--telo-space-xs); border: 1px solid var(--telo-color-border); border-radius: var(--telo-radius-md); }
[data-telo-part="chat-source-quote"] { display: none; }
```

### A reply read back

Reading the conversation after a reply that cited the handbook twice and a web page once (`GET /api/chat/conversations/c1/entries`, the assistant entry's `parts`):

```json
[
  { "type": "text", "text": "Parental leave is 20 weeks" },
  { "type": "citation", "source": { "url": "/handbook", "title": "Employee handbook" }, "lines": { "start": 3, "end": 3, "url": "/handbook#L3" }, "quote": "Employees receive 20 weeks of paid parental leave." },
  { "type": "text", "text": ", above the EU minimum of four months" },
  { "type": "citation", "source": { "url": "https://eur-lex.europa.eu/eli/dir/2019/1158/oj", "title": "Directive (EU) 2019/1158" }, "quote": "Member States shall ensure that each worker has an individual right to parental leave of four months." },
  { "type": "text", "text": ", and can be split into two blocks" },
  { "type": "citation", "source": { "url": "/handbook", "title": "Employee handbook" }, "lines": { "start": 4, "end": 4, "url": "/handbook#L4" }, "quote": "Leave may be taken in up to two blocks." },
  { "type": "text", "text": "." }
]
```

The chat draws one paragraph with markers 1, 2, 1 and a two-entry list; entry 1 opens the handbook and shows "line 3" and "line 4", each a link with its quote. The first marker opens line 3, the third line 4. A citation of an uploaded contract reads `"source": { "url": "conversations/c1/attachments/att_7", "title": "contract.pdf" }, "lines": { "start": 3, "end": 3, "recognized": true }, "pages": { "start": 2, "end": 2 }`. Before, the same part was `{ "type": "citation", "url": "/handbook", "title": "Employee handbook" }`, and nothing produced it.

### The exported transcript

The reply above with one more claim, cited to an uploaded contract, exported from the page at `https://hr.acme.example`. The reply's tool-call blocks, which this plan does not change, come before its text and are left out here. Before, with the parts in today's flat shape:

```markdown
## Assistant

Parental leave is 20 weeks

[handbook](/handbook)

, above the EU minimum of four months

[oj](https://eur-lex.europa.eu/eli/dir/2019/1158/oj)

, and can be split into two blocks

[handbook](/handbook)

. Your contract grants 16 weeks

[att_7](/api/chat/conversations/c1/attachments/att_7)

.
```

After:

```markdown
## Assistant

Parental leave is 20 weeks ([Employee handbook, line 3](https://hr.acme.example/handbook#L3)), above the EU minimum of four months ([Directive (EU) 2019/1158](https://eur-lex.europa.eu/eli/dir/2019/1158/oj)), and can be split into two blocks ([Employee handbook, line 4](https://hr.acme.example/handbook#L4)). Your contract grants 16 weeks ([contract.pdf, page 2](https://hr.acme.example/api/chat/conversations/c1/attachments/att_7)).
```

### What each provider is sent, and what comes back

One question, answered by a search and a reading, here over a handbook of five lines. **OpenAI** (`POST /chat/completions`), the request after the reading:

```json
{
  "model": "gpt-5.5",
  "stream": true,
  "tools": [
    { "type": "function", "function": { "name": "search_handbook", "description": "Finds where the handbook speaks of something. A hit only shows where to look and cannot be cited: read its lines with read_handbook before you answer.", "parameters": {"type": "object", "additionalProperties": false, "required": ["query"], "properties": {"query": {"type": "string", "description": "What to look for."}}} } },
    { "type": "function", "function": { "name": "read_handbook", "description": "Reads lines of the handbook, both ends included, at most 200 at a time. Cite the lines you rely on.", "parameters": {"type": "object", "additionalProperties": false, "required": ["from_line", "to_line"], "properties": {"from_line": {"type": "integer", "minimum": 1}, "to_line": {"type": "integer", "minimum": 1}}} } }
  ],
  "messages": [
    { "role": "system", "content": "Answer from the handbook.\n\nSome content starts with a label such as [src1], its title, its address and its page, and may have numbered lines such as [L12]. In your answer, right after each statement that content supports, write its label. Where its lines are numbered, add the lines the statement rests on, as [src1:L12] or [src1:L12-L18], one label for each range. Never write a label or a line you were not given, never write one in a tool's arguments, and leave the line numbers out when you quote." },
    { "role": "user", "content": "How long is parental leave, and can I split it?" },
    { "role": "assistant", "content": null, "tool_calls": [{ "id": "call_1", "type": "function", "function": { "name": "search_handbook", "arguments": "{\"query\": \"parental leave\"}" } }] },
    { "role": "tool", "tool_call_id": "call_1", "content": "[{\"from_line\": 1, \"to_line\": 5, \"text\": \"# Employee handbook\\n## Parental leave\\nEmployees receive 20 weeks of paid parental leave.\\nLeave may be taken in up to two blocks.\\nLeave requests are approved by your manager.\"}]" },
    { "role": "assistant", "content": null, "tool_calls": [{ "id": "call_2", "type": "function", "function": { "name": "read_handbook", "arguments": "{\"from_line\": 1, \"to_line\": 5}" } }] },
    { "role": "tool", "tool_call_id": "call_2", "content": [{ "type": "text", "text": "[src1] Employee handbook (/handbook)\n[L1] # Employee handbook\n[L2] ## Parental leave\n[L3] Employees receive 20 weeks of paid parental leave.\n[L4] Leave may be taken in up to two blocks.\n[L5] Leave requests are approved by your manager." }, { "type": "text", "text": "The handbook has 5 lines." }] }
  ]
}
```

`OpenAI.ResponsesModelStream` sends the same labelled text in its own shape, and reads markers back alike:

```json
{ "type": "function_call_output", "call_id": "call_2", "output": "[src1] Employee handbook (/handbook)\n[L1] # Employee handbook\n[L2] ## Parental leave\n[L3] Employees receive 20 weeks of paid parental leave.\n[L4] Leave may be taken in up to two blocks.\n[L5] Leave requests are approved by your manager.\nThe handbook has 5 lines." }
```

The reply streams `It is 20 weeks, in up to two blocks[src1:L3-L4], see also [src9].` and is recorded with the unknown marker left as text:

```json
[
  { "type": "text", "text": "It is 20 weeks, in up to two blocks" },
  { "type": "citation", "source": { "url": "/handbook", "title": "Employee handbook" }, "lines": { "start": 3, "end": 4, "url": "/handbook#L3" }, "quote": "Employees receive 20 weeks of paid parental leave.\nLeave may be taken in up to two blocks." },
  { "type": "text", "text": ", see also [src9]." }
]
```

A claim resting on one line is marked `[src1:L5]`, recorded with `"lines": { "start": 5, "end": 5, "url": "/handbook#L5" }`. In the next turn's request the same reply is `It is 20 weeks, in up to two blocks[src1:L3-L4], see also [src9].` again.

**Anthropic** (`POST /messages`), the same request:

```json
{
  "model": "claude-sonnet-5-5",
  "max_tokens": 4096,
  "stream": true,
  "tools": [
    { "name": "search_handbook", "description": "Finds where the handbook speaks of something. A hit only shows where to look and cannot be cited: read its lines with read_handbook before you answer.", "input_schema": {"type": "object", "additionalProperties": false, "required": ["query"], "properties": {"query": {"type": "string", "description": "What to look for."}}} },
    { "name": "read_handbook", "description": "Reads lines of the handbook, both ends included, at most 200 at a time. Cite the lines you rely on.", "input_schema": {"type": "object", "additionalProperties": false, "required": ["from_line", "to_line"], "properties": {"from_line": {"type": "integer", "minimum": 1}, "to_line": {"type": "integer", "minimum": 1}}} }
  ],
  "system": "Answer from the handbook.",
  "messages": [
    { "role": "user", "content": "How long is parental leave, and can I split it?" },
    { "role": "assistant", "content": [{ "type": "tool_use", "id": "toolu_1", "name": "search_handbook", "input": { "query": "parental leave" } }] },
    { "role": "user", "content": [{ "type": "tool_result", "tool_use_id": "toolu_1", "content": "[{\"from_line\": 1, \"to_line\": 5, \"text\": \"# Employee handbook\\n## Parental leave\\nEmployees receive 20 weeks of paid parental leave.\\nLeave may be taken in up to two blocks.\\nLeave requests are approved by your manager.\"}]" }] },
    { "role": "assistant", "content": [{ "type": "tool_use", "id": "toolu_2", "name": "read_handbook", "input": { "from_line": 1, "to_line": 5 } }] },
    { "role": "user", "content": [{ "type": "tool_result", "tool_use_id": "toolu_2", "content": [
      { "type": "search_result", "source": "/handbook", "title": "Employee handbook", "content": [{ "type": "text", "text": "[L1] # Employee handbook\n" }, { "type": "text", "text": "[L2] ## Parental leave\n" }, { "type": "text", "text": "[L3] Employees receive 20 weeks of paid parental leave.\n" }, { "type": "text", "text": "[L4] Leave may be taken in up to two blocks.\n" }, { "type": "text", "text": "[L5] Leave requests are approved by your manager." }], "citations": { "enabled": true } },
      { "type": "search_result", "source": "toolu_2", "title": "read_handbook", "content": [{ "type": "text", "text": "The handbook has 5 lines." }], "citations": { "enabled": true } }
    ] }] }
  ]
}
```

The reply's text block carries the citation below, recorded as its text followed by the same citation part as above; the next turn's request leaves it out.

```json
{ "type": "search_result_location", "search_result_index": 0, "source": "/handbook", "title": "Employee handbook", "cited_text": "[L3] Employees receive 20 weeks of paid parental leave.\n[L4] Leave may be taken in up to two blocks.\n", "start_block_index": 2, "end_block_index": 4 }
```

With `maxToolResultBytes: 60` the reading would be cut after line 2, keep its source and lines, and end with a notice sent in the same form, since Anthropic refuses a mixed result:

```json
{ "type": "tool_result", "tool_use_id": "toolu_2", "content": [
  { "type": "search_result", "source": "/handbook", "title": "Employee handbook", "content": [{ "type": "text", "text": "[L1] # Employee handbook\n" }, { "type": "text", "text": "[L2] ## Parental leave" }], "citations": { "enabled": true } },
  { "type": "search_result", "source": "toolu_2", "title": "read_handbook", "content": [{ "type": "text", "text": "[truncated: 161 of 198 bytes cut; a tool result passes at most 60 bytes to the model]" }], "citations": { "enabled": true } }
] }
```

### A cited upload

A person uploads `contract.pdf`, whose first page is typed and second scanned, and asks "What is my notice period?". The user message **OpenAI** is sent:

```json
{
  "role": "user",
  "content": [
    { "type": "text", "text": "What is my notice period?" },
    { "type": "text", "text": "[src1] contract.pdf, page 1\n[L1] Employment contract\n[L2] The salary is EUR 4,000 a month." },
    { "type": "text", "text": "Line 3 was recognized from an image (confidence 0.71) and may hold misread characters." },
    { "type": "text", "text": "[src1] contract.pdf, page 2\n[L3] Either party may terminate with three months' notice." }
  ]
}
```

**Anthropic** is sent the same lines:

```json
{
  "role": "user",
  "content": [
    { "type": "text", "text": "What is my notice period?" },
    { "type": "search_result", "source": "attachment:att_7", "title": "contract.pdf, page 1", "content": [{ "type": "text", "text": "[L1] Employment contract\n" }, { "type": "text", "text": "[L2] The salary is EUR 4,000 a month." }], "citations": { "enabled": true } },
    { "type": "text", "text": "Line 3 was recognized from an image (confidence 0.71) and may hold misread characters." },
    { "type": "search_result", "source": "attachment:att_7", "title": "contract.pdf, page 2", "content": [{ "type": "text", "text": "[L3] Either party may terminate with three months' notice." }], "citations": { "enabled": true } }
  ]
}
```

On both, the client reads the citation below. The list shows "page 2", the quote and "text read from an image"; its link opens the file at page 2 in a new tab:

```json
{ "type": "citation", "source": { "url": "conversations/c1/attachments/att_7", "title": "contract.pdf" }, "lines": { "start": 3, "end": 3, "recognized": true }, "pages": { "start": 2, "end": 2 }, "quote": "Either party may terminate with three months' notice." }
```

A password-protected upload is told to the model as `contract.pdf could not be read: the document is password-protected.`, and the conversation goes on. Before, a Word file was refused at upload with `ERR_INPUT_INVALID` at `/body/file`.

A chat without `textExtractions` whose model accepts PDF sends the file itself. The user message **Anthropic** is sent (the file's bytes shortened here to its first nine):

```json
{
  "role": "user",
  "content": [
    { "type": "text", "text": "What is my notice period?" },
    { "type": "document", "source": { "type": "base64", "media_type": "application/pdf", "data": "JVBERi0xLjcK" }, "title": "contract.pdf", "citations": { "enabled": true } }
  ]
}
```

The reply's citation locates the passage in the document:

```json
{ "type": "page_location", "document_index": 0, "document_title": "contract.pdf", "start_page_number": 4, "end_page_number": 5, "cited_text": "Either party may terminate with three months' notice." }
```

The user message **OpenAI** is sent:

```json
{
  "role": "user",
  "content": [
    { "type": "text", "text": "What is my notice period?" },
    { "type": "text", "text": "[src1] contract.pdf" },
    { "type": "file", "file": { "filename": "contract.pdf", "file_data": "data:application/pdf;base64,JVBERi0xLjcK" } }
  ]
}
```

On Anthropic the client reads the citation below, whose link opens page 4. On OpenAI it has neither `pages` nor `quote`, and downloads the file:

```json
{ "type": "citation", "source": { "url": "conversations/c1/attachments/att_7", "title": "contract.pdf" }, "pages": { "start": 4, "end": 4 }, "quote": "Either party may terminate with three months' notice." }
```

### An application's own PDF, cited by page

One question about a lease the application publishes at `https://acme.example/files/lease.pdf`. The reading tool returns one part per page, and the citation opens the PDF at the page:

```yaml
kind: Telo.Application
metadata: { name: AskLease }
imports:
  Anthropic: ../../modules/anthropic
  HttpClient: ../../modules/http-client
  PDF: ../../modules/pdf
  Console: ../../modules/console
secrets: { anthropicApiKey: { env: ANTHROPIC_API_KEY, type: string } }
targets:
  - name: ask
    invoke:
      kind: Telo.Sequence
      steps:
        - name: answer
          invoke:
            kind: Anthropic.Agent
            system: Answer from the lease and cite the lines you rely on.
            model:
              kind: Anthropic.MessagesModel
              model: claude-sonnet-5-5
              maxTokens: 2048
              request:
                kind: HttpClient.Request
                client:
                  kind: Anthropic.Client
                  baseUrl: https://api.anthropic.com/v1
                  credential: { kind: HttpClient.ApiKeyHeader, header: x-api-key, key: !cel "secrets.anthropicApiKey" }
            toolProviders:
              - provider:
                  kind: Anthropic.Tools
                  tools:
                    - name: read_lease
                      description: Reads pages of the lease, both ends included, at most 20 at a time. Cite the lines you rely on.
                      parameters:
                        type: object
                        additionalProperties: false
                        required: [from_page, to_page]
                        properties: { from_page: { type: integer, minimum: 1 }, to_page: { type: integer, minimum: 1 } }
                      tool:
                        kind: Telo.Sequence
                        inputType: { kind: Telo.JsonSchema, schema: { type: object, required: [from, to], properties: { from: { type: integer }, to: { type: integer } } } }
                        outputType:
                          kind: Telo.JsonSchema
                          schema:
                            type: object
                            additionalProperties: false
                            required: [parts]
                            properties:
                              parts:
                                type: array
                                items:
                                  type: object
                                  additionalProperties: false
                                  required: [text, page, start]
                                  properties: { text: { type: string }, page: { type: integer }, start: { type: integer } }
                        steps:
                          - name: read
                            invoke: { kind: PDF.Text }
                            inputs: { data: !include-bytes ./documents/lease.pdf }
                        outputs:
                          # A part starts where the lines of those before it end.
                          parts: !cel >-
                            enumerate(steps.read.result.segments).map(s, {
                              'text': s.value.text, 'page': s.value.page,
                              'start': 1 + int(sum(slice(steps.read.result.segments, 0, s.index).map(p, size(p.text.split('\n')))))})
                            .filter(p, p.page >= inputs.from && p.page <= min([inputs.to, inputs.from + 19]))
                      inputs: { from: !cel "int(arguments.from_page)", to: !cel "int(arguments.to_page)" }
                      result: !cel >-
                        result.parts.map(p, {'type': 'text', 'text': p.text,
                          'source': {'url': 'https://acme.example/files/lease.pdf', 'title': 'Lease'},
                          'lines': {'start': p.start, 'page': p.page, 'urlTemplate': 'https://acme.example/files/lease.pdf#page={page}'}})
          inputs: { prompt: How can the lease be ended early? }
        - name: print
          invoke: { kind: Console.WriteLine }
          inputs: { output: !cel "json(steps.answer.result.messages)" }
```

The last message holds the citation, worded "page 4" in a chat:

```json
{ "type": "citation", "source": { "url": "https://acme.example/files/lease.pdf", "title": "Lease" }, "lines": { "start": 41, "end": 42 }, "pages": { "start": 4, "end": 4, "url": "https://acme.example/files/lease.pdf#page=4" }, "quote": "Either party may terminate this lease\nby giving three months' notice." }
```

On a codec provider a statement running over the page break is one citation with `"pages": { "start": 4, "end": 5, "url": "https://acme.example/files/lease.pdf#page=4" }`, worded "pages 4–5". A `urlTemplate` with neither placeholder fails the call:

```
Error: tool 'read_lease' result at '/0/lines/urlTemplate' must hold {line} or {page}
```

### A malformed source

With `web_search`'s `result:` writing `'source': {'uri': r.url, 'title': r.title}`, which `telo check` does not see, the call fails and the model reads:

```
Error: tool 'web_search' result at '/0/source/url' is required: a source is { url, title }
```

The card in the chat reads "Failed"; under `onToolError: throw` the run fails. Before, the whole answer was written as JSON and nothing was citable. `lines` without its `start` fails alike:

```
Error: tool 'read_handbook' result at '/0/lines/start' is required: lines are { start, page?, recognized?, urlTemplate? }
```

### Refusals at check

With `read_handbook`'s `result:` reading `result.txt`:

```
$ telo check ./examples/chat-with-sources/telo.yaml

telo.yaml:237:21  error  Chat.Conversation/conversation:
  CEL at 'agent.toolProviders[0].provider.tools[2].result':
  'result.txt' is not defined
  (available: text, from, total)
  CEL_UNKNOWN_FIELD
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

`lines` without a `source`, or on a `file`, is refused alike. With the part in the `user` message reading `{ type: text, text: Employees receive 20 weeks of paid parental leave., lines: { start: 3 } }`:

```
$ telo check ./leave-answer.yaml

leave-answer.yaml:25:15  error  /messages/0/content/0/source is required
  CONTRACT_INPUTS_MISMATCH
```

The sourced part in the `user` message passes; `Ai.TextStream` or an agent also yields its citations. A list built by an expression is refused at the call with `ERR_INPUT_INVALID`.

### Replacing a document's passages

An application whose pages are saved through `PUT /api/pages/{slug}`. It cuts the text into overlapping windows, embeds them on a self-hosted server that takes 32 texts per request, and replaces the page's vectors in one transaction. Before, a page longer than 32 windows needed a hand-written loop around `Embedding.Passage`, or the server refused the request.

```yaml
kind: Telo.Application
metadata: { name: HandbookIndex }
imports:
  Http: ../../modules/http-server
  HttpClient: ../../modules/http-client
  OpenAI: ../../modules/openai
  Embedding: ../../modules/embedding
  Postgres: ../../modules/postgres
  Sql: ../../modules/sql
  VectorStorePgvector: ../../modules/vector-store-pgvector
targets: [!ref schema, !ref server]
ports: { http: { env: PORT, protocol: http, default: 8080 } }
needs: { database: { kind: Postgres.DatabaseAccess, features: [pgvector] } }
variables:
  embeddingUrl: { env: EMBEDDING_URL, type: string, default: "http://127.0.0.1:8090/v1" }
secrets: { embeddingKey: { env: EMBEDDING_KEY, type: string } }
---
kind: Postgres.Connection
metadata: { name: db }
access: !ref database
---
kind: Postgres.Schema
metadata: { name: schema }
connection: !ref db
schema: handbook
tables:
  - kind: Postgres.Table
    table: page
    columns:
      url: { type: text, primaryKey: true }
      title: { type: text, nullable: false }
---
kind: VectorStorePgvector.Store
metadata: { name: passages }
connection: !ref db
table: page_passage
metric: cosine
dimensions: 1024
---
kind: Http.Api
metadata: { name: pagesApi }
routes:
  - request:
      method: PUT
      path: /pages/{slug}
      schema:
        params: { type: object, required: [slug], properties: { slug: { type: string } } }
        body: { type: object, required: [title, text], properties: { title: { type: string }, text: { type: string } } }
    inputs:
      url: !interpolate "/pages/${{ request.params.slug }}"
      title: !cel "request.body.title"
      text: !cel "request.body.text"
    handler:
      kind: Telo.Sequence
      inputType:
        kind: Telo.JsonSchema
        schema: { type: object, required: [url, title, text], properties: { url: { type: string }, title: { type: string }, text: { type: string } } }
      steps:
        # 1200 characters every 1000, so a statement at a cut is whole in one of the two.
        - name: windows
          value: !cel >-
            range((size(inputs.text) + 999) / 1000)
              .map(i, inputs.text.substring(i * 1000, min([i * 1000 + 1200, size(inputs.text)])))
              .filter(w, trim(w) != '')
        - { name: vectors, value: !cel "[]" }
        - name: some
          if: !cel "size(steps.windows.result) > 0"
          then:
            - name: embedded
              invoke:
                kind: Embedding.Passage
                model:
                  kind: OpenAI.EmbeddingModel
                  model: bge-m3
                  batchSize: 32
                  request:
                    kind: HttpClient.Request
                    client:
                      kind: OpenAI.Client
                      baseUrl: !cel "variables.embeddingUrl"
                      credential: { kind: HttpClient.BearerToken, token: !cel "secrets.embeddingKey" }
              inputs: { input: !cel "steps.windows.result" }
            - name: vectors
              value: !cel "steps.embedded.result.embeddings"
        - name: replaced
          invoke:
            kind: Sql.Transaction
            connection: !ref db
            steps:
              kind: Telo.Sequence
              inputType:
                kind: Telo.JsonSchema
                schema:
                  type: object
                  required: [url, title, windows, vectors]
                  properties:
                    url: { type: string }
                    title: { type: string }
                    windows: { type: array, items: { type: string } }
                    vectors: { type: array, items: { type: array, items: { type: number } } }
              steps:
                # First, so a second save of this page waits for this one.
                - name: page
                  invoke: { kind: Sql.Command, connection: !ref db }
                  inputs:
                    sql: !sql >-
                      INSERT INTO handbook.page (url, title) VALUES (${{ inputs.url }}, ${{ inputs.title }})
                      ON CONFLICT (url) DO UPDATE SET title = excluded.title
                - name: removed
                  invoke: { kind: VectorStorePgvector.Removal, store: !ref passages }
                  inputs: { metadataFilter: { url: !cel "inputs.url" } }
                - name: some
                  if: !cel "size(inputs.windows) > 0"
                  then:
                    - name: recorded
                      invoke: { kind: VectorStorePgvector.Record, store: !ref passages }
                      inputs:
                        items: !cel >-
                          enumerate(inputs.windows).map(w, {
                            'id': inputs.url + '#' + string(w.index),
                            'vector': inputs.vectors[w.index],
                            'metadata': {'url': inputs.url, 'title': inputs.title, 'text': w.value}})
            inputs:
              url: !cel "inputs.url"
              title: !cel "inputs.title"
              windows: !cel "inputs.windows"
              vectors: !cel "inputs.vectors"
          inputs:
            url: !cel "inputs.url"
            title: !cel "inputs.title"
            windows: !cel "steps.windows.result"
            vectors: !cel "steps.vectors.result"
      outputs: { passages: !cel "size(steps.windows.result)" }
    returns:
      - status: 200
        content: { application/json: { body: { passages: !cel "result.passages" } } }
---
kind: Http.Server
metadata: { name: server }
listen: { port: !cel "ports.http" }
mounts: [{ path: /api, mount: !ref pagesApi }]
```

A 70,000-character page is 70 windows, sent as three embedding requests of 32, 32 and 6:

```
PUT /api/pages/travel-policy   (70,000 characters)
200 {"passages":70}

PUT /api/pages/travel-policy   {"title":"Travel policy","text":"Book trains through the portal."}
200 {"passages":1}             # the 70 old passages are gone in the same commit
```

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
- **A source is a part of the contract, not a Markdown link the model writes.** A link works with any model, survives a reload and can open one line, so an application that needs nothing more keeps it, and the `ai` docs describe it with when to prefer it. It loses as the only way: the model copies every address, Anthropic's verbatim quotes stay discarded, and an uploaded file has no address to write.
- **The model cites lines; Telo copies them.** Rejected: one sourced part per line, which repeats title and address up to hundreds of times and splits lines 12–18 into seven citations; a quote the model writes and Telo verifies, which pays for every quoted word and is lost over one changed character.
- **A line's address is a template beside the source, not a placeholder in `source.url`**, whose own address would then no longer open. Small parts with fixed addresses would fix the ranges in advance.
- **Anthropic is sent line numbers too.** A note giving a reading's first and last line says nothing of its middle, so the model would count to find what to re-read.
- **A range has its own text.** Two quotes from one document cannot be told apart without it, and bare numbers could mean pages.
- **An upload is read on the first turn that carries it.** Rejected:
  - at upload: minutes of recognition inside one HTTP request meet proxy time limits, and files nobody sends are read too;
  - as a tool: it would need the conversation and its owner to check the file, and the model could skip it;
  - through `Ai.ContentResolver`: it resolves on every model call, so recognition would repeat each round and turn.
- **PDF and Word uploads are both text, not each provider's document block.** A Word file has no such block on Anthropic, and only text gives lines and quotes on every provider. The model then sees no charts or signatures; an author who needs them leaves PDF out of `textExtractions`.
- **A cited PDF upload opens in a tab, not in a viewer of the chat's own.** The browser's viewer already turns to a page; one in the chat would be a control to keep for the same result. Serving uploads as `application/pdf` would not do it: a new tab cannot send the chat's credential.
- **A page is said by where a part ends.** A page map inside one part would be a second way to say it, built by every author; one citation per page on every provider would cut a quoted sentence in half.
- **A line number is shown only where it opens.** In a file a person downloads, no one can find it.
- **Recognized quotes are marked.** A misread "8 months" shown as a plain quotation would be believed.
- **No retrieval module.** Rejected: an index-and-search pair over an embedding model and a vector store. Both real applications built on these modules embed text that differs from what they store, filter their searches and own their ids and text tables, and it would do none of that; widened until it did, it would repeat `Embedding` and `VectorStore` field by field. What is given up is one place pairing the model with the store, and about fifteen lines in the smallest application.
- **No text splitter.** Applications cut by their own structure, and a splitter answering bare strings loses the page or line a citation should open. CEL cuts by page, section or window; only cutting at sentence ends is given up.
- **A document is replaced in the application's transaction**, not by a store operation. Rejected:
  - an atomic replace on the store, with versions and tombstones: it repeats what `Sql.Transaction` does and keeps a second copy of a version the application's own row holds;
  - a lock-free write-then-reconcile protocol: readers see both versions for the whole write, and a crash leaves a partial one visible;
  - deterministic ids upserted and the tail pruned: in-place overwrites show mixed passages;
  - delete-then-insert outside a transaction: the document is missing for the whole write;
  - a separate record manager: a second database to run.
- **`result:` is not typed as parts.** `telo check` reads neither a `.map(...)` mapping nor an undeclared key in a map literal, so a typed union would miss the misspelt `source` it exists for, while forcing `json(...)` around every map and record list and failing `result.body` at run. Teaching the analyzer both would change verdicts for every typed slot in every module.
- **A malformed `source` is a tool error, not a failure of the run.** A CEL failure in the same mapping already is one, `Ai.RunTask` promises a failing tool is an answer, and one hit with a null title must not end a user's turn.
- **Messages are reduced by the operations, not by each provider.** A rule every provider must remember fails on the second turn for each one that forgets, in every language. Recording only text and citations instead would lose reasoning and refusals on reload.
- **A codec provider reads its own markers back.** An uncited history would teach the model to stop citing as the conversation grows.
- **`source` is refused in a system message, not ignored.** Ignoring it silently loses the citation; moving the part into a user turn changes its authority and the cached prefix.
- **The text is joined, not cited at block ends.** Providers cite mid-sentence, so moving a marker to the end of its block attaches it to the wrong claim. A placeholder put into the text would change how Markdown parses and could show up inside code.
- **A blank text part is dropped, or named when it has a source.** A search engine's blank snippet is routine output `telo check` cannot see. Refusing it would be a run-time failure every author codes around; dropping it would hide a hit whose title and address the model can use. A part holding only a separator goes with it, so a separator is written inside a text.
- **A source's address and title are taken as reported.** They are a third party's data: a format check on `url`, or a minimum length on `title`, would let one hit fail a whole search, and encoding in each `result:` is work for every author. An optional `title` would be a second spelling of the blank one engines report.
- **The codec writes titles and addresses; authors do not put them into `text`.** Written by authors, they would show twice on Anthropic and inside its quotes.
- **The instruction goes into the system message, only once there is something to cite.** Beside the first labelled part it would sit inside a tool result, where a model weighs instructions lightly; on every request it would reach applications with nothing to cite.
- **Batching belongs to the embedding model.** The request limit is the provider's, declared once on the model, instead of restated in every manifest that embeds.
- **The export writes each citation in place**, not as footnotes, reference links or a numbered list, whose labels are file-wide while numbering restarts in every reply; without quotes, since one can run to many lines.
- **A source has no media type.** Opening and downloading follow from the address; a download would break a link to a place in a document.
- **No switches for the markers or the list.** A stylesheet hides a part.
- **MCP's own resource blocks are not mapped to sources.** A `resource_link` carries no passage to cite, and a resource's `uri` is often a private scheme a reader cannot open.
- **No URL is minted.** An attachment's URL is the conversation's existing attachment route and its guard; a document's URL is the application's own route. There are no signed links.
- **Markers open the source, not the list entry.** In a chat the reader wants the source, and a list jump breaks when the list is hidden.
- **Left out:**
  - checking that a source supports the claim it is cited for;
  - hover previews;
  - searching inside an upload: the model holds its whole text, and a file over `maxTextBytes` belongs in an index of the application's own;
  - a count of pages read while an upload is being read;
  - removing a label a model writes into a tool's arguments despite the instruction;
  - citing a tool reached through `AiMcp.ToolProvider` without wrapping it;
  - passing a subagent's citations to its parent: a subagent answers with text;
  - citing the text a background task or a `textTools` call returns: both are told to the model as one text. An author who needs a search tool cited every time leaves it out of `background`.
- **Refusals and floors:**
  - **The new shapes are refused in both halves** by their schemas: `SCHEMA_VIOLATION` / `CONTRACT_INPUTS_MISMATCH` / `ERR_INPUT_INVALID` / `ERR_OUTPUT_INVALID`.
  - **No kernel or analyzer surface changes**, so no module's `requires:` floor moves; the example's is the one `examples/chat` measures for `Telo.OpenUrl`.
- **Bookkeeping:**
  - **Docs:** `ai` (lines and how a citation quotes them; the search-then-read pair, over chunks or summaries; an own PDF read and cited by page; the Markdown-link alternative; what an assistant turn sent to a model holds; blank text is not sent; `Ai.Text` drops citations; a response format means no citations; a malformed `source` in `result:`; no `source` in a system message; background and `textTools` results are not citable), `anthropic`, `openai`, `conversation`, `ai-chat` (`textExtractions`, what is kept and removed, the cost of a long file on every turn), `ai-mcp` (the wrapping recipe), `ui` and `ui-react` chat (the export's addresses included) and styling, `embedding` (`batchSize`, cutting a document), `vector-store-pgvector` ("Replacing a document").
  - **Primer:** `docs/authoring-primer.md` replaces its `citation` part key with `source`, `lines` and `quote`, and says in one sentence that `source` on a `text` or `file` part makes it citable and `lines` on a text part citable by line. Nothing goes into the hub guides.
  - **Translations:** `chatSourceLines`, `chatSourcePages` and `chatSourceRecognized` in the fourteen `Ui.<language>Translations`.
  - **Benefits ledger:** "Cited answers", line quotes included, and "Word files and scans in the chat".
  - **Release fragments:** one `Added` per module.
  - **Example catalogue:** `examples/chat-with-sources` is listed once in `examples/examples.json`, has the five-section README whose "Try this" steps each link a test, and keeps its live test in `tests/live/`; its other tests point `ANTHROPIC_BASE_URL`, `OPENAI_BASE_URL` and `BRAVE_BASE_URL` at stand-ins.

**Settle first:** how much text in one-line blocks Anthropic takes in one request, since 400,000 bytes can be thousands of lines and no limit is documented; the default of `maxTextBytes` is a size that passes. And that a turn survives several silent minutes of recognition. And, by hand, that Chrome, Edge, Firefox and Safari, on an iPhone and an iPad too, show a fetched PDF in the opened tab at the page; one that leaves the tab empty takes the download path.

**Verify**
- **Reload:** a reply citing two sources reloads with text, citation, text, citation in streaming order, and a reasoning part survives too; a reply that is only text is recorded as a string.
- **Providers agree:** the same agent against Anthropic and against OpenAI yields citations with equal sources.
- **Replay:** a second turn replaying a cited reply reaches the Anthropic stand-in with no citation content and the OpenAI stand-in with the same `[src<n>]` the model wrote, gone when its source is no longer offered; in one agent run, a source first offered in round 1 has the same `[src<n>]` in round 3's request.
- **Any model:** a conversation whose Anthropic reply held reasoning continues on `OpenAI.ChatModel` with only the text sent; a refusal is the assistant's text in the next request; a test model kind refusing reasoning and refusal parts completes a second turn in every `ai` operation; a blank answer to `Ai.StructuredOutput` is repaired with no blank text sent.
- **Titles and addresses:** the OpenAI stand-in receives each web hit's title and address; a hit with a blank title shows its address once; an uploaded PDF sent as a file is preceded by `[src1] contract.pdf`.
- **Instruction:** in one run the system message is identical in every request after the first sourced one; an application with tools and no sourced part is sent no instruction.
- **`Ai.Text`** over a sourced part returns text holding no `[src`, on both providers.
- **Resolved content:** a sourced `file` whose scheme the resolver answers, answered as text, reaches the Anthropic stand-in as a `search_result`.
- **System message:** a literal sourced part in one is `CONTRACT_INPUTS_MISMATCH` naming `source`, and `ERR_INPUT_INVALID` when built at run, before any request is sent.
- **Cut result:** a reading cut by `maxToolResultBytes` reaches both stand-ins with its source and only whole lines, in a tool result holding only `search_result` blocks on Anthropic; a reading whose first line exceeds the limit is sent cut, without numbers, and its citation has no `lines`.
- **Markers:** `[src9]` with three sources offered stays in the text and yields no citation part; two parts with one `url` share a number.
- **Quotes:** a 40-line page with blank lines reaches the Anthropic stand-in as one `search_result` with no blank block, whose blocks join to the page's text; a citation of lines 3–4 yields a `quote` of those two lines.
- **Tool arguments:** the OpenAI stand-in receives the sentence about them, and a tool call whose arguments hold `[src1]` reaches the tool unchanged.
- **Lines:** the same reading against both stand-ins yields equal `lines` and `quote` for lines 3–4; a range over two consecutive readings quotes both; `[src1:L900]` cites the source alone; a marker split over stream chunks is read; a cited reply reaches the next OpenAI request with the same range; both stand-ins receive each line with its number, and no quote holds one; an indented first line keeps its indentation on both; a range ending in blank lines is narrowed alike on both; a quote over 2,000 characters is left out while its lines stay.
- **Pages:** a codec range over pages 4–5 gives one citation with `pages` 4–5 and the whole quote, and Anthropic one per page; a range whose last line has no page has no `pages`; `start_page_number: 4`, `end_page_number: 5` gives `pages` 4–4; both stand-ins receive the page after the label and no citation's `title` holds it.
- **Addresses:** `{page}` alone fills `pages.url`, `{line}` with or without it fills `lines.url`; a template with neither, or `{page}` without `page`, is refused at the call naming the path; `read_lease` passes `telo check`.
- **Place wording:** lines, pages, both and neither read the same in the list, the accessible name and the export.
- **Opening an upload,** in real Chromium, Firefox and WebKit: a cited PDF opens a tab holding it with `#page=2` in its address, with and without a credential; an HTML file renamed `.pdf` downloads and never opens; a refused tab downloads; a failed fetch closes the tab and shows the error.
- **Search then read:** a hit is sent with no label, and a question answered from it cites only lines read.
- **Blank text:** the example, with a fixture engine returning one snippet of `""` and one of `" "`, completes the round; the Anthropic stand-in receives both hits with their label as content and no blank block, the OpenAI stand-in one label line for each with the title once, and a citation of either has no `quote`; after a reply of only `\n\n` the next turn succeeds and that reply is not sent.
- **Joined text:** a recorded reply `A`, citation, ` `, citation, `\n`, `B` reaches the Anthropic stand-in as one text block and the OpenAI stand-in as `A[src1] [src2]\nB`.
- **Reported sources:** a hit whose url is `https://pl.wikipedia.org/wiki/Łódź (miasto)` is cited, linked on the page and one working link in the export; a hit with `title: ''` completes the round, the marker, the list, the export and the Anthropic block's title reading its URL; `title: null` and `url: ''` are failed tool results.
- **Anthropic mapping** (over HTTP against a stand-in): a sourced and an unsourced PDF are both sent with citations enabled; a tool result with a sourced and an unsourced text holds only `search_result` blocks.
- **Response format:** `Ai.StructuredOutput` over a sourced part sends no `citations` and no `[src` instruction, and returns its value.
- **Tool results:** `source: { uri }` in a `.map(...)` gives a failed result naming `/0/source/url` under `feedback`, fails the run under `throw`, and ends a background task as `failed`; `{ articles: [{ title, source: { id, name } }] }` and a GitHub-contents list and `{ type: file, path, lines: 412 }` reach the model as JSON; every `result:` in the repo passes unchanged.
- **Attachments:** `examples/chat`, unchanged, cites its PDF attachments, sends an uploaded PNG with no `source`, and the citation on the wire reads `conversations/<id>/attachments/<id>`; a marker without a page downloads the file in a chat that sends a credential.
- **Uploads as text:**
  - the same scanned PDF and the same Word file give equal `lines` and `quote` on both stand-ins;
  - a cited line of a scan shows its page and its mark, one of a Word file neither page nor number;
  - two turns on one scan call the recognizer once, and a second replica reads the kept text;
  - a protected PDF leaves the conversation usable; a busy recognizer fails the turn and sending again succeeds;
  - a file over `maxTextBytes` is cut between lines and the model is told;
  - a text-only model takes both types; a type only in `textExtractions` is offered by the upload route;
  - stopping the turn stops the recognition; after deletion and an expiry pass neither blob exists.
- **MCP:** the documented recipe yields a cited reply against a stand-in MCP server.
- **Batching:** a 3,000-passage `Embedding.Passage` call against a stand-in refusing more than 256 inputs succeeds in 12 requests, with vectors in input order.
- **Cutting:** the documented window expression over a text holding emoji reassembles to that text.
- **Replacing a document** (one `vector-store-pgvector` integration test of the documented recipe): a reader polling during a replacement never sees none or both; two overlapping replacements, of a new document too, leave one complete set; a failure midway leaves the old set.
- **Chat UI:**
  - a reply citing A, B, A shows markers 1, 2, 1 and two `chat-source` entries, in one paragraph, and a quote returned twice for A is shown once;
  - a citation in a list item and in a table cell keeps the list and the table whole, and one inside a fence is drawn after it with the code unchanged;
  - the copy button gives the cited sentence as one paragraph;
  - a citation of line 3 opens `/handbook#L3` in a new tab, scrolled to that line;
  - two ranges of one document are one entry with two range links and quotes, line breaks kept.
- **Export:** the example reply's text exports exactly as shown, after its tool-call blocks, and `chat.copyTranscript` gives the same text; a citation inside a fence is written after it; a `javascript:` source is its title without a link; an image attachment's address is absolute, a mount prefix included.
- **Themes:** the default and Radix themes pass conformance with `chat-citation` and `chat-source-location`.
- **Example:** `examples/chat-with-sources` passes `telo check` and `pnpm run check:examples`; its tests run against stand-in Anthropic, OpenAI and Brave endpoints, and its live test on Anthropic and on OpenAI asks a question and finds the fact in a citation's `quote`, once over a reading of 500 lines and once over an upload of `maxTextBytes`; neither answer's text holds `[L`.

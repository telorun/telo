---
status: done
priority: medium
depends-on: []
packages: [modules/record-stream, modules/playwright, modules/playwright-local, modules/playwright-client, modules/playwright-server, modules/playwright-mcp, modules/playwright-ai, modules/crawl, modules/crawl-ui, docs]
refinement: not-ready
---

# Playwright — replayable browser sessions, local and remote, for apps, agents and crawl

## Problem

Telo has no way to drive a real browser. Crawl fetches every page with an `Http.Client`, so a page whose content is built by JavaScript reaches the handler as an empty shell: a crawl of a single-page storefront extracts nothing. An author who needs a browser today has no kind to write, and a Telo AI agent or a standard MCP agent cannot be handed one.

What is wanted is the Playwright MCP tool set (25 tools: navigate, click, type, snapshot, screenshot, tabs, network, evaluate and so on) as Telo kinds. The same operations must run in the local app and against a remote server, a browser session must be a named thing every operation targets, a session must survive a restart of the service holding it by replaying what was done, and the same capability must be exposable as an MCP server that standard agents and Telo agents consume. Crawl must be able to render the pages that need it.

## Constraints

- There must be 2 ways of running playwright: as local invocations in local app and remote invocations via API (client module)
- playwright module must be able to preserve session of open browsers/tabs and expose session ID so that all operations would target given session.
- session should be replayable, meaning if playwright service would be restarted than all the steps taken should get replayed.

## Surface

**Added**
- Modules `playwright`, `playwright-local`, `playwright-client`, `playwright-server`, `playwright-mcp`, `playwright-ai`, each MIT with its own `LICENSE`; aliases `Playwright`, `PlaywrightLocal`, `PlaywrightClient`, `PlaywrightServer`, `PlaywrightMcp`, `PlaywrightAi`.
- `Playwright.Host` — the abstract for where browsers run; `PlaywrightLocal.Host` (in-process browsers, holds `journal`) and `PlaywrightClient.Host` (keys `client`, an `Http.Client` speaking the server's wire, and `timeout`, default `2m`).
- `PlaywrightServer.Api` — a `Telo.Mount` serving the operations over HTTP; key `allowRunCode` (default false).
- Session kinds: `OpenSession` (answers `{ session, tabs }`), `CloseSession`, `GetContent` (answers `{ tab, url, title, html, response }`, `response` being `{ url, status, headers } | null`, the main-frame response that loaded the tab's current document); `Playwright.Session`, a `Telo.Provider` declared under a scope's `with:` (or at top level) that opens a session when created, publishes `status.session` and closes it when its scope ends (key `openTimeout`, default `2m`); the named shape `Playwright.Tab` (`{ tab, url, title, selected }`); the named shape `Playwright.SessionOptions` (`viewport`, `userAgent`, `locale`, `timeZone`, `extraHeaders`, `replay`) taken by both; the operation `Playwright.RenderPage`.
- The tool kinds: `Navigate`, `NavigateBack`, `Click`, `Hover`, `Drag`, `Drop`, `TypeText`, `PressKey`, `FillForm`, `SelectOption`, `UploadFiles`, `HandleDialog`, `ResizeViewport`, `EmulateMedia`, `Evaluate`, `RunCode`, `TakeSnapshot`, `FindElements`, `TakeScreenshot`, `ListConsoleMessages`, `ListNetworkRequests`, `GetNetworkRequest`, `WaitFor`, and `ListTabs`, `OpenTab`, `CloseTab`, `SelectTab` (the four actions of `browser_tabs`). The tool-to-kind table is under Operations.
- Operation keys: `host` (slot, `Playwright.Host`); inputs `session` (`pws_` + 22 base62), `tab` (`t<n>`, defaults to the selected tab), `target`, `element`, `files` (`[{ name, mediaType, content }]`), `maxBytes`, `cursor` and `limit` (paging in; the answer's `next` is the following `cursor`, null on the last page), `timeout` (on every operation of an open session), `replay` (default true, on every journaled operation and on `OpenSession` / `Playwright.Session`); `valueType` on `Evaluate` / `RunCode` (a JSON Schema typing the result).
- `PlaywrightLocal.Host` keys: `engine` (`chromium` | `firefox` | `webkit`), `executable` (channel name or `{ path }`), `journal` (a `RecordStream.Journal`), `idleTimeout`, `absoluteLifetime`, `maxSessions`, `maxQueued`, `maxSteps`, `maxUploadBytes` (a per-session total, default 10485760), `timeout` (per operation, default `30s`), `allowedOrigins`, `blockedOrigins`. Optional needs of `playwright-local`: `browsers` (`Telo.DurableDirectory`, the browser download) and `encryptionKey` (`Telo.GeneratedSecretKey`, 32 bytes, encrypts the journal).
- Code export `@telorun/playwright` (the host method contract, `resolvePlaywrightHost`, `mintSessionId`, `sessionDigest`, the `OPERATIONS` table and the journal-and-replay engine, imported by third-party host implementers).
- `@telorun/record-stream` code export: `Journal.read` answers `version` and `silentMs`; `Journal.claimAt`, `Journal.removeAt`, `JournalWriter.resync`, `isVersionedJournal`.
- HTTP wire of `PlaywrightServer.Api` (`{digest}` is the lowercase hexadecimal SHA-256 of the session id; the id itself travels in the required header `Playwright-Session-Id`; a missing or malformed header, or one whose digest is not the path's, is 400 `ERR_INPUT_INVALID` with one issue at `/session`, before the host is asked): `PUT <mount>/sessions/{digest}` (open, body `Playwright.SessionOptions`, `replay` included; the caller mints the id; repeating it with the same options answers the same session, with other options, `replay` included, it is a conflict), `DELETE <mount>/sessions/{digest}` (close, from any replica), `POST <mount>/sessions/{digest}/<operation>` (the operation's kind name in kebab-case, e.g. `take-snapshot`; a multipart request carries the operation's arguments as a JSON part named `arguments` and one part per file, named by the `part` key a `files` entry holds in place of `content`); failures as `application/problem+json` carrying the contract code and `data`, with the statuses 404 `SESSION_NOT_FOUND`, 410 `SESSION_LOST`, 409 `SESSION_DIVERGED` / `SESSION_CONFLICT` / `SNAPSHOT_REF_STALE`, 421 `SESSION_MISDIRECTED`, 422 `SESSION_LIMIT` / `OPERATION_FAILED` / `CONTENT_TOO_LARGE`, 403 `ORIGIN_REFUSED` / `RUN_CODE_DISABLED`, 503 `HOST_OVERLOADED` / `SESSION_OVERLOADED` / `BROWSER_UNAVAILABLE` / `JOURNAL_UNAVAILABLE`; screenshots as binary bodies.
- Exported instances `PlaywrightMcp.Tools` (26 tools) and `PlaywrightMcp.UnsafeTools` (`browser_run_code_unsafe` alone) (`Mcp.Tools`); `PlaywrightAi.tools` and `PlaywrightAi.unsafeTools` (`Ai.Tools`, the latter requiring approval); each library takes the resource input `host`.
- MCP tool names equal Playwright MCP's (`browser_click`, `browser_tabs`, …) plus `browser_session_open` and `browser_content`; every tool but `browser_session_open` takes a required `session`.
- Codes: `ERR_PLAYWRIGHT_SESSION_NOT_FOUND`, `_SESSION_LOST`, `_SESSION_DIVERGED`, `_SESSION_LIMIT` (`data.limit`: `maxSteps` or `maxUploadBytes`), `_SESSION_OVERLOADED` (the session's queue is full), `_SESSION_MISDIRECTED`, `_SESSION_CONFLICT`, `_SESSION_RELEASED` (recorded in the journal by a stopping host, never raised to a caller), `_HOST_OVERLOADED`, `_SNAPSHOT_REF_STALE`, `_ORIGIN_REFUSED`, `_RUN_CODE_DISABLED`, `_BROWSER_UNAVAILABLE`, `_JOURNAL_UNAVAILABLE` (the journal store fails before a step acts, while reading it for replay or while appending its record; retryable, nothing ran), `_ENCRYPTION_KEY_MISSING`, `_OPERATION_FAILED` (the browser could not do it, it may have acted), `_CONTENT_TOO_LARGE`, `_HOST_UNREACHABLE` (no connection was made, nothing ran), `_HOST_REFUSED` (a 4xx that is no contract problem, nothing ran), `_OUTCOME_UNKNOWN` (the request may have reached the host), `_HOST_ABI_UNSUPPORTED`, `_RESPONSE_MISSING` (raised by `RenderPage` when `GetContent` answers no `response`); `ERR_CRAWL_RENDER_FAILED` with a `displayMessage`.
- Crawl: `Crawl.Site.render: { renderer, urls? }`, `Crawl.Crawler.renderers: { <key>: <renderer> }`, `Crawl.SiteDefinition.render: { renderer: <key>, urls? }` (known values from the crawler's `renderers`), `Crawl.ProposalSite.render` (a key the caller fixes, as `client`), `renderers` in the `Crawl.GetCatalog` answer.
- Telemetry: span `playwright.replay`; metrics `playwright.session.active`, `playwright.replay.duration` (histogram; attribute `playwright.replay.outcome`: `completed` | `diverged` | `failed` | `cancelled`), `playwright.replay.steps`.

**Changed**
- Crawl preview and visit read `render` when a page URL matches; `crawl-ui`'s propose route forwards `render` to the proposal.

**Removed**
- None.

## Vocabulary

None. Every term above is a module kind, a module key, a module need or a module code; no built-in kind, annotation, tag, fragment or CEL root is added or widened.

## Impact

- **Performance:** No hot path slows: a site with no `render` fetches exactly as today; a rendered page costs one unjournaled browser session and a navigation, a failed render one more plain request, and a rendered page that was redirected one more render, of its target, and only for URLs the author listed. A journaled session pays one encrypted append per state-changing step, and at most one more when no step follows it before the next heartbeat; reads and `replay: false` steps pay nothing.
- **Complexity:** Six modules; a journal-and-replay engine (detached replay, takeover of a stale or released key, a teardown pass that releases keys, encrypted records); a normative wire document held by a shared vector set; about 30 kinds, each written again as a tool entry in both bridges and held together by a drift test per bridge; two optional needs; one new crawl slot with its catalog, saved-definition and proposal keys. Four code members on record-stream's journal. Nothing is added to the kernel or analyzer.

## Solution

### Modules

`playwright` is the contract: the `Host` abstract, every operation, the shapes, every `ERR_PLAYWRIGHT_*` code and a code export `@telorun/playwright` holding the host method contract and the journal-and-replay engine. It imports only `record-stream` and names no backend. `playwright-local` holds `PlaywrightLocal.Host`, the only code that depends on playwright-core. `playwright-client` holds `PlaywrightClient.Host`. `playwright-server` holds `PlaywrightServer.Api`. `playwright-mcp` and `playwright-ai` are the two bridges, each the only module depending on the contract and one agent family, as `ai-mcp` is. `playwright-local` and `playwright-client` import `playwright` with `reexport: true`, so an author makes one import and writes `Pw.Click` under that alias. Dependencies point from every bridge to `playwright` to `record-stream`; a client-only app's bundle holds no browser engine. The polyglot seam is the wire document and its vector set: `PlaywrightClient.Host` is a Node controller today, and a controller in another language implements the wire and runs the same vectors.

### Sessions

A session is an isolated browser context with its tabs. `OpenSession` takes `Playwright.SessionOptions` and answers `{ session, tabs }`: the `OpenSession` operation or the `Playwright.Session` provider mints the id (`pws_` plus 22 base62 characters, 131 random bits), every host takes it as given and the server checks its shape. The id is a bearer capability — whoever holds it may drive the session — and the mount's `authentication:` / `authorization:` seam decides who may present one; there is no owner input and no operation listing sessions, since a list of ids would hand every capability to anyone with mount credentials. This replaces the tool's `isolatedContext`: two contexts are two sessions. Every other operation names `host` and `session`; `tab` defaults to the session's selected tab, and a tab's id is its creation ordinal (`t1`, `t2`, …), stable across replay. `replay: false` makes the session in-memory only: never journaled, so a browser crash is `ERR_PLAYWRIGHT_SESSION_LOST`.

`Playwright.Session` is how a body holds a session: a provider declared under a scope's `with:`, so the scope's teardown closes the session on success, failure and **cancellation** — a step `timeout:` or a stopped run skips `catch:` and `finally:`, so `OpenSession` plus a `finally:` close would leak the browser, its `maxSessions` slot and its journal key until `idleTimeout`. Steps read the id as `resources.<name>.status.session`. The provider closes the id it minted, treats `ERR_PLAYWRIGHT_SESSION_NOT_FOUND` as already closed, and retries a lost open response within `openTimeout`, since the open is repeat-safe. `Playwright.RenderPage` opens a session of its own with `replay: false` and closes it on success, failure and cancellation, so a crawl on a journaled host writes no journal key per page and a crawl's timeout leaks no session.

### Operations

One kind per tool. The list is closed, and Playwright MCP's own argument names are kept except where noted:

| Tool | Kind |
|---|---|
| `browser_click` | `Click` |
| `browser_close` | `CloseSession` (closes the browser and all its tabs, as the tool does) |
| `browser_console_messages` | `ListConsoleMessages` |
| `browser_drag` | `Drag` |
| `browser_drop` | `Drop` |
| `browser_emulate_media` | `EmulateMedia` |
| `browser_evaluate` | `Evaluate` |
| `browser_file_upload` | `UploadFiles` |
| `browser_fill_form` | `FillForm` |
| `browser_find` | `FindElements` |
| `browser_handle_dialog` | `HandleDialog` |
| `browser_hover` | `Hover` |
| `browser_navigate` | `Navigate` |
| `browser_navigate_back` | `NavigateBack` |
| `browser_network_request` | `GetNetworkRequest` |
| `browser_network_requests` | `ListNetworkRequests` |
| `browser_press_key` | `PressKey` |
| `browser_resize` | `ResizeViewport` |
| `browser_run_code_unsafe` | `RunCode` (`unsafeTools` only) |
| `browser_select_option` | `SelectOption` |
| `browser_snapshot` | `TakeSnapshot` |
| `browser_take_screenshot` | `TakeScreenshot` |
| `browser_type` | `TypeText` |
| `browser_wait_for` | `WaitFor` |
| `browser_tabs` (`action`: list / new / close / select) | `ListTabs` / `OpenTab` / `CloseTab` / `SelectTab` |
| `browser_session_open` (Telo's) | `OpenSession` |
| `browser_content` (Telo's) | `GetContent` |

Departures from Playwright MCP's arguments: `session` is added and required (except on `browser_session_open`); every `filename` argument is removed, values being returned instead; `isolatedContext` is removed, a session replacing it; `paths` on `browser_file_upload` and `browser_drop` becomes `files: [{ name, mediaType, content }]`, so uploads work against a remote host and none names a host path; `browser_file_upload` gains `target`; `browser_evaluate` loses `format`; `browser_tabs`' `index` becomes `tab`, the other tools acting on the selected tab; `browser_console_messages` and `browser_network_requests` gain `cursor` and `limit`. `browser_tabs` keeps its `action` argument as wire grammar and dispatches to the four kinds, since its actions take different keys. Element addressing is one input, `target`, in Playwright's selector grammar; a snapshot reference is a `target` exactly as `TakeSnapshot` and `FindElements` print it, and a human description stays `element`. The exact shapes are under Contract details; `GetContent` returns the rendered HTML bounded by `maxBytes`. `Evaluate` and `RunCode` take an optional `valueType` schema that types their `value` and is checked on return.

### Replay

With `journal:` set, a session is one key of a `RecordStream.Journal` (a durable store; the in-memory store gives replay after a browser crash within one process): the first record is the open (options, `openedAt`, the host's declared name, `engine`), each later record one state-changing step with refs already resolved to locators. The key is the SHA-256 of the session id, so a store or backup reader cannot present a live session's id; telemetry, logs and request paths name the digest, never the id; error messages do not quote it, and the debug wire redacts it from inputs and outputs. **A step's record is written before it acts**: the host resolves the step (inputs, refs to locators, origin checks, limits), appends its record, acts, and appends a `failed` outcome record when the step does not succeed; a success is recorded, as `succeeded`, only for the last step, at the next heartbeat, at a stop, or before the holder replays after a browser crash; an append that fails, whatever its outcome, is `ERR_PLAYWRIGHT_JOURNAL_UNAVAILABLE` and the step does not act, so that code guarantees nothing ran on the live browser. `replay: false` on a step keeps it out of the journal; reads are never journaled; `Evaluate` and `RunCode` are opaque and always journaled; `maxSteps` counts step records. The host replica holding the browser is the key's writer and heartbeats it. Replay re-performs a step recorded `failed`, and the last step when nothing says how it ended (the process ended while it acted, or before its success was recorded), and accepts their failure, logging a warning for the latter; any other step failing on replay is `ERR_PLAYWRIGHT_SESSION_DIVERGED`. Three residuals are documented: a step whose target vanished between resolution and action is recorded `failed`, so replay may perform it where the live call did not; and a step whose append landed but was reported failed is replayed when the process dies before its `withdrawn` record is written; and a step that succeeded less than a heartbeat interval before a crash may fail on replay without diverging. A failed-outcome append that itself fails is appended again before the next step; if the process dies first the record is the last one and its failure is accepted.

**Every record is encrypted before it is appended**, because a journaled login holds the typed password and uploaded bytes. The key comes from the optional need `encryptionKey` (answered from `TELO_HOST_SECRET_SEED`); a host with `journal:` set and no key is refused at creation with `ERR_PLAYWRIGHT_ENCRYPTION_KEY_MISSING`, naming `TELO_HOST_SECRET_SEED`. The key derives from the seed and the need's path, so every replica of a service must share the seed, and renaming the import alias rotates the key; a record that cannot be decrypted makes the session `ERR_PLAYWRIGHT_SESSION_LOST`. `maxUploadBytes` is a total over the session's journaled uploads (default 10485760; a session with no journal or opened with `replay: false`, and a `replay: false` step, are not counted), and every text and code input carries a schema `maxLength` (a longer one is `ERR_INPUT_INVALID` at dispatch); passing `maxUploadBytes`, or `maxSteps` (default 1000), is `ERR_PLAYWRIGHT_SESSION_LIMIT` and the session must be reopened — there are no checkpoints because every step is replayed. A login flow is written as any other: `TypeText` with `text: !cel "secrets.shopPassword"`; after a restart the host decrypts the record and types it again, and a one-time code that has expired diverges (below), which the docs say.

**A session is taken over only when its browser can no longer be alive.** An operation naming a session with no live browser in this process takes that session's in-process lock, reads the key and decides by one rule: an open key whose writer's heartbeat is stale, or a failed key recorded as `ERR_JOURNAL_WRITER_LOST` or `ERR_PLAYWRIGHT_SESSION_RELEASED`, is claimed with resume and replayed; an open key with a fresh heartbeat, or a claim lost to another replica, is `ERR_PLAYWRIGHT_SESSION_MISDIRECTED` (retryable, `data: { session }`, HTTP 421, its message naming the journal's `writerTimeout`); a failed key recorded with any other code is that session's terminal answer (for example `ERR_PLAYWRIGHT_SESSION_DIVERGED`). No step is ever replayed while its browser is alive, so a routing change never repeats a submit or a purchase. **A host that is stopped releases its journaled sessions** — it stops admitting calls, cancels each replay, closes each context, records a last step that had succeeded, and fails each key with `ERR_PLAYWRIGHT_SESSION_RELEASED` — so a graceful restart, a rolling deploy or a `--watch` reload replays at the next call with no wait; only a crash leaves the key open until its heartbeat is stale, at most the journal's `writerTimeout` (30s by default). The caller may `CloseSession` a session misdirected for good (from any replica; it removes the key, and a holder discards its browser when its next heartbeat is refused) and reopen. The same id with different options, or an id already closed, is `ERR_PLAYWRIGHT_SESSION_CONFLICT`; repeating the open with the same options answers the same session, so an open whose response was lost leaks no browser.

**Replay belongs to the session, not to the call that triggered it.** It runs under the host's own lifetime, holding and heartbeating the key, as the head of the session's operation queue: every call to that session, the triggering one included, waits behind it within its own deadline, and a call that is cancelled or out of time is dropped before it starts while the replay carries on. A caller whose deadline is shorter than the replay sees its own timeout and retries; `ERR_PLAYWRIGHT_SESSION_OVERLOADED` is raised only when the queue (`maxQueued`) is full. Progress is on the `playwright.replay` span.

A replayed step that fails because the page changed raises `ERR_PLAYWRIGHT_SESSION_DIVERGED` with the session, step, operation and cause; the session stays diverged until closed and is never replayed again after a restart. A reference from before a replay is `ERR_PLAYWRIGHT_SNAPSHOT_REF_STALE`; the caller takes a new snapshot. A host that finds the open record naming another host or `engine` than its own answers `ERR_PLAYWRIGHT_SESSION_NOT_FOUND` and replays nothing. `idleTimeout` (default 30 minutes) and `absoluteLifetime` (default 24 hours) end a session — the second frees the slot of a client that keeps calling for ever; an idle session is closed, never parked. Every end the host performs (close, idle close, absolute lifetime) removes the key, and a key whose holder has been gone longer than `idleTimeout`, or past `openedAt` plus `absoluteLifetime`, is removed at takeover and answered `ERR_PLAYWRIGHT_SESSION_NOT_FOUND` without replaying. An operation or a close naming an unknown or removed key is `ERR_PLAYWRIGHT_SESSION_NOT_FOUND`; an open on a removed key is `ERR_PLAYWRIGHT_SESSION_CONFLICT`, and on an unknown key it opens. The journal's `retention` must be at least `idleTimeout`, since a released or crashed key is a failed key that retention removes; the docs say so. The host runs the journal's expiry pass from its first operation, so nothing is scheduled by the author. Replay re-performs real side effects (a replayed form submit fires again); this is documented beside `replay: false`. A host with no `journal` keeps sessions in memory: a browser crash is `ERR_PLAYWRIGHT_SESSION_LOST` and another replica answers `ERR_PLAYWRIGHT_SESSION_NOT_FOUND`. `PlaywrightClient.Host` has no `journal` key — the server journals.

### Remote way

`PlaywrightServer.Api` mounts on an `Http.Server` and serves the wire listed under Surface over one `Playwright.Host`; each client operation is exactly one HTTP request. The session's digest is in the path and its id in the `Playwright-Session-Id` header, so no proxy or client log holds the capability; with more than one replica the load balancer must route on that path segment (hash, or any affinity on it); without it callers see retryable 421s and no step is ever repeated. The caller mints the id, so an open lands where later calls will. Authentication and authorization are the mount entry's existing `authentication:` / `authorization:` seam, on every request; the client authenticates through its `Http.Client`'s `credential`. **The client host sends every state-changing operation exactly once**: it passes a no-re-attempt `retry` to its client's `send` whatever the `Http.Client` sets, while reads, the open and the close keep the client's policy. A retry the author writes on a step, and a replay, perform a step again; `ERR_PLAYWRIGHT_SESSION_MISDIRECTED`, `_HOST_OVERLOADED`, `_SESSION_OVERLOADED`, `_JOURNAL_UNAVAILABLE`, `_HOST_UNREACHABLE` and `_HOST_REFUSED` guarantee nothing ran, and the docs list them. The client host's `timeout` (default `2m`, an operation's own `timeout` input added to it) bounds one request, queue and replay included, whatever the `Http.Client` sets; cancelling a call aborts the request and the server cancels the operation (never a replay in progress) when the connection closes. A failure is `application/problem+json` whose `code` the client re-raises with the same `data`. `RunCode` answers `ERR_PLAYWRIGHT_RUN_CODE_DISABLED` (403) unless the mount sets `allowRunCode: true`. The wire is specified once as a normative document in `playwright-server`, and the client is held to it by a vector set both run (the cases include open, repeated open, 409, 421, a binary screenshot, a multipart upload and a state-changing request whose response is dropped, sent once). Playwright's own wire protocol is not used: the steps would run in the client, so the server could never replay them.

### MCP and AI agents

`playwright-mcp` exports `Mcp.Tools` instances `Tools` and `UnsafeTools` (PascalCase, `Mcp.Tools` being a type); an app lists `Tools` (and `UnsafeTools` only to expose code execution) on an `Mcp.HttpEndpoint` or `Mcp.StdioServer`. `playwright-ai` exports `Ai.Tools` instances `tools` and `unsafeTools` for a Telo agent's `toolProviders`; its `unsafeTools` entries require approval. A Telo agent reaching a remote MCP server (this one or Microsoft's) uses `AiMcp.ToolProvider`, documented rather than duplicated. Tool names and argument names equal the Playwright MCP's, pinned to the release current at implementation, with the departures listed under Operations. Each action tool answers, as Playwright MCP does, its result followed by a page snapshot; screenshots are image content blocks (image parts for Telo agents). **`session` is a required argument: there is no default session.** An agent opens one with `browser_session_open` and passes the id to every call, so the same behaviour holds on a stateless endpoint, on stdio and for a Telo agent, none of which has a connection to bind a default to; a call without it is a schema error naming `session`. The HTTP API and the MCP endpoint run over one host, one journal and one session-id space, so a session opened on one face can be driven on the other. A unit test in both bridge modules reads both manifests and fails when tool names or argument schemas drift between them or from the table above.

### Code execution and safety

`Evaluate` runs JavaScript in the page and is not gated, as navigating to page content grants the same power. `RunCode` runs author code in the host process with Playwright's `page` and is remote code execution wherever a remote caller supplies the code: writing the kind in a local app is the opt-in; the server needs `allowRunCode: true`; the bridges advertise it only in `unsafeTools`. Both are journaled as opaque steps and replayed against the replayed page, so `RunCode`'s semantics hold remotely and under replay. Every host refuses non-`http(s)` navigation and applies `allowedOrigins` / `blockedOrigins` to navigations and subresources with `ERR_PLAYWRIGHT_ORIGIN_REFUSED`, which is the protection for an exposed browser reaching internal addresses.

### Contract details

**Host contract** (`@telorun/playwright`), four methods recognised by shape: `abi()` answers `playwright_host-1`; `open({ session, options }, ctx)` answers `{ tabs }`; `close({ session }, ctx)` answers nothing; `perform({ session, operation, inputs, replay }, ctx)` answers the operation's output. `session` is always minted by the caller kind through `mintSessionId`, the same on every retry. `inputs` holds everything but `session` and `replay`. Every slot resolves through `resolvePlaywrightHost`; a host answering no generation or another one is `ERR_PLAYWRIGHT_HOST_ABI_UNSUPPORTED`. `OPERATIONS` is a JSON data file of `{ operation, kind, journaled }`, `operation` being the kebab-case wire name used in `perform`, the path and error data; `journaled` means recorded before acting, takes `replay`, and is sent once by the client host. TypeScript types inputs and output per operation from one map.

**Journal members** (`@telorun/record-stream`; the store contract is unchanged). `Journal.read` also answers `version` (opaque; after a read that failed a stale key, the version after that write) and `silentMs` (store-clock milliseconds since the writer was last heard from or the key ended; a key failed as lost records its silence in its own header, to which the header's age is added, so the answer is the same whoever noticed the loss; a header without the member reads as 0). `Journal.claimAt(key, version, { writer? })` takes over a failed key only at that version: a moved, open or finished key is `ERR_JOURNAL_KEY_BUSY`, a missing or removed one `ERR_JOURNAL_KEY_REMOVED`. `Journal.removeAt(key, version)` answers `removed`, `unknown` or `changed`. `JournalWriter.resync()` returns the log's last id: it reads the header and conditionally rewrites the open header at that version, repeating a lost race, so a late write can never land; it proceeds when the key is open under this holder and drain or was failed as lost under them and not taken, and otherwise raises the existing removed, busy or cancelled error. `isVersionedJournal` is the guard the engine uses. `RecordStream.JournalRead` drops the two new fields, its output schema being closed.

**Engine rules.** (1) An append that throws leaves the session one unsettled record, and nothing else is appended before it is settled. (2) `resync` is tried at once (detached, at the head of the queue), at each heartbeat and before any later append: a step record that landed gets a `withdrawn` outcome naming its record id, which replay skips and which counts toward neither `maxSteps` nor `maxUploadBytes`; a `failed` or `succeeded` outcome that did not land is appended again. (3) The lease runs from when the last confirmed claim, heartbeat or `resync` was sent (appends do not count); past `writerTimeout` every operation, reads and `replay: false` steps included, is `ERR_PLAYWRIGHT_JOURNAL_UNAVAILABLE`, a step still acting has its context closed, and an idle context is kept so a later `resync` continues with no replay. (4) A `resync` answering busy, removed or lost to another writer discards the browser. (5) A key with no open record answers an operation `ERR_PLAYWRIGHT_SESSION_NOT_FOUND` and an open as a new session. (6) A failed key records its code and a fixed message with no `data`; divergence detail goes in a last encrypted record. (7) The holder keeps "last step succeeded, not recorded" in memory; a `succeeded` outcome is appended only while its step is the last record (the next step's record proves the success by itself), counts toward neither limit, covers a step that succeeded during a replay or whose answer was refused as too large, and is never written for a step cut off by a stop, which does not wait on a failing append. Takeover and removal act only at the version that was judged (`claimAt`, `removeAt`).

**Answers** (closed objects, every member required, nullable where stated):

| Kind | Answer |
|---|---|
| journaled operations | `{ tab, url, title }` |
| `Evaluate`, `RunCode` | the same plus `value` (JSON; `undefined` is null) |
| `OpenSession` / `CloseSession` | `{ session, tabs: [Playwright.Tab] }` / `{ session }` |
| `ListTabs` | `{ tabs: [Playwright.Tab] }` |
| `TakeSnapshot` | `{ tab, url, title, snapshot }` |
| `FindElements` | `{ tab, url, title, total, snapshot }`, `snapshot` the matching excerpts with refs |
| `TakeScreenshot` | `{ content, mediaType }`, `content` a `Telo.Bytes` |
| `ListConsoleMessages` | `{ messages: [{ level, text, url, line }], next }`, `url` and `line` nullable |
| `ListNetworkRequests` | `{ requests: [{ index, method, url, resourceType, status, failure }], next }`, `status` and `failure` nullable |
| `GetNetworkRequest` | the request entry plus nullable `duration` (`Telo.Duration`, null while running), `requestHeaders`, `responseHeaders`, `requestBody`, `responseBody` (bodies `Telo.Bytes`); `part` omitted answers all four, given nulls the other three |

`limit` defaults to 100, maximum 1000. Ring buffers hold 1000 entries per tab, oldest first. A cursor is bound to its tab, filters and browser lifetime. `index` is the request's 1-based ordinal in the tab; after a replay, list again. Console `text` and both lists' `url` are cut at 8192 characters. `maxBytes` (default 10485760) is taken by `GetContent`, `GetNetworkRequest` (each body), `TakeSnapshot`, `Evaluate` and `RunCode`, and always refuses with `ERR_PLAYWRIGHT_CONTENT_TOO_LARGE`; for the last two the step stands with no `failed` outcome; the bridges expose it only on `browser_content`. A tab's `url` is `Telo.Url`, `about:blank` where there is no document. The `url` inputs of `Navigate`, `OpenTab` and `RenderPage` are `Telo.Url` with scheme `http` or `https`; one over 8192 characters is refused before it is recorded (`navigationFailed`).

**Inputs.** `UploadFiles`: `target` optional (omitted: the file chooser open on the tab), `files` optional, default `[]`, an empty selection clearing the input or cancelling the chooser. `WaitFor` is journaled. A session always has a selected tab, however a tab ends: the next in id order, else the one before, else a new blank tab with the next ordinal; `CloseTab` answers the then-selected tab. `timeout` (`Telo.Duration`, default the host's `timeout`) is taken by every kind run through `perform` and not exposed by the tools. `SessionOptions` members are all optional: `viewport` `{ width, height }` integers of at least 1, `userAgent`, `locale`, `timeZone` (`format: time-zone`), `extraHeaders` (names compared in lower case, at most 100), `replay` (default true); "same options" is judged after defaults. Lengths: `target` 4096, `element` 1024, typed text and each field or option value 65536, `function` and `code` 262144; `FillForm.fields` and `SelectOption.values` at most 100. `x-telo-sensitive`: the session id shape, `extraHeaders`, `TypeText.text`, `FillForm` values, `HandleDialog.promptText`, file `content`, the headers and bodies of `GetNetworkRequest`, the response headers of `GetContent` and `RenderPage`.

**`RenderPage`** takes `{ url, userAgent?, timeout?, maxBytes? }` (`30s`, 10485760) and answers `{ url, baseUrl, status, headers, html }`, `url` the address of the response that loaded the page (from `response.url`) and `baseUrl` the tab's address, header names in lower case. `timeout` bounds the whole render, each phase getting the time that is left; an overrun is `ERR_PLAYWRIGHT_OPERATION_FAILED` with reason `timeout`, `tab` null when none is known, and `operation` `open-session` (used only here, not in `OPERATIONS`), `navigate` or `get-content`. It shares the open's retry list and close rule with `Playwright.Session`. The close follows with its own 30s bound, awaited on success and failure and detached on cancellation; one that fails is logged and does not change the answer.

**`Playwright.Session`**: `openTimeout` (positive, default `2m`) bounds one attempt to open, its retries included; the runtime attempts a resource that failed to start at least once more, with a new id, after the failed attempt closed its own; the close has a fixed 30s bound. Retried with backoff and the same id: `_OUTCOME_UNKNOWN`, `_SESSION_MISDIRECTED`, `_JOURNAL_UNAVAILABLE`; every other code fails at once. On expiry it raises the last failure, or `_OUTCOME_UNKNOWN` while a try was running. Every failed open, `OpenSession`'s and `RenderPage`'s included, closes the id it minted first, unless every try failed with `_HOST_ABI_UNSUPPORTED`, `_HOST_UNREACHABLE`, `_HOST_REFUSED` or `_HOST_OVERLOADED`; `_SESSION_NOT_FOUND` counts as closed, a failing close is logged and the open's own failure raised, and a failure between the open and its inverse closes the id too. A close that overruns fails the teardown with its code. The browser download runs under the host's lifetime, like a replay.

**Error data.** `{ session }`: `SESSION_NOT_FOUND`, `SESSION_LOST`, `SESSION_CONFLICT`, `SESSION_MISDIRECTED`, `JOURNAL_UNAVAILABLE`, `HOST_UNREACHABLE`, `OUTCOME_UNKNOWN`. `{ session, maxQueued }`: `SESSION_OVERLOADED`. `{ maxSessions }`: `HOST_OVERLOADED`. `{ session, limit }`: `SESSION_LIMIT`. `{ session, step, operation, cause }`: `SESSION_DIVERGED`. `{ session, target }`: `SNAPSHOT_REF_STALE`. `{ origin }`: `ORIGIN_REFUSED`. `{ url }`: `RESPONSE_MISSING`. `{ session, tab, operation, reason, cause }` (`tab` nullable): `OPERATION_FAILED`. `{ session, operation, maxBytes }`: `CONTENT_TOO_LARGE`. `{ session, status }`: `HOST_REFUSED`. `{ abi, supported }`: `HOST_ABI_UNSUPPORTED`. None: `BROWSER_UNAVAILABLE`, `ENCRYPTION_KEY_MISSING`, `RUN_CODE_DISABLED`, `SESSION_RELEASED`. `reason` is one of `timeout` (something matched, the operation did not finish), `targetNotFound` (nothing matched in time), `targetAmbiguous`, `targetInvalid`, `tabNotFound`, `requestNotFound`, `cursorInvalid`, `dialogOpen`, `noDialog`, `noFileChooser`, `navigationFailed`, `scriptFailed`, `other`. `cause` is the failure's first line, at most 1024 characters, never Playwright's call log, which can quote typed text. A `valueType` mismatch is the kernel's `ERR_OUTPUT_INVALID` through `x-telo-value-schema-from: valueType`; neither host nor wire carries `valueType`.

**Client host failures.** Name resolution, refused connection, host unreachable, connect timeout and TLS failures are `HOST_UNREACHABLE` (503, retryable); a reset, a timeout, an unclassified network failure or a 5xx that is no contract problem is `OUTCOME_UNKNOWN` (504); a 4xx that is no contract problem is `HOST_REFUSED` (502, terminal). The statuses apply where a server serves over a remote host. An author retrying a non-repeatable step lists `OPERATION_FAILED` and `OUTCOME_UNKNOWN` in `nonRetryable`; the docs carry the retry table.

### Local runtime

`PlaywrightLocal.Host` takes `engine` and `executable`. With `executable` omitted it downloads the Playwright-pinned build of `engine` on first launch into the directory of the optional need `browsers`; a host with neither `executable` nor that need answered is refused at creation with `ERR_PLAYWRIGHT_BROWSER_UNAVAILABLE`, naming `executable` and `TELO_HOST_STATE_DIR` (a plain `telo run` sets it), and a static `telo check` verdict is not available because needs are per library. A container with the browser in its image sets `executable` and needs no volume. playwright-core is staged from its pinned npm tarball by `sources:` into the assets layer and imported at first use from that path, not inlined; the pin moves with the browser revision Playwright pins. One browser process per host per process, one context per session, one page per tab. `maxSessions` (default 16) answers `ERR_PLAYWRIGHT_HOST_OVERLOADED`; operations on one session run one at a time behind a queue of `maxQueued` (default 8), past which `ERR_PLAYWRIGHT_SESSION_OVERLOADED`; both are retryable. `timeout` (default `30s`) bounds an operation that sets none of its own. A launch failure is `ERR_PLAYWRIGHT_BROWSER_UNAVAILABLE` naming the missing piece. A browser crash makes every journaled session on it replay at its next call. The server module documents a container recipe for machines lacking the browser's OS libraries, checked by hand when it changes, not in CI.

### Crawl

A site gains `render: { renderer, urls? }`, `renderer` a reference to an operation taking `{ url, userAgent, timeout, maxBytes }` and answering `{ url, status, headers, html, baseUrl? }` (`url` the address of the response that loaded the document, the one `status` and `headers` belong to; `baseUrl` the address relative links resolve against when a script changed it, `url` when omitted), with the same no-suspend rule as the other operation slots; `urls` are RE2 patterns searched in the URL's text, as `scope.include` is, and omitted renders every page. The crawler gains `renderers` (keys a saved site names) and a saved definition gains `render`, its `renderer` checked against the crawler's keys (an unknown key is `UNRESOLVED_REFERENCE` at `/site/render/renderer`); `GetCatalog` lists them. `Crawl.ProposalSite` gains `render` as a key the caller fixes, as it does `client`, and `crawl-ui`'s propose route forwards it, so a proposal for a JavaScript-built site samples rendered HTML and its saved draft keeps `render`; `crawl-ui`'s edit form already preserves keys it does not show. Only page entries whose URL matches `urls` are rendered: `robots.txt` and sitemaps always go through the site's client, and so does whatever is recorded as a file: a URL whose rendered answer declares a non-HTML type, or whose render fails, is asked of the client. Crawl checks robots and paces the host before the render, sends no conditional headers to a renderer, finishes the entry as `redirected` when the renderer's `url`, normalized and without its fragment, is not the entry's (likewise compared), dropping the document and queuing the target as a fetched redirect's is, so scope, robots, pacing, `maxPages` and deduplication apply to it and no second client request is made (an address a script changed is no redirect: the page is handled under the entry's URL), in previews and proposal samples alike, and hands the handler the HTML as UTF-8 bytes with media type `text/html`. Crawl cancels the renderer call at the `timeout` it passes. When a render fails, crawl asks the site's client once for the URL, in the same host turn and within the attempt's time (not when the crawl is cancelled, suspended, out of time, or already asked the client): a non-HTML answer is recorded as a file and a redirect is followed as any other; anything else leaves the page failed with `ERR_CRAWL_RENDER_FAILED`, carrying the renderer's code, its message naming what the client answered. `Playwright.RenderPage` is the ready renderer: a session of its own with `replay: false`, a navigation, a content read whose `response` supplies the `status` and `headers` crawl's failure model keys on (a rendered 404, 429 or 5xx page fails as a fetched one does; no `response` is `ERR_PLAYWRIGHT_RESPONSE_MISSING`, reported as `ERR_CRAWL_RENDER_FAILED`) — one session per fetch, so it needs no journal and no routing across replicas; the `replay: false` it opens with travels in the open request, so a remote crawl writes no journal key per page either. Preview uses the same path. The renderer's own subresource requests are not paced by crawl's politeness; the docs say so and the renderer may block them.

### Documentation and bookkeeping

Each module gets `README.md`, `docs/` and a hub-rule description; the wire document and the replay semantics (including side-effect re-execution, the divergence code, the routing rule, the release on stop, the shared seed and key loss) are normative pages; the primer and docs show `Playwright.Session` under `with:` and state that `finally:` does not run on cancellation; crawl's docs gain the `render` section and `crawl-ui`'s docs the forwarded key. Changelog fragments through `telo release add` for each unit touched, and `telo release floor` after the crawl changes. `docs/authoring-primer.md` gains Playwright; `docs/guides/what-you-get.md` gains "browser automation with replayable sessions"; `modules/CLAUDE.md` gets a Playwright paragraph. The crawl renderer contract is refused by `telo check` and by the kernel alike, so its refusal is twinned and added to the check/run agreement suite; a literal unknown renderer key in a `ProposeSite` input is `VALUE_UNKNOWN`. Tests live in each module: manifest tests against a local fixture page (a two-replica case without affinity, where the fixture's side-effect counter equals the number of steps; a `with:` session under a step `timeout:` that leaves zero sessions; a response cut after execution under a client `retry` that leaves the counter at 1; a proposal for a rendered site that keeps `render`; a fixture page answering 404, 429 and 503 rendered through `RenderPage`, which crawl reports as `ERR_CRAWL_PAGE_NOT_FOUND`, `ERR_CRAWL_PAGE_RATE_LIMITED` and `ERR_CRAWL_PAGE_SERVER_ERROR`; a journal made unavailable for one step, which answers 503 with the side-effect counter unchanged and lets the session continue; a host killed mid-step, whose step is replayed; a partial `FillForm` replayed as attempted; a remote crawl of N rendered pages that leaves no journal key; a scan of the store after a session that finds no `pws_` string), integration tests that run the server as processes of their own over a SQLite journal with a real browser (a graceful stop and restart replays at the next call with no 421; a kill answers 421 until `writerTimeout`, then replays; two replicas repeat no step), the journal's new members proven by record-stream's shared suite on every store, PostgreSQL included, and a unit test per bridge for tool-list drift.

## Decisions

- **Six modules, not one.** A single module would make every client-only or agent-only app load a Node-only browser engine; the contract, local host, client, server and the two bridges each carry only what they use.
- **Remote way is a Telo-defined HTTP API.** The server must see every step to journal it; Playwright's own protocol runs the steps client-side, and Playwright MCP has no session ids, no journal and untyped output.
- **Host abstract named `Host`, backend suffix `-local`.** Follows `shell` and `durable-local`; "session" stays the term (WebDriver, Selenium, Browserbase), with descriptions saying "browser session" so hub search separates it from the auth `session` module.
- **One kind per tool, tab actions split.** A value that changes the sibling keys is a kind; the multiplexed `action` argument is kept only on the MCP wire, where agent compatibility decides.
- **Journal is a `RecordStream.Journal`.** Ownership and the log change in one atomic write, which `KvStore.Store` cannot give without a per-sequence fence and N reads per replay; no new journal abstract or backend module per database.
- **Refs journaled as locators.** Snapshot refs are not stable across reloads, so the resolved locator is recorded and a pre-replay ref is stale.
- **Step cap, no checkpoints.** The constraint says every step is replayed; a session past `maxSteps` is reopened.
- **Idle sessions are closed, not parked.** Replaying an idle session would re-run its side effects.
- **A session is replayed only once its browser cannot be alive; a stopping host releases its keys; the id is minted by the caller.** Live handoff would replay every rebalanced session and let two replicas ping-pong one; a server-minted id would open on a random replica while path routing sends later calls to another; waiting out the heartbeat on every graceful restart would answer 421 for up to `writerTimeout`, and retrying the 421 in the client would miss local and MCP callers. The cost is a 421 and a close-and-reopen when a route moves while the holder lives, and up to `writerTimeout` after a crash.
- **The client host sends a state-changing operation once.** An expected-step ordinal would need process-local client state or author threading and cannot tell a duplicate from a concurrent caller; an idempotency key would dedupe only the client host's own retries, which this removes.
- **`Playwright.Session` is a provider under `with:`, not a step body.** A step-body kind reimplements a sequence and covers only body-shaped lifetimes; `OpenSession` plus `finally:` leaks on cancellation.
- **A step's record is written before it acts.** Recording after success leaves the browser ahead of the journal whenever an append fails or a step fails after acting; recording first, with a `failed` outcome, keeps every step taken replayable, and a failed append means nothing ran. A store failover then costs retryable errors, not sessions.
- **The journal key is the SHA-256 of the session id.** The plan encrypts records because store readers are not trusted; a plaintext id as key would let a backup reader drive a live session. The request path uses the same digest, because proxies log paths.
- **`GetContent` answers the main-frame `response`.** Crawl's failure model keys on the HTTP status; the document's status is a fact about the document the tab shows, read once for navigations by any means, not a member of `Navigate`.
- **Replay is detached from the call.** Tying it to the caller's deadline would restart a long replay from zero on every timeout and never finish it.
- **Records are encrypted, not left out or referenced.** Leaving a login out of the journal breaks replay; a secret reference cannot resolve on a server that replays alone; clear text stores passwords in a database the operator backs up.
- **No `owner`, no session listing.** A caller-asserted owner is not an authorization boundary, and a list of ids is a list of capabilities; separate tenants get separate mounts.
- **No default session in the bridges.** A default tied to a connection exists only on one endpoint mode and silently differs on the others; the cost is that a prompt must call `browser_session_open` first.
- **A host stamps its name and `engine` on the open record** instead of a rule against two hosts sharing a journal: ids are random so keys cannot collide, and the real hazard is replaying under a foreign engine or origin rules.
- **MCP tools and Telo-agent tools are two hand-written lists with a drift test per bridge.** A shared catalog cannot hold the handler references each family needs, and a generic in-process MCP client in `mcp-server` would add a kind to another module for it.
- **Code gate at the exposure boundary.** `RunCode` is opt-in at the server and in `unsafeTools`, not a host flag, because only a remote caller supplying code is the risk and the gate must be visible in the manifest and decide what is advertised.
- **Crawl gets its own `render` slot.** Rendering a page is a different capability from sending a request: an `Http.Client` kind that renders would break `send`'s promise (methods, redirects, streams, 304s) for every other consumer. Granularity is URL pattern on the site, because a page type is known only after a first fetch, which would fetch every rendered page twice.
- **One session per rendered fetch, not journaled.** A session per run would span replicas.
- **Browsers are downloaded on first use** into a durable directory, so no manual install step at each upgrade; `executable` covers air-gapped machines and images with a browser.
- **Requirement, not constraint: all 25 core tools are converted**, plus `OpenSession`, `GetContent`, `Session` and `RenderPage`.

## Complete example after the change

A server application holding the browsers, with replay, serving both the HTTP API and an MCP endpoint over one host, behind a bearer-token verifier:

```yaml
kind: Telo.Application
metadata: { name: BrowserServer, version: 1.0.0 }
imports:
  Pw: oci://ghcr.io/telorun/playwright-local@0.1.0
  PwServer: oci://ghcr.io/telorun/playwright-server@0.1.0
  PwMcp:
    source: oci://ghcr.io/telorun/playwright-mcp@0.1.0
    resources: { host: !ref browser }
  RecordStreamSql: oci://ghcr.io/telorun/record-stream-sql@0.15.0
  SQLite: oci://ghcr.io/telorun/sqlite@0.20.0
  Http: oci://ghcr.io/telorun/http-server@0.51.0
  Mcp: oci://ghcr.io/telorun/mcp-server@0.29.0
  AuthBearer: oci://ghcr.io/telorun/auth-bearer@0.8.0
  Jose: oci://ghcr.io/telorun/jose@0.4.0
variables:
  journalFile:
    env: BROWSER_JOURNAL_FILE
    type: string
    x-telo-type: { name: Telo.HostPath, entry: file }
ports: { http: { env: PORT, protocol: http, default: 8080 } }
targets: [!ref server]
---
kind: Pw.Host
metadata: { name: browser }
engine: chromium
journal:
  kind: RecordStreamSql.Journal
  store:
    kind: RecordStreamSql.JournalStore
    connection: { kind: SQLite.Connection, file: !cel "variables.journalFile" }
  retention: 1h
maxSessions: 8
maxQueued: 4
maxSteps: 500
idleTimeout: 20m
absoluteLifetime: 8h
allowedOrigins: ["https://*.acme.example"]
blockedOrigins: ["https://admin.acme.example"]
---
# The audience is each mount's own resource URL, so the issuer must mint a token naming the mount it is presented to.
kind: AuthBearer.Jwt
metadata: { name: tokens }
keys:
  kind: Jose.KeySet
  algorithm: ES256
  keys:
    - { kty: EC, kid: es1, crv: P-256, x: J0k_d62PT7Wrl6emr3vrA1nHnWablWaHx2SIXDPK148, y: I44mAUi1zEMRdhTxiNNckPyaLTWoCb5_hyLFno2Dl7I }
issuer: https://login.acme.example
algorithms: [ES256]
audience: !cel "[resource]"
---
kind: Http.Server
metadata: { name: server }
listen: { port: !cel "ports.http" }
mounts:
  - path: /playwright
    mount: { kind: PwServer.Api, host: !ref browser }
    authentication:
      verifiers: [{ verifier: !ref tokens, from: { kind: Http.FromAuthorization, schemes: [Bearer] } }]
  - path: /playwright-admin
    mount: { kind: PwServer.Api, host: !ref browser, allowRunCode: true }
    authentication:
      verifiers: [{ verifier: !ref tokens, from: { kind: Http.FromAuthorization, schemes: [Bearer] } }]
  - path: /mcp
    mount:
      kind: Mcp.HttpEndpoint
      serverInfo: { name: acme-browsers, version: 1.0.0 }
      tools: [!ref PwMcp.Tools]
    authentication:
      verifiers: [{ verifier: !ref tokens, from: { kind: Http.FromAuthorization, schemes: [Bearer] } }]
    protectedResource: { scopesSupported: [tools] }
```

Before it runs, the host refuses what it cannot serve:

```
$ telo run ./server.yaml
ERR_PLAYWRIGHT_ENCRYPTION_KEY_MISSING: Pw.Host "browser" sets `journal` but no encryption key is available; set TELO_HOST_SECRET_SEED.

$ telo run ./server.yaml     # a container with no browser in the image and no state directory
ERR_PLAYWRIGHT_BROWSER_UNAVAILABLE: Pw.Host "browser" has no browser to launch; set `executable`, or set TELO_HOST_STATE_DIR so the engine can be downloaded.
```

A scraping application on another machine drives the same browser remotely, and survives a server restart between its steps (the next call replays the session's journaled steps first, then runs). The session is a `with:` member, so it is closed when the sequence ends, fails or is cancelled by a step timeout:

```yaml
kind: Telo.Application
metadata: { name: Scraper, version: 1.0.0 }
imports:
  Pw: oci://ghcr.io/telorun/playwright-client@0.1.0
  Http: oci://ghcr.io/telorun/http-client@0.28.0
secrets:
  serverToken: { env: BROWSER_SERVER_TOKEN, type: string }
targets: [!ref scrape]
---
kind: Pw.Host
metadata: { name: browser }
client:
  kind: Http.Client
  baseUrl: https://browsers.acme.example/playwright
  credential: { kind: Http.BearerToken, token: !cel "secrets.serverToken" }
---
kind: Telo.Sequence
metadata: { name: scrape }
with:
  - { kind: Pw.Session, metadata: { name: shop }, host: !ref browser, viewport: { width: 1280, height: 800 } }
steps:
  - name: first
    invoke: { kind: Pw.Navigate, host: !ref browser }
    inputs: { session: !cel "resources.shop.status.session", url: "https://shop.acme.example/" }
  - name: next
    invoke: { kind: Pw.Click, host: !ref browser }
    inputs: { session: !cel "resources.shop.status.session", target: "a[href='/catalog']" }
  - name: page
    invoke: { kind: Pw.GetContent, host: !ref browser }
    inputs: { session: !cel "resources.shop.status.session", maxBytes: 1048576 }
outputs: { html: !cel "steps.page.result.html" }
```

The wire the client speaks (every operation one request, each carrying the mount's `Authorization: Bearer` header; `<token>` stands for the bearer token):

```
PUT /playwright/sessions/9b5c85cca8b085d92d763ec9ffc6ce14d437fce429e6239fbaa69bfdb938436c HTTP/1.1
Playwright-Session-Id: pws_4kQ9xT2mZr7LbV1nCw8YdE
Authorization: Bearer <token>
Content-Type: application/json

{ "viewport": { "width": 1280, "height": 800 } }

HTTP/1.1 200 OK
Content-Type: application/json

{ "session": "pws_4kQ9xT2mZr7LbV1nCw8YdE", "tabs": [{ "tab": "t1", "url": "about:blank", "title": "", "selected": true }] }
```

```
POST /playwright/sessions/9b5c85cca8b085d92d763ec9ffc6ce14d437fce429e6239fbaa69bfdb938436c/navigate HTTP/1.1
Playwright-Session-Id: pws_4kQ9xT2mZr7LbV1nCw8YdE
Authorization: Bearer <token>
Content-Type: application/json

{ "url": "https://shop.acme.example/" }

HTTP/1.1 200 OK
Content-Type: application/json

{ "tab": "t1", "url": "https://shop.acme.example/", "title": "Acme shop" }
```

An upload names each file's multipart part in place of its `content`:

```
POST /playwright/sessions/9b5c85cca8b085d92d763ec9ffc6ce14d437fce429e6239fbaa69bfdb938436c/upload-files HTTP/1.1
Playwright-Session-Id: pws_4kQ9xT2mZr7LbV1nCw8YdE
Authorization: Bearer <token>
Content-Type: multipart/form-data; boundary=b1

--b1
Content-Disposition: form-data; name="arguments"
Content-Type: application/json

{ "target": "input[type=file]", "files": [{ "name": "invoice.txt", "mediaType": "text/plain", "part": "file0" }] }
--b1
Content-Disposition: form-data; name="file0"; filename="invoice.txt"
Content-Type: text/plain

Invoice 1042
--b1--

HTTP/1.1 200 OK
Content-Type: application/json

{ "tab": "t1", "url": "https://shop.acme.example/upload", "title": "Upload" }
```

```
POST /playwright/sessions/9b5c85cca8b085d92d763ec9ffc6ce14d437fce429e6239fbaa69bfdb938436c/take-screenshot HTTP/1.1
Playwright-Session-Id: pws_4kQ9xT2mZr7LbV1nCw8YdE
Authorization: Bearer <token>
Content-Type: application/json

{ "fullPage": true }

HTTP/1.1 200 OK
Content-Type: image/png

<the PNG bytes, binary and so not written out>
```

After a graceful restart of the server the next call replays the session's two journaled steps (open, navigate) before it runs and answers as usual; after a crash the same call is refused until the dead writer's heartbeat is stale, then replays:

```
POST /playwright/sessions/9b5c85cca8b085d92d763ec9ffc6ce14d437fce429e6239fbaa69bfdb938436c/click HTTP/1.1      # graceful restart: replayed, then run
Playwright-Session-Id: pws_4kQ9xT2mZr7LbV1nCw8YdE
Authorization: Bearer <token>
Content-Type: application/json

{ "target": "a[href='/catalog']" }

HTTP/1.1 200 OK
Content-Type: application/json

{ "tab": "t1", "url": "https://shop.acme.example/catalog", "title": "Catalog" }
```

```
POST /playwright/sessions/9b5c85cca8b085d92d763ec9ffc6ce14d437fce429e6239fbaa69bfdb938436c/click HTTP/1.1      # seconds after a kill -9, or sent to a replica that does not hold the live session
Playwright-Session-Id: pws_4kQ9xT2mZr7LbV1nCw8YdE
Authorization: Bearer <token>
Content-Type: application/json

{ "target": "a[href='/catalog']" }

HTTP/1.1 421 Misdirected Request
Content-Type: application/problem+json

{ "status": 421, "code": "ERR_PLAYWRIGHT_SESSION_MISDIRECTED", "title": "The session's holder was heard from less than the journal's writerTimeout (30s) ago", "data": { "session": "pws_4kQ9xT2mZr7LbV1nCw8YdE" } }
```

Other refusals arrive as problem documents too; the client re-raises each code with its `data`:

```
PUT /playwright/sessions/9b5c85cca8b085d92d763ec9ffc6ce14d437fce429e6239fbaa69bfdb938436c HTTP/1.1             # the id is open with other options
Playwright-Session-Id: pws_4kQ9xT2mZr7LbV1nCw8YdE
Authorization: Bearer <token>
Content-Type: application/json

{ "viewport": { "width": 800, "height": 600 } }

HTTP/1.1 409 Conflict
Content-Type: application/problem+json

{ "status": 409, "code": "ERR_PLAYWRIGHT_SESSION_CONFLICT", "title": "The session exists with other options", "data": { "session": "pws_4kQ9xT2mZr7LbV1nCw8YdE" } }
```

```
POST /playwright/sessions/9b5c85cca8b085d92d763ec9ffc6ce14d437fce429e6239fbaa69bfdb938436c/click HTTP/1.1      # a replayed step found the page changed
Playwright-Session-Id: pws_4kQ9xT2mZr7LbV1nCw8YdE
Authorization: Bearer <token>
Content-Type: application/json

{ "target": "a[href='/catalog']" }

HTTP/1.1 409 Conflict
Content-Type: application/problem+json

{ "status": 409, "code": "ERR_PLAYWRIGHT_SESSION_DIVERGED", "title": "Replaying the session diverged at step 2", "data": { "session": "pws_4kQ9xT2mZr7LbV1nCw8YdE", "step": 2, "operation": "click", "cause": "No element matches a[href='/checkout']" } }
```

```
POST /playwright/sessions/9b5c85cca8b085d92d763ec9ffc6ce14d437fce429e6239fbaa69bfdb938436c/type-text HTTP/1.1  # the session holds 1000 steps
Playwright-Session-Id: pws_4kQ9xT2mZr7LbV1nCw8YdE
Authorization: Bearer <token>
Content-Type: application/json

{ "target": "#note", "text": "hello" }

HTTP/1.1 422 Unprocessable Entity
Content-Type: application/problem+json

{ "status": 422, "code": "ERR_PLAYWRIGHT_SESSION_LIMIT", "title": "The session reached maxSteps; open a new one", "data": { "session": "pws_4kQ9xT2mZr7LbV1nCw8YdE", "limit": "maxSteps" } }
```

```
POST /playwright/sessions/9b5c85cca8b085d92d763ec9ffc6ce14d437fce429e6239fbaa69bfdb938436c/click HTTP/1.1      # the target is a snapshot ref from before a replay
Playwright-Session-Id: pws_4kQ9xT2mZr7LbV1nCw8YdE
Authorization: Bearer <token>
Content-Type: application/json

{ "target": "e14" }

HTTP/1.1 409 Conflict
Content-Type: application/problem+json

{ "status": 409, "code": "ERR_PLAYWRIGHT_SNAPSHOT_REF_STALE", "title": "The snapshot reference predates a replay; take a new snapshot", "data": { "session": "pws_4kQ9xT2mZr7LbV1nCw8YdE", "target": "e14" } }
```

```
POST /playwright/sessions/9b5c85cca8b085d92d763ec9ffc6ce14d437fce429e6239fbaa69bfdb938436c/navigate HTTP/1.1   # the host's allowedOrigins is ["https://*.acme.example"]
Playwright-Session-Id: pws_4kQ9xT2mZr7LbV1nCw8YdE
Authorization: Bearer <token>
Content-Type: application/json

{ "url": "http://169.254.169.254/latest/meta-data/" }

HTTP/1.1 403 Forbidden
Content-Type: application/problem+json

{ "status": 403, "code": "ERR_PLAYWRIGHT_ORIGIN_REFUSED", "title": "http://169.254.169.254 is not an allowed origin", "data": { "origin": "http://169.254.169.254" } }
```

```
POST /playwright/sessions/9b5c85cca8b085d92d763ec9ffc6ce14d437fce429e6239fbaa69bfdb938436c/run-code HTTP/1.1   # the mount does not set allowRunCode
Playwright-Session-Id: pws_4kQ9xT2mZr7LbV1nCw8YdE
Authorization: Bearer <token>
Content-Type: application/json

{ "code": "async (page) => page.title()" }

HTTP/1.1 403 Forbidden
Content-Type: application/problem+json

{ "status": 403, "code": "ERR_PLAYWRIGHT_RUN_CODE_DISABLED", "title": "Code execution is not enabled on this server" }
```

The same browser as an MCP server: an agent connects to `/mcp`, sees `browser_navigate`, `browser_click`, `browser_snapshot` and the rest (26 tools; `browser_run_code_unsafe` appears only when `unsafeTools` is listed), opens a session, and passes its id to every call:

```
→ {"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"browser_session_open","arguments":{}}}
← {"jsonrpc":"2.0","id":1,"result":{"content":[{"type":"text","text":"{\"session\":\"pws_4kQ9xT2mZr7LbV1nCw8YdE\",\"tabs\":[{\"tab\":\"t1\",\"url\":\"about:blank\",\"title\":\"\",\"selected\":true}]}"}]}}

→ {"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"browser_navigate","arguments":{"session":"pws_4kQ9xT2mZr7LbV1nCw8YdE","url":"https://shop.acme.example/"}}}
← {"jsonrpc":"2.0","id":2,"result":{"content":[{"type":"text","text":"{\"tab\":\"t1\",\"url\":\"https://shop.acme.example/\",\"title\":\"Acme shop\"}"},{"type":"text","text":"- heading \"Acme shop\" [ref=e1]\n- link \"Catalog\" [ref=e2]"}]}}

→ {"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"browser_click","arguments":{"target":"a[href='/catalog']"}}}
← {"jsonrpc":"2.0","id":3,"error":{"code":-32602,"message":"Invalid arguments: `session` is required"}}
```

A Telo AI agent gets the same browser in process, with code execution listed behind an approval:

```yaml
kind: Telo.Application
metadata: { name: ShopAssistant, version: 1.0.0 }
imports:
  Ai: oci://ghcr.io/telorun/ai@0.40.0
  OpenAI: oci://ghcr.io/telorun/openai@0.28.0
  Http: oci://ghcr.io/telorun/http-client@0.28.0
  Pw: oci://ghcr.io/telorun/playwright-local@0.1.0
  PwAi:
    source: oci://ghcr.io/telorun/playwright-ai@0.1.0
    resources: { host: !ref browser }
secrets:
  openaiApiKey: { env: OPENAI_API_KEY, type: string }
targets: [!ref ask]
---
kind: Pw.Host
metadata: { name: browser }
engine: chromium
allowedOrigins: ["https://*.acme.example"]
---
kind: Ai.Agent
metadata: { name: assistant }
model:
  kind: OpenAI.ChatModel
  model: gpt-4o-mini
  request:
    kind: Http.Request
    client:
      kind: Http.Client
      baseUrl: https://api.openai.com/v1
      credential: { kind: Http.BearerToken, token: !cel "secrets.openaiApiKey" }
system: Open a browser session first, pass its id to every browser tool, and answer from what the pages show.
maxSteps: 12
toolProviders:
  - provider: !ref PwAi.tools
  - provider: !ref PwAi.unsafeTools
    approval: { include: [browser_run_code_unsafe] }
---
kind: Telo.Sequence
metadata: { name: ask }
steps:
  - name: answer
    invoke: !ref assistant
    inputs: { prompt: "What does the first product on https://shop.acme.example/catalog cost?" }
outputs: { text: !cel "steps.answer.result.text" }
```

The agent's first call is `browser_session_open`; a call to `browser_run_code_unsafe` ends the run asking for a decision (`interrupt` and `approvalRequests` on the answer) until an approver or a resumed run decides it.

A crawl site that renders only its single-page section, everything else going through the plain client. Before — a whole application whose every page is fetched with the site's client, so `/app/` reaches the handler as an empty shell:

```yaml
kind: Telo.Application
metadata: { name: ShopIndexer, version: 1.0.0 }
imports:
  Crawl: oci://ghcr.io/telorun/crawl@0.4.0
  CrawlSqlite: oci://ghcr.io/telorun/crawl-sqlite@0.5.0
targets: [!ref CrawlSqlite.stack, !ref worker]
---
kind: Crawl.Crawler
metadata: { name: shop }
name: shop
frontier: !ref CrawlSqlite.frontier
state: !ref CrawlSqlite.state
sites: !ref CrawlSqlite.sites
userAgent: AcmeIndexer/1.0 (+https://indexer.acme.example/bot)
timeout: 1m
retry: { attempts: 3 }
---
kind: Crawl.Site
metadata: { name: shopSite }
crawler: !ref shop
name: shop
seeds: { urls: ["https://shop.acme.example/"] }
pageTypes:
  - name: page
    handler:
      kind: Telo.Sequence
      inputType:
        kind: Telo.JsonSchema
        schema: { type: object, required: [page], properties: { page: { $ref: "telo:Crawl/Page" } } }
      steps:
        - { name: noted, value: !cel "inputs.page.url" }
---
kind: Crawl.Worker
metadata: { name: worker }
crawler: !ref shop
```

After — the pages under `/app/` rendered by a local browser (the host sets no `journal`, and `RenderPage` opens its sessions with `replay: false` in any case):

```yaml
kind: Telo.Application
metadata: { name: ShopIndexer, version: 1.0.0 }
imports:
  Crawl: oci://ghcr.io/telorun/crawl@0.4.0
  CrawlSqlite: oci://ghcr.io/telorun/crawl-sqlite@0.5.0
  Pw: oci://ghcr.io/telorun/playwright-local@0.1.0
targets: [!ref CrawlSqlite.stack, !ref worker]
---
kind: Pw.Host
metadata: { name: browser }
engine: chromium
allowedOrigins: ["https://*.acme.example"]
---
kind: Crawl.Crawler
metadata: { name: shop }
name: shop
frontier: !ref CrawlSqlite.frontier
state: !ref CrawlSqlite.state
sites: !ref CrawlSqlite.sites
userAgent: AcmeIndexer/1.0 (+https://indexer.acme.example/bot)
timeout: 1m
retry: { attempts: 3 }
renderers:
  browser: { kind: Pw.RenderPage, host: !ref browser }
---
kind: Crawl.Site
metadata: { name: shopSite }
crawler: !ref shop
name: shop
seeds: { urls: ["https://shop.acme.example/"] }
render:
  renderer: { kind: Pw.RenderPage, host: !ref browser }
  urls: ["^https://shop.acme.example/app/"]
pageTypes:
  - name: page
    handler:
      kind: Telo.Sequence
      inputType:
        kind: Telo.JsonSchema
        schema: { type: object, required: [page], properties: { page: { $ref: "telo:Crawl/Page" } } }
      steps:
        - { name: noted, value: !cel "inputs.page.url" }
---
kind: Crawl.Worker
metadata: { name: worker }
crawler: !ref shop
```

The crawler's `renderers` key (`browser` above) is what a site saved at run time names, as a `Crawl.SiteDefinition` carrying `render: { renderer: browser, urls: ["^https://shop.acme.example/app/"] }`, and what a proposal's fixed `render` names. A saved definition naming a key the crawler does not list is refused by preview:

```
$ telo check ./indexer.yaml      # a ProposeSite input fixing render: { renderer: headless }
VALUE_UNKNOWN  /site/render/renderer  "headless" is not a renderer of crawler "shop"; known: browser
```

and the same definition reaching a preview answers a finding `UNRESOLVED_REFERENCE` at `/site/render/renderer` and fetches nothing. A renderer that fails mid-run fails that page with `ERR_CRAWL_RENDER_FAILED` and the `displayMessage` shown in the run history; a rendered 404 fails it with `ERR_CRAWL_PAGE_NOT_FOUND`, as a fetched one does.

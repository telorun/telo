---
status: draft
priority: medium
depends-on: []
packages: [modules/playwright, modules/playwright-local, modules/playwright-client, modules/playwright-server, modules/playwright-mcp, modules/playwright-ai, modules/crawl, modules/record-stream, docs, apps/authoring-agent]
refinement: not-started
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
- `Playwright.Host` — the abstract for where browsers run; `PlaywrightLocal.Host` (in-process browsers, holds `journal`) and `PlaywrightClient.Host` (speaks the server's HTTP API through an `Http.Client`).
- `PlaywrightServer.Api` — a `Telo.Mount` serving the operations over HTTP; key `runCode` (default false).
- Session operations: `OpenSession`, `ListSessions`, `CloseSession`, `GetContent`; step-body kind `Playwright.Session` (opens a session, binds `session` in its steps, always closes it); templated kind `Playwright.RenderPage`.
- The 25 tools as kinds: `Navigate`, `NavigateBack`, `Click`, `Hover`, `Drag`, `Drop`, `TypeText`, `PressKey`, `FillForm`, `SelectOption`, `UploadFiles`, `HandleDialog`, `ResizeViewport`, `EmulateMedia`, `Evaluate`, `RunCode`, `TakeSnapshot`, `FindElements`, `TakeScreenshot`, `ListConsoleMessages`, `ListNetworkRequests`, `GetNetworkRequest`, `WaitFor`, and `ListTabs`, `OpenTab`, `CloseTab`, `SelectTab` (the four actions of `browser_tabs`).
- Operation keys: `host` (slot, `Playwright.Host`); inputs `session` (`pws_` + 22 base62), `tab` (`t<n>`, defaults to the selected tab), `owner`, `target`, `element`, `replay` (default true); `returns` on `Evaluate` / `RunCode` (a JSON Schema typing the result).
- `PlaywrightLocal.Host` keys: `engine` (`chromium` | `firefox` | `webkit`), `executable` (channel name or `{ path }`), `journal` (a `RecordStream.Journal`), `idleTimeout`, `absoluteLifetime`, `maxSessions`, `maxQueued`, `maxSteps`, `maxUploadBytes`, `timeout`, `allowedOrigins`, `blockedOrigins`; need `Telo.DurableDirectory` for the browser download.
- HTTP wire of `PlaywrightServer.Api`: `POST <mount>/sessions`, `GET <mount>/sessions`, `DELETE <mount>/sessions/{session}`, `POST <mount>/sessions/{session}/<operation>`; failures as `application/problem+json` carrying the contract code; screenshots as binary bodies; uploads as `multipart/form-data`.
- Exported instances `PlaywrightMcp.tools`, `PlaywrightMcp.codeTools` (`Mcp.Tools`) and `PlaywrightAi.tools`, `PlaywrightAi.codeTools` (`Ai.Tools`); each library takes the resource input `host`.
- MCP tool names equal Playwright MCP's (`browser_click`, `browser_tabs`, …) plus `browser_session_open` and `browser_content`; `browser_run_code_unsafe` only in `codeTools`; every tool takes an optional `session`.
- Codes: `ERR_PLAYWRIGHT_SESSION_NOT_FOUND`, `_SESSION_LOST`, `_SESSION_DIVERGED`, `_SESSION_STEP_LIMIT`, `_SESSION_BUSY`, `_OVERLOADED`, `_REF_STALE`, `_ORIGIN_REFUSED`, `_RUN_CODE_DISABLED`, `_BROWSER_UNAVAILABLE`, `_JOURNAL_UNAVAILABLE`, `_JOURNAL_SHARED`; static rule `PLAYWRIGHT_JOURNAL_SHARED` on `PlaywrightLocal.Host`; `ERR_CRAWL_RENDER_FAILED` with a `displayMessage`.
- Crawl: `Crawl.Site.render: { renderer, urls? }`, `Crawl.Crawler.renderers: { <key>: <renderer> }`, `Crawl.SiteDefinition.render: { renderer: <key>, urls? }` (known values from the crawler's `renderers`), `renderers` in the `Crawl.GetCatalog` answer.
- Telemetry: span `playwright.replay`; metrics `playwright.sessions.open`, `playwright.replays` (attribute `outcome`: `replayed` | `diverged`), `playwright.replay.steps`.

**Changed**
- `@telorun/record-stream` code export: widened additively only if it lacks a one-record-at-a-time acknowledged writer or a callable expiry pass (decided during the first build step, see Solution).
- Crawl preview and visit read `render` when a page URL matches.

**Removed**
- None.

## Vocabulary

None. Every term above is a module kind, a module key or a module code; no built-in kind, annotation, tag, fragment or CEL root is added or widened.

## Impact

- **Performance:** No hot path slows: a site with no `render` fetches exactly as today; a rendered page costs one browser session and a navigation, and only for URLs the author listed.
- **Complexity:** Six modules and one journal-and-replay engine to maintain, a normative wire document held to by a shared vector set, and one new crawl slot; nothing is added to the kernel or analyzer.

## Solution

### Modules

`playwright` is the contract: the `Host` abstract, every operation, the shapes, every `ERR_PLAYWRIGHT_*` code and a code export `@telorun/playwright` holding the host method contract and the journal-and-replay engine. It imports only `record-stream` and names no backend. `playwright-local` holds `PlaywrightLocal.Host`, the only code that depends on playwright-core. `playwright-client` holds `PlaywrightClient.Host`. `playwright-server` holds `PlaywrightServer.Api`. `playwright-mcp` and `playwright-ai` are the two bridges, each the only module depending on the contract and one agent family, as `ai-mcp` is. `playwright-local` and `playwright-client` import `playwright` with `reexport: true`, so an author makes one import and writes `Pw.Click` under that alias. Dependencies point from every bridge to `playwright` to `record-stream`; a client-only app's bundle holds no browser engine.

### Sessions

A session is an isolated browser context with its tabs. `OpenSession` mints an opaque id (`pws_` plus 22 base62 characters) and takes context options (`viewport`, `userAgent`, `locale`, `timeZone`, `extraHeaders`, `owner`). This replaces the tool's `isolatedContext`: two contexts are two sessions. Every other operation names `host` and `session`; `tab` defaults to the session's selected tab, and a tab's id is its creation ordinal (`t1`, `t2`, …), stable across replay. A session recorded under an `owner` answers `ERR_PLAYWRIGHT_SESSION_NOT_FOUND` to a caller naming another owner. `Playwright.Session` is a step body that opens a session, binds `session` for its steps and closes it on completion, failure or cancellation — the step grammar has no `finally`, so this is how a body guarantees no browser leaks.

### Operations

One kind per tool. `browser_tabs` becomes `ListTabs`, `OpenTab`, `CloseTab` and `SelectTab`, since its actions take different keys. Element addressing is one input, `target`, in Playwright's selector grammar; a snapshot reference is a `target` exactly as `TakeSnapshot` and `FindElements` print it, and a human description stays `element`. Tools that wrote a `filename` return values instead; `TakeScreenshot` answers bytes with a media type, and `UploadFiles` and `Drop` take `{ name, mediaType, content }` entries, so both work against a remote host and none names a host path. `TakeSnapshot` answers the snapshot text with the tab, URL and title; the console and network lists page with `next`; consoles and network logs are bounded per-tab ring buffers. `GetContent` returns the rendered HTML bounded by `maxBytes`. `Evaluate` and `RunCode` take an optional `returns` schema that types their `value` and is checked on return.

### Replay

With `journal:` set, a session is one key of a `RecordStream.Journal`: the first record is the open (options, `openedAt`, `owner`), each later record one successful state-changing step with refs already resolved to locators. A step is appended only after it succeeds; a failed step is never journaled; `replay: false` keeps a step out of the journal; reads are never journaled; `Evaluate` and `RunCode` are opaque and always journaled. The host replica holding the browser is the key's writer and heartbeats it.

Replay is lazy. An operation naming a session with no live browser in this process takes that session's in-process lock, resumes the key (directly when the writer's heartbeat is stale, otherwise by asking the live holder to finish its in-flight step and release), replays the records without appending, runs the requested step and appends it. A lost append means another replica took over: the call fails and the local browser is discarded. A replayed step that fails because the page changed raises `ERR_PLAYWRIGHT_SESSION_DIVERGED` with the session, step, operation and cause; the session stays diverged until closed. A reference from before a replay is `ERR_PLAYWRIGHT_REF_STALE`; the caller takes a new snapshot. A session is capped at `maxSteps` (default 1000), past which a step is `ERR_PLAYWRIGHT_SESSION_STEP_LIMIT` and the session must be reopened; there are no checkpoints because every step is replayed. `idleTimeout` (default 30 minutes) and `absoluteLifetime` (default 24 hours) end a session; an idle session is closed, never parked. A closed session's key is finished and removed by the journal's retention; the host runs the journal's expiry pass from its first operation, so nothing is scheduled by the author. Replay re-performs real side effects (a replayed form submit fires again); this is documented beside `replay: false`. Two hosts naming one journal is `PLAYWRIGHT_JOURNAL_SHARED`, twinned at creation by `ERR_PLAYWRIGHT_JOURNAL_SHARED`. A host with no `journal` keeps sessions in memory: a browser crash is `ERR_PLAYWRIGHT_SESSION_LOST`, another replica answers `ERR_PLAYWRIGHT_SESSION_NOT_FOUND`, and an in-memory journal store gives replay after a browser crash within one process. `PlaywrightClient.Host` has no `journal` key — the server journals. If the record-stream code export lacks a one-record-at-a-time acknowledged writer or a callable expiry pass, the first build step adds them additively.

### Remote way

`PlaywrightServer.Api` mounts on an `Http.Server` and serves the wire listed under Surface over one `Playwright.Host`; each client operation is exactly one HTTP request, the session id in the path so a load balancer can route on it (a misrouted request costs one replay, never correctness). Authentication and authorization are the mount entry's existing `authentication:` / `authorization:` seam; the client authenticates through its `Http.Client`'s `credential`. The caller's remaining deadline is the request timeout; cancelling a call aborts the request and the server cancels the operation when the connection closes. A failure is `application/problem+json` whose `code` the client re-raises with the same `data`. `RunCode` answers `ERR_PLAYWRIGHT_RUN_CODE_DISABLED` (403) unless the mount sets `runCode: true`. The wire is specified once as a normative document in `playwright-server`, and the client is held to it by a vector set both run. Playwright's own wire protocol is not used: the steps would run in the client, so the server could never replay them.

### MCP and AI agents

`playwright-mcp` exports `Mcp.Tools` instances `tools` and `codeTools`; an app lists them on an `Mcp.HttpEndpoint` or `Mcp.StdioServer`. `playwright-ai` exports `Ai.Tools` instances of the same names for a Telo agent's `toolProviders`; its `codeTools` entries require approval. A Telo agent reaching a remote MCP server (this one or Microsoft's) uses `AiMcp.ToolProvider`, documented rather than duplicated. Tool names and argument names equal the Playwright MCP's, pinned to the release current at implementation, so existing agents and prompts work unchanged; `browser_tabs` keeps its `action` argument as wire grammar and dispatches to the four kinds. Each action tool answers, as Playwright MCP does, its result followed by a page snapshot; screenshots are image content blocks (image parts for Telo agents). Every tool takes an optional `session`. Without it a tool targets the connection's default session: a normal session opened lazily, bound to the MCP session id, closed when that MCP session ends or idles out and replayed if its browser is lost while the connection lives. An agent that must survive a server restart opens a session with `browser_session_open` and passes the id. On stdio the synthetic per-process id makes the default session process-scoped by the same rule. The HTTP API and the MCP endpoint run over one host, one journal and one session-id space, so a session opened on one face can be driven on the other. A unit test in both bridge modules reads both manifests and fails when tool names or argument schemas drift between them or from the pinned list.

### Code execution and safety

`Evaluate` runs JavaScript in the page and is not gated, as navigating to page content grants the same power. `RunCode` runs author code in the host process with Playwright's `page` and is remote code execution wherever a remote caller supplies the code: writing the kind in a local app is the opt-in; the server needs `runCode: true`; the bridges advertise it only in `codeTools`. Both are journaled as opaque steps and replayed against the replayed page, so `RunCode`'s semantics hold remotely and under replay. Every host refuses non-`http(s)` navigation and applies `allowedOrigins` / `blockedOrigins` to navigations and subresources with `ERR_PLAYWRIGHT_ORIGIN_REFUSED`, which is the protection for an exposed browser reaching internal addresses.

### Local runtime

`PlaywrightLocal.Host` takes `engine` and `executable`. With `executable` omitted it downloads the Playwright-pinned build of `engine` on first launch into the `Telo.DurableDirectory` its need names; `telo check` reports that need unfulfilled for a host with neither. playwright-core is staged from its pinned npm tarball by `sources:` into the assets layer and imported at first use from that path, not inlined; the pin moves with the browser revision Playwright pins. One browser process per host per process, one context per session, one page per tab. `maxSessions` (default 16) answers `ERR_PLAYWRIGHT_OVERLOADED`; operations on one session run one at a time behind a queue of `maxQueued` (default 8), past which `ERR_PLAYWRIGHT_SESSION_BUSY`; both are retryable. A launch failure is `ERR_PLAYWRIGHT_BROWSER_UNAVAILABLE` naming the missing piece. A browser crash makes every journaled session on it replay at its next call. The server module documents a container recipe for machines lacking the browser's OS libraries.

### Crawl

A site gains `render: { renderer, urls? }`, `renderer` a reference to an operation taking `{ url, userAgent, timeout, maxBytes }` and answering `{ url, status, headers, html }`, with the same no-suspend rule as the other operation slots; `urls` omitted renders every page. The crawler gains `renderers` (keys a saved site names) and a saved definition gains `render`, its `renderer` checked against the crawler's keys; `GetCatalog` lists them. Only page entries whose URL matches `urls` are rendered: `robots.txt`, sitemaps and files always go through the site's client. Crawl checks robots and paces the host before the render, sends no conditional headers to a renderer, applies scope to the final `url` the renderer returns, and hands the handler the HTML as UTF-8 bytes with media type `text/html`. A renderer failure is `ERR_CRAWL_RENDER_FAILED`. `Playwright.RenderPage` is the ready renderer: a session opened and closed inside the visit, a navigation, a content read — one session per fetch, so it needs no journal and no routing across replicas. Preview uses the same path. The renderer's own subresource requests are not paced by crawl's politeness; the docs say so and the renderer may block them.

### Documentation and bookkeeping

Each module gets `README.md`, `docs/` and a hub-rule description; the wire document and the replay semantics (including side-effect re-execution and the divergence code) are normative pages; crawl's docs gain the `render` section. Changelog fragments through `telo release add` for each unit touched, and `telo release floor` after the crawl and record-stream changes. `docs/authoring-primer.md` gains Playwright; `docs/guides/what-you-get.md` gains "browser automation with replayable sessions"; `modules/CLAUDE.md` gets a Playwright paragraph. Every new refusal that both `telo check` and the kernel enforce (`PLAYWRIGHT_JOURNAL_SHARED`, the crawl renderer contract) is twinned and added to the check/run agreement suite. Tests live in each module: manifest tests against a local fixture page, integration tests that start the server in a container and the journal's database, and a unit test per bridge for tool-list drift.

## Decisions

- **Six modules, not one.** A single module would make every client-only or agent-only app load a Node-only browser engine; the contract, local host, client, server and the two bridges each carry only what they use.
- **Remote way is a Telo-defined HTTP API.** The server must see every step to journal it; Playwright's own protocol runs the steps client-side, and Playwright MCP has no session ids, no journal and untyped output.
- **Host abstract named `Host`, backend suffix `-local`.** Follows `shell` and `durable-local`; "session" stays the term (WebDriver, Selenium, Browserbase), with descriptions saying "browser session" so hub search separates it from the auth `session` module.
- **One kind per tool, tab actions split.** A value that changes the sibling keys is a kind; the multiplexed `action` argument is kept only on the MCP wire, where agent compatibility decides.
- **Journal is a `RecordStream.Journal`.** Ownership and the log change in one atomic write, which `KvStore.Store` cannot give without a per-sequence fence and N reads per replay; no new journal abstract or backend module per database.
- **Refs journaled as locators.** Snapshot refs are not stable across reloads, so the resolved locator is recorded and a pre-replay ref is stale.
- **Step cap, no checkpoints.** The constraint says every step is replayed; a session past `maxSteps` is reopened.
- **Idle sessions are closed, not parked.** Replaying an idle session would re-run its side effects.
- **MCP default session does not survive a server restart.** The connection ends and the client starts a new one; surviving would need a change in `mcp-server`. A session opened by id does replay.
- **Code gate at the exposure boundary.** `RunCode` is opt-in at the server and in `codeTools`, not a host flag, because only a remote caller supplying code is the risk and the gate must be visible in the manifest and decide what is advertised.
- **Crawl gets its own `render` slot.** Rendering a page is a different capability from sending a request: an `Http.Client` kind that renders would break `send`'s promise (methods, redirects, streams, 304s) for every other consumer. Granularity is URL pattern on the site, because a page type is known only after a first fetch, which would fetch every rendered page twice.
- **One session per rendered fetch.** A session per run would span replicas.
- **Browsers are downloaded on first use** into a durable directory, so no manual install step at each upgrade; `executable` covers air-gapped machines.
- **Requirement, not constraint: all 25 tools are converted**, plus `OpenSession`, `ListSessions`, `GetContent`, `Session` and `RenderPage`.

## Complete example after the change

A server application holding the browsers, with replay, serving both the HTTP API and an MCP endpoint over one host (the journal and server are declared as documented by `record-stream` and `http-server`):

```yaml
kind: Telo.Application
metadata: { name: BrowserServer, version: 1.0.0 }
imports:
  Pw: oci://ghcr.io/telorun/playwright-local@<version>
  PwServer: oci://ghcr.io/telorun/playwright-server@<version>
  PwMcp:
    source: oci://ghcr.io/telorun/playwright-mcp@<version>
    resources: { host: !ref browser }
  Http: oci://ghcr.io/telorun/http-server@<version>
  Mcp: oci://ghcr.io/telorun/mcp-server@<version>
targets: [!ref server]
---
kind: Pw.Host
metadata: { name: browser }
engine: chromium
journal: !ref journal
maxSessions: 8
allowedOrigins: ["https://*.acme.example"]
---
kind: Mcp.HttpEndpoint
metadata: { name: agentEndpoint }
tools: [!ref PwMcp.tools]
```

The server application mounts `PwServer.Api` (host `!ref browser`) and `agentEndpoint` on its `Http.Server` with an `authentication:` verifier.

A scraping application on another machine drives the same browser remotely, and survives a server restart:

```yaml
kind: Telo.Application
metadata: { name: Scraper, version: 1.0.0 }
imports:
  Pw: oci://ghcr.io/telorun/playwright-client@<version>
  Http: oci://ghcr.io/telorun/http-client@<version>
targets: [!ref scrape]
---
kind: Http.Client
metadata: { name: serverClient }
baseUrl: https://browsers.acme.example/playwright
credential: !ref serverToken
---
kind: Pw.Host
metadata: { name: browser }
client: !ref serverClient
---
kind: Telo.Sequence
metadata: { name: scrape }
steps:
  - name: open
    invoke: { kind: Pw.OpenSession, host: !ref browser }
  - name: first
    invoke: { kind: Pw.Navigate, host: !ref browser }
    inputs: { session: !cel "steps.open.result.session", url: "https://shop.acme.example/" }
  # server restarts here: the next call replays open + first, then runs
  - name: next
    invoke: { kind: Pw.Click, host: !ref browser }
    inputs: { session: !cel "steps.open.result.session", target: "a[href='/catalog']" }
```

A crawl site that renders only its single-page section, everything else going through the plain client:

```yaml
kind: Crawl.Site
metadata: { name: shop }
crawler: !ref crawler
seeds: { urls: ["https://shop.acme.example/"] }
render:
  renderer: { kind: Pw.RenderPage, host: !ref browser }
  urls: ["/app/"]
pageTypes:
  - { name: page, handler: !ref indexPage }
```

A Telo AI agent gets the same browser with `toolProviders: [{ provider: !ref PwAi.tools }]`; a standard MCP client connects to the endpoint and sees `browser_navigate`, `browser_click`, `browser_snapshot` and the rest, with `browser_run_code_unsafe` absent unless `codeTools` is listed.

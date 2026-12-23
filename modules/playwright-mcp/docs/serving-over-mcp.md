# Serving browsers over MCP

> Examples assume this module is imported as `PwMcp`.

The tools go on an `Mcp.HttpEndpoint` or an `Mcp.StdioServer`. A server that holds the browsers
can offer them over MCP and over the HTTP API at once. Both faces run on one host, so they
share its sessions, its journal and its limits: a session opened by an MCP client can be driven
over HTTP, and the other way round.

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

`telo run` of it needs `TELO_HOST_SECRET_SEED` for the journal's encryption. Whoever presents a
session id may drive that session, so the mount's `authentication:` decides who reaches it.

## Tools

| Tool | Arguments besides `session` | Answers |
|---|---|---|
| `browser_session_open` | `viewport`, `userAgent`, `locale`, `timeZone`, `extraHeaders`, `replay` (no `session`) | `{ session, tabs }` |
| `browser_close` | | `{ session }` |
| `browser_navigate`, `browser_navigate_back` | `url`; none | the tab, then the page |
| `browser_click`, `browser_hover` | `target`, `element`; click also `doubleClick`, `button`, `modifiers` | the tab, then the page |
| `browser_drag` | `startTarget`, `startElement`, `endTarget`, `endElement` | the tab, then the page |
| `browser_drop` | `target`, `element`, `files`, `data` | the tab, then the page |
| `browser_type`, `browser_press_key` | `target`, `element`, `text`, `submit`, `slowly`; `key` | the tab, then the page |
| `browser_fill_form`, `browser_select_option` | `fields`; `target`, `element`, `values` | the tab, then the page |
| `browser_file_upload` | `target`, `files` | the tab, then the page |
| `browser_handle_dialog` | `accept`, `promptText` | the tab, then the page |
| `browser_resize`, `browser_emulate_media` | `width`, `height`; `colorScheme`, `reducedMotion`, `forcedColors`, `contrast`, `media` | the tab, then the page |
| `browser_evaluate` | `function`, `target`, `element` | the tab and `value`, then the page |
| `browser_wait_for` | `time`, `text`, `textGone` | the tab, then the page |
| `browser_tabs` | `action` (`list`, `new`, `close`, `select`), `tab`, `url` | the tab list, or the tab and the page |
| `browser_snapshot` | `target`, `depth`, `boxes` | the tab, then the accessibility tree |
| `browser_find` | `text` or `regex`, `maxResults` | the tab and `total`, then the matches |
| `browser_take_screenshot` | `target`, `element`, `type`, `fullPage`, `scale` (`css` when omitted), `omitBackground` | an image |
| `browser_console_messages` | `level`, `all`, `cursor`, `limit` | `{ messages, next }` |
| `browser_network_requests`, `browser_network_request` | `static`, `filter`, `all`, `cursor`, `limit`; `index`, `part` | `{ requests, next }`; one request |
| `browser_content` | `maxBytes` | `{ tab, url, title, html, response }`, `response` being `{ url, status, headers }` or null |
| `browser_run_code_unsafe` | `code` | the tab and `value`, then the page |

A call writes its answer as text holding JSON; a snapshot, and the page after an action, are a second text block.
A screenshot is an image block. A pointing argument, `target`, is a reference from the latest
snapshot (`e12`) or a Playwright selector.

Names and arguments are those of Playwright MCP, so a prompt written for it carries over,
with these differences:

- `session` is added and required everywhere but `browser_session_open`. **There is no
  default session**: the prompt has to say to open one first and to pass its id to every call.
  Two sessions are two isolated browsers, which replaces `isolatedContext`.
- No tool takes `filename`: what Playwright MCP would save is answered.
- Files are `files: [{ name, mediaType, content }]`, `content` in base64, never a path.
  `browser_file_upload` also takes a `target`.
- `browser_tabs` names a tab by `tab` (`t2`), not by `index`; the other tools act on the
  selected tab. `browser_evaluate` has no `format`.
- The console and request lists are paged by `cursor` and `limit`.
- `browser_session_open` and `browser_content` are added.

`url` is `http` or `https`. A session is closed by `browser_close`, or by the host's
`idleTimeout` when an agent forgets.

## Failures

- **The browser could not do it.** The call's result has `isError: true` and one text block
  holding `{ "code", "message", "data" }`, such as `ERR_PLAYWRIGHT_OPERATION_FAILED` with
  `data.reason: targetNotFound`. The server and the session go on. `data` leaves out the
  session, and an argument the operation refuses is named by its place (`/element (invalid)`),
  never quoted.
- **The arguments are wrong.** A missing `session`, an argument no tool has, or a
  `browser_tabs` action given the wrong ones, is the JSON-RPC error `-32602` with a message
  naming it.
- **The action worked but the page could not be read**, a dialog being open for one. The result
  is not an error: its second block says `No page snapshot:` and why.

**What `UnsafeTools` grants.** `browser_run_code_unsafe` runs the caller's script in the
process that runs the browsers, not in the page: it can read files and environment variables
and reach whatever that machine reaches. It is remote code execution for whoever can call
the tool, so list it only where every caller, and whatever text can steer a model, is trusted
that far. `browser_evaluate` runs inside the page and can do no more than the page's own scripts.

## A remote server from a Telo agent

An agent in another application reaches this server, or any MCP browser server, through
[`AiMcp.ToolProvider`](https://hub.telo.run/module/oci/ghcr.io/telorun/ai-mcp/), which discovers
the tools over an `Mcp.Client`. An agent in the same application as the host needs no server:
[`playwright-ai`](https://hub.telo.run/module/oci/ghcr.io/telorun/playwright-ai/) hands it the
same tools directly.

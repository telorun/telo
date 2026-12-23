# Playwright Server

`playwright-server` — put real web browsers behind an HTTP API, so applications on other
machines open sessions, navigate, click, type, upload files, take screenshots and read
rendered pages without a browser of their own.

`Api` is mounted on an `Http.Server` and serves the browsers of one host, whichever module
the host comes from:

```yaml
kind: Telo.Application
metadata: { name: BrowserServer, version: 1.0.0 }
imports:
  Pw: oci://ghcr.io/telorun/playwright-local@0.1.0
  PwServer: oci://ghcr.io/telorun/playwright-server@0.1.0
  Http: oci://ghcr.io/telorun/http-server@0.51.0
ports: { http: { env: PORT, protocol: http, default: 8080 } }
targets: [!ref server]
---
kind: Pw.Host
metadata: { name: browser }
engine: chromium
---
kind: Http.Server
metadata: { name: server }
listen: { port: !cel "ports.http" }
mounts: [{ path: /playwright, mount: { kind: PwServer.Api, host: !ref browser } }]
```

This one is open to whoever reaches it. [Serving browsers](docs/serving-browsers.md) shows a
server behind bearer tokens, with sessions that survive a restart.

| Key | What it sets | Omitted |
|---|---|---|
| `host` | the browser host whose sessions are served | required |
| `allowRunCode` | whether callers may run Playwright scripts in the server's process | `false` |

- **One request per operation**, `POST /playwright/sessions/{digest}/click`, and a problem
  document with a code and its data for every failure. [`playwright-client`](https://hub.telo.run/module/oci/ghcr.io/telorun/playwright-client/)
  speaks it, so an application writes the same operations as over a local browser.
- **A caller that hangs up cancels its call**, but not a replay the session is in.
- **The same host may be served twice**, by mounts with different keys and credentials, and
  used by the application itself. They share its sessions.

## More

- [Serving browsers](docs/serving-browsers.md) — authentication, running code, body limits,
  several replicas, containers.
- [The wire](docs/wire.md) — normative, with [vectors](conformance/README.md) for a client or
  a server in another language.

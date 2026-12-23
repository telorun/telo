# Playwright MCP

`playwright-mcp` — give an AI assistant or agent a real web browser over the Model Context
Protocol: open a browser session, navigate, click, type, fill forms, upload files, take
screenshots and accessibility snapshots, and read pages built by JavaScript.

The library takes the browsers as its `host` input and exports two bundles of
[`Mcp.Tools`](https://hub.telo.run/module/oci/ghcr.io/telorun/mcp-server/):

```yaml
kind: Telo.Application
metadata: { name: Browsers, version: 1.0.0 }
imports:
  Pw: oci://ghcr.io/telorun/playwright-local@0.1.0
  PwMcp:
    source: oci://ghcr.io/telorun/playwright-mcp@0.1.0
    resources: { host: !ref browser }
  Mcp: oci://ghcr.io/telorun/mcp-server@0.29.0
targets: [!ref server]
---
kind: Pw.Host
metadata: { name: browser }
engine: chromium
---
kind: Mcp.StdioServer
metadata: { name: server }
serverInfo: { name: acme-browsers, version: 1.0.0 }
instructions: Call browser_session_open first and pass its `session` to every other browser tool.
tools: [!ref PwMcp.Tools]
```

| Export | Holds |
|---|---|
| `Tools` | the 26 browser tools |
| `UnsafeTools` | `browser_run_code_unsafe` alone |

**What `UnsafeTools` grants.** `browser_run_code_unsafe` runs the caller's script in the
process that runs the browsers, not in the page: it can read files and environment variables
and reach whatever that machine reaches. It is remote code execution for whoever can call
the tool, so list it only where every caller, and whatever text can steer a model, is trusted
that far. `browser_evaluate` runs inside the page and can do no more than the page's own scripts.

The host may be any: [`playwright-local`](https://hub.telo.run/module/oci/ghcr.io/telorun/playwright-local/)
runs the browsers in the application,
[`playwright-client`](https://hub.telo.run/module/oci/ghcr.io/telorun/playwright-client/) drives
those of a server.

## More

- [Serving browsers over MCP](docs/serving-over-mcp.md) — an HTTP endpoint beside the HTTP API,
  the tools and their arguments, failures, and reaching a remote server from a Telo agent.

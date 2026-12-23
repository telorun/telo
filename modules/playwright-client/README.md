# Playwright Client

`playwright-client` — drive a real web browser that runs on another machine. `Host` reaches
a browser server over HTTP and carries out the operations of the
[`playwright`](https://hub.telo.run/module/oci/ghcr.io/telorun/playwright/) module there:
navigate, click, type, fill forms, upload files, read rendered pages, take screenshots. One
import brings the host and every operation, and no browser.

```yaml
kind: Telo.Application
metadata: { name: Scraper, version: 1.0.0 }
imports:
  Pw: oci://ghcr.io/telorun/playwright-client@0.1.0
  Http: oci://ghcr.io/telorun/http-client@0.28.0
secrets: { serverToken: { env: BROWSER_SERVER_TOKEN, type: string } }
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
  - { kind: Pw.Session, metadata: { name: shop }, host: !ref browser }
steps:
  - name: open
    invoke: { kind: Pw.Navigate, host: !ref browser }
    inputs: { session: !cel "resources.shop.status.session", url: "https://shop.acme.example/" }
  - name: page
    invoke: { kind: Pw.GetContent, host: !ref browser }
    inputs: { session: !cel "resources.shop.status.session" }
outputs: { html: !cel "steps.page.result.html" }
```

The server is an application mounting
[`PlaywrightServer.Api`](https://hub.telo.run/module/oci/ghcr.io/telorun/playwright-server/).
It holds the sessions and replays them after a restart of its own; this host keeps nothing.

| Key | What it sets | Omitted |
|---|---|---|
| `client` | the `Http.Client` requests go through: address, credential, TLS, proxy | required |
| `timeout` | how long the server may take to answer one call, waiting in the queue and replaying included; the call's own `timeout` is added | `2m` |

- **An operation that changes the page is sent exactly once**, whatever `retry` the client
  sets ([docs/calls.md](docs/calls.md)).
- **A failure is the server's own**, with the code and `data` a local browser would give,
  or one of three that say how the request itself ended.
- **`valueType` is checked here**, in the application: a script's value of another shape is
  `ERR_OUTPUT_INVALID`, as over a local browser.

## More

- [How a call is sent](docs/calls.md) — retries, time limits, cancellation, failures of the
  connection.

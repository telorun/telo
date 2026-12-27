# Playwright Local

`playwright-local` — run a real web browser inside the application. `Host` opens
Chromium, Firefox or WebKit on the machine the application runs on and carries out the
operations of the [`playwright`](https://hub.telo.run/module/oci/ghcr.io/telorun/playwright/)
module: navigate, click, type, fill forms, upload files, read rendered pages, take
screenshots. One import brings the host and every operation.

```yaml
kind: Telo.Application
metadata: { name: Prices, version: 1.0.0 }
imports: { Pw: oci://ghcr.io/telorun/playwright-local@0.1.0 }
targets: [!ref readPrices]
---
kind: Pw.Host
metadata: { name: browser }
engine: chromium
---
kind: Telo.Sequence
metadata: { name: readPrices }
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

The first session downloads the browser and starts it. Set `executable` to use one that
is installed ([docs/browsers.md](docs/browsers.md)).

## Host

One browser runs per host, without a window. It starts at the first session, serves them
all, each isolated from the others, and is started again when it ended.

| Key | What it sets | Omitted |
|---|---|---|
| `engine` | `chromium`, `firefox` or `webkit` | required |
| `executable` | the browser to start: a channel (`chrome`, `chrome-beta`, `chrome-dev`, `chrome-canary`, `msedge`, `msedge-beta`, `msedge-dev`, `msedge-canary`; `engine: chromium` only) or `{ path }` | downloaded |
| `journal` | a `RecordStream.Journal` sessions are recorded in and replayed from ([docs/replay.md](docs/replay.md)) | a session is lost with its browser |
| `allowedOrigins`, `blockedOrigins` | the origins pages may load from ([docs/origins.md](docs/origins.md)) | everything |
| `egress` | the destinations the browser may connect to, judged on the address it is connected to ([docs/origins.md](docs/origins.md#addresses)) | everything |
| `timeout` | how long an operation naming none may take | `30s` |
| `idleTimeout` | how long an unused session is kept | `30m` |
| `absoluteLifetime` | how long any session is kept | `24h` |
| `maxSessions` | sessions open at once; one more is `ERR_PLAYWRIGHT_HOST_OVERLOADED` | 16 |
| `maxQueued` | calls waiting on one session; one more is `ERR_PLAYWRIGHT_SESSION_OVERLOADED` | 8 |
| `maxSteps` | recorded steps of one session; one more is `ERR_PLAYWRIGHT_SESSION_LIMIT` | 1000 |
| `maxUploadBytes` | bytes of files in one session's recorded steps, likewise | 10485760 |

Each session costs the memory of a browser window. `maxSessions` is what keeps a busy
application from running out of it.

## What the module asks for

| Need | For | Answered by |
|---|---|---|
| `browsers`, a `Telo.DurableDirectory` | a host with no `executable` | `TELO_HOST_STATE_DIR`, which `telo run` sets |
| `encryptionKey`, a `Telo.GeneratedSecretKey` | a host with a `journal` | `TELO_HOST_SECRET_SEED` |

Both are optional. A host missing the one it uses is refused at start, with
`ERR_PLAYWRIGHT_BROWSER_UNAVAILABLE` or `ERR_PLAYWRIGHT_ENCRYPTION_KEY_MISSING`.

## Behaviour worth knowing

- **An action is waited out.** An operation that changes the page answers once the page
  it opened has loaded and the requests it sent are done, for about five seconds at most.
  For anything later, use `Pw.WaitFor`.
- **A dialog stops its page.** The operation that opened it answers at once; until
  `Pw.HandleDialog` answers the dialog, others on that tab fail with reason `dialogOpen`.
- **`Pw.RunCode` runs in this process**, with everything the application may do, `egress` and
  the origin rules not binding it. One that
  overruns its `timeout` fails; what it had started may go on in the background.
- **Pages cannot save files**, and one step hands over at most 50 MiB of them.

## More

- [Choosing and installing a browser](docs/browsers.md) — downloads, machines without
  network, containers.
- [Replaying sessions](docs/replay.md) — the journal, the key, replicas.
- [Limiting where pages go](docs/origins.md) — origins, and addresses for pages a stranger chose.

# Serving browsers

> Examples assume this module is imported as `PwServer`.

A server holds the browsers, their sessions and their journal; applications on other
machines drive them through [`PlaywrightClient.Host`](https://hub.telo.run/module/oci/ghcr.io/telorun/playwright-client/)
or [the wire](wire.md) itself.

```yaml
kind: Telo.Application
metadata: { name: BrowserServer, version: 1.0.0 }
imports:
  Pw: oci://ghcr.io/telorun/playwright-local@0.1.0
  PwServer: oci://ghcr.io/telorun/playwright-server@0.1.0
  RecordStreamSql: oci://ghcr.io/telorun/record-stream-sql@0.15.0
  SQLite: oci://ghcr.io/telorun/sqlite@0.20.0
  Http: oci://ghcr.io/telorun/http-server@0.51.0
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
idleTimeout: 20m
allowedOrigins: ["https://*.acme.example"]
---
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
```

## Who may call

**A mount without `authentication:` is open to whoever reaches it.** The API has no check of
its own: the mount entry's `authentication:` and `authorization:` stand before every request.

- **A token names the mount it is for.** With `audience: !cel "[resource]"` the audience is
  the mount's own address, so the issuer mints one token for `…/playwright` and another for
  `…/playwright-admin`, and the first opens nothing at the second.
- **A session id is a credential too.** Whoever may call the mount and holds an id drives
  that session. Callers that must not reach each other's sessions get mounts of their own,
  each over its own host.
- **Addresses hold no id.** The path names a session by its digest, and the id travels in
  the header `Playwright-Session-Id`. A proxy that logs request headers leaves that one
  out, as it does `Authorization`.
- **Limit where pages go.** An exposed browser reaches everything its machine does: set
  the host's `egress`, `[public]` keeping it off this machine and its private networks, and
  `allowedOrigins` where the sites are known.

`allowRunCode` lets callers run Playwright scripts in the server's own process, with all it
may do. It is off unless set, and `run-code` then answers
`ERR_PLAYWRIGHT_RUN_CODE_DISABLED`. Give it a mount and a token of its own, as above.
`evaluate` is always served: it runs inside the page.

## Large requests

Uploads and arguments are bound by the server's `maxBodyBytes`, 1 MiB unless set. A larger
body is refused with `413`, which a client raises as `ERR_PLAYWRIGHT_HOST_REFUSED`. Raise it
to what the largest upload needs, and not above it, since an upload is held in memory:

```yaml
kind: Http.Server
metadata: { name: server }
listen: { port: !cel "ports.http" }
maxBodyBytes: 20971520
```

## Several replicas

**Route on the session.** A session's browser is in one replica, so whatever balances the
load must send every request with one `{digest}` segment of the path
(`/playwright/sessions/{digest}/…`) to the same one, by a hash of that segment or an
affinity keyed on it. The caller mints the id, so the open already goes where the later
calls will.

- Without such a rule calls answer `421`, `ERR_PLAYWRIGHT_SESSION_MISDIRECTED`. **No step is
  ever performed twice** for it.
- All replicas share the journal, the encryption key and the host's name and `engine`.
- A replica that is stopped in good order hands its sessions over: the next call replays
  them wherever it lands. After a crash that waits for the journal's `writerTimeout`.
- Closing works on any replica. A client that keeps getting `421` closes the session and
  opens a new one.
- Without a journal nothing is handed over, and another replica answers
  `ERR_PLAYWRIGHT_SESSION_NOT_FOUND`.

A proxy's own time limit must be longer than the slowest call, a replay included, and it
must not send a `POST` again by itself.

## In a container

A slim image lacks both a browser and the system libraries one needs. Install the
distribution's Chromium in the image and name it with the host's `executable`; the image,
the init process and the fonts are described under
[choosing and installing a browser](https://hub.telo.run/module/oci/ghcr.io/telorun/playwright-local/),
in `docs/browsers.md` of `playwright-local`. For the server:

```yaml
kind: Pw.Host
metadata: { name: browser }
engine: chromium
executable: { path: /usr/bin/chromium }
```

- Set `TELO_HOST_SECRET_SEED`, the same on every replica, for a host with a `journal`.
- Put the journal in a database all replicas reach, or on a volume for a single one.
- Give the container memory for `maxSessions` browser windows, and time to stop: it closes
  its browsers and releases its sessions first.

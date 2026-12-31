# Log events

`Http.Server` emits a fixed set of log events. This is a **contract of the kind,
not of the Node implementation**: the same `Telo.Definition` can carry a
`pkg:cargo` controller beside the `pkg:telo/local/js` one, and both must produce
records a single consumer can read.

What is normative here is the **`event_name` and the attributes**. The message
text is not: it is human prose, it differs per framework, and nothing should
match on it.

## Events

| `event_name` | Severity | When | Attributes |
| --- | --- | --- | --- |
| `http.server.started` | `info` | the socket is accepting connections | `server.address`, `server.port`, `url.scheme`, `url.full` (the socket's URL, as `status.localUrl`), and `server.socket.supplied_by` (`kernel` or `host`) when it serves a held socket ([held sockets](host-supplied-sockets.md)), whose address `server.address` then is |
| `http.server.address_unavailable` | `warn` | `listen.address` is a hostname and one address it resolves to has no interface on this host (`EADDRNOTAVAIL`, `EAFNOSUPPORT` — `::1` where IPv6 is off); the server listens on the others, and fails to start when none binds | `server.address` (the resolved address), `server.port`, `error.type`, `error.message` |
| `http.server.request.started` | `debug` | a request has been received | `http.request.method`, `http.route`, `url.path`, `telo.unit.id` |
| `http.server.request` | by [how the request ended](#the-request-record) | the response has closed, whether or not it completed | `http.request.method`, `http.route`, `http.response.status_code`, what was added with `Log.setUnitAttributes`, `telo.unit.id`, `telo.unit.outcome`, `telo.unit.duration`, `error.type`, `telo.cancellation.reason`, and the deciding error as `err` |
| `http.server.request.failed_after_close` | `error` | a failure nothing answered for was raised after the request's record was written | `error.type`, `telo.unit.id`, and the failure as `err` |
| `http.server.access_check.unavailable` | `warn` | a mount's credential source, verifier, policy or throttle budget store threw, so the request is answered 503 | `httpserver.access.stage` (`source`, `verifier`, `policy`, `throttle`; a failed settle beside a verifier that threw adds `httpserver.access.throttle.settle_failed` and `httpserver.access.throttle.settle_error`), `httpserver.access.resource` (`<kind>/<name>`), `error.type` (the thrown code), `error.message` |
| `http.server.forwarded_certificate.unreadable` | `warn` | a request's `forwardedClientCertificate` header held no readable certificate, and the request reads `request.clientCertificate` as `null` | `httpserver.forwarded_certificate.header`, `httpserver.forwarded_certificate.format`, `error.message` |
| `http.server.tls_handshake.failed` | `info` | a TLS connection closed before it was served: a handshake error, the 120-second handshake timeout, the peer hanging up mid-handshake, or a client certificate refused under `clientCertificate: required` | `network.peer.address`, `network.peer.port`, `server.port`, `error.type`, `error.message` |
| `http.server.stopped` | `info` | the server has closed | `server.address`, `server.port` |

HTTP attribute names are OpenTelemetry semantic conventions; the `telo.unit.*`
names are Telo's. A request is one unit of work:
`telo.unit.id` is on every line logged while it was handled — the server's, the
handlers' and those of imported libraries — with tracing off as much as on.

`http.server.tls_handshake.failed` is `info` for the reason a 4xx is (below): a
client that cannot complete a handshake is ordinary traffic. Its `error.type` is
the TLS error's code (`ERR_SSL_HTTP_REQUEST` for plain HTTP sent to the TLS
port, `ERR_TLS_HANDSHAKE_TIMEOUT`, `ECONNRESET` for a peer that hung up), the
certificate verification code for a refused certificate
(`UNABLE_TO_VERIFY_LEAF_SIGNATURE`, `CERT_HAS_EXPIRED`, …), or
`ERR_SSL_PEER_DID_NOT_RETURN_A_CERTIFICATE` when none was presented. A
connection still in its handshake when the server stops is closed without one.

`telo.unit.duration` is **seconds, as a double**.

## The request record

One record per request, written when the raw response closes — a streamed and a
hijacked reply included — and also when the client leaves or the server cuts the
response off. It carries the request's opening attributes, what was added to it
while it was handled, and how it ended. `error.type` is on a `rejected` or
`failed` request: the deciding error's code, or its class name when it has none.
It names the cause, while `err` is the runtime's wrap of an uncoded failure, the
original as its `cause`.

| How the request ended | `telo.unit.outcome` | Severity |
| --- | --- | --- |
| Answered, no error decided it | `ok` | `info`, `error` for a 5xx |
| A coded error, a refusal of the body, or an uncoded error answered with a 4xx | `rejected` | `info`; `error` for a 5xx, or when nothing claimed the error |
| An uncoded failure | `failed` | `error` |
| The client left, with no earlier error (`telo.cancellation.reason: client-disconnect`) | `cancelled` | `info` |
| A cancellation reported before the response closed, its error on the record | `cancelled` | `info` |

The message is "Request completed" for a response that completed and "Request
aborted" for one that never did; the outcome and severity say who ended it.

An error is **claimed** when something had a deliberate answer for it — a
`catches:` entry, a validation or access refusal, a mount's own status mapping —
and **unclaimed** when it was answered as a crash is. The server's own 5xx
problem is unclaimed, and so is a streamed reply's failure: a reply whose source
drops is an `error` record though its status is 200 and the client received a
well-formed stream ending in an error frame. A deciding error a `catches:` entry
rendered is still the record's `err`. A handler's error is printed once, here.

A failure raised after the record was written — a handler that crashes after its
client left — gets one `http.server.request.failed_after_close` record with the
same `telo.unit.id`, when it is unclaimed or `failed`. A cancellation, a claimed
error and a 4xx get none.

A received-side record carries no outcome and would double the default-visible
volume, so `http.server.request.started` is `debug`: its one use is a request
that **hangs** and never completes.

## Why `http.route` and not `url.path`

`http.route` is the matched template (`/todos/:id`). It is low-cardinality, which
is what an access log is aggregated on, and it is what OTel requires on server
spans. `url.path` is the concrete path, so it carries ids — higher cardinality
and a mild PII vector in a record that is on by default. It rides at `debug`.

**4xx stays `info` on purpose.** A 404 or a 401 is ordinary traffic; promoting it
would make a scanner walking random URLs read as an incident.

## Turning it off

There is no `logger:` field. The request record is judged as any log call of the
server is: by the `logging.level` of the module that **declares** the server, then
redaction, sampling and each sink's `level`. A server the root declares follows
the root's `logging.level`; a level on the `Http` import does not quiet it. At
`warn` a 200 writes nothing and a 500 still writes its record:

```yaml
logging:
  level: warn
```

### Per mount

That threshold governs a whole module instance, and one `Http.Server` is a single
resource in a single scope — so it cannot quieten `/health` while leaving `/api`
alone. A mount entry takes its own `logging.level` for exactly that:

```yaml
mounts:
  - path: /health
    mount: !ref Health
    logging:
      level: warn        # a healthy poll leaves no record
  - path: /api
    mount: !ref Api      # unchanged: follows the scope threshold
```

Request records of ordinary traffic are `info`, so **`warn` is how a mount goes quiet.** It is a
level rather than a boolean, so it also works in the other direction — put
`debug` on one mount you are investigating and leave the rest at `info`.

A request belongs to the mount with the longest `path` its own path is at or beneath,
query string aside. That mount's level applies, and a mount that states none follows
the scope threshold: under `/` at `warn`, an `/api` mount without a level still writes
its records. Mounts sharing one `path`, split by `hostnames`, use the most verbose
level among them.

A **5xx from a quietened mount still surfaces**, because it is logged at `error`.
That is what makes this safe to reach for on a health check: you stop hearing
about the polling, not about the endpoint failing.

The same applies to an `Http.Static` mount serving a built SPA, which otherwise
emits a record per asset.

**What it gates:** only the records the *server* emits for that mount — the
request, request-received and failed-after-close records; the request's span and
its attributes are unaffected. A handler's own records follow its own
module's level, so a `Sql.Command` debug line inside a quietened health check is
unaffected. Gating a request's whole dynamic extent would need a per-invocation
threshold override; it is a compatible extension if it is ever wanted.

## Implementing this kind in another language

Open one unit of work per request and settle it when the response closes, emitting the same events:

- **Rust** — a `tower` layer, or `axum`'s `TraceLayer` with its own `on_response`.
- **Go** — an `http.Handler` wrapper around the mux.

Both cases follow the same rule as the Node controller: **disable the
framework's own request logging** and emit from the middleware, so the record's
shape is this kind's contract rather than the framework's.

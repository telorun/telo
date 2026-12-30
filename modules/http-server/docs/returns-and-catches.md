---
description: "HTTP route outcome mapping: returns and catches lists with per-MIME content maps, CEL when: conditions, Accept-header negotiation, and stream-mode encoders."
sidebar_label: returns & catches
---

# `returns:` and `catches:`

> Examples below assume the `http-server` module is imported with an `imports:` entry under alias `Http`. Kind references (`Http.Api`, `Http.Server`, …) follow that alias.

Every route in an `Http.Api` defines two outcome lists:

- `returns:` — rendering rules for values the handler resolved with.
- `catches:` — rendering rules for structured `InvokeError` throws from the handler.

Plain `Error` / `RuntimeError` throws (operational failures) skip `catches:` entirely and are answered with the bare problem of their status (see [Problem details](#problem-details)). This keeps domain failures distinct from infrastructure failures.

## Per-entry shape

```yaml
returns:
  - status: <int>            # required
    when: <CEL>              # optional — entry is selected if truthy
    mode: buffer | stream    # optional, default buffer
    headers:                 # optional — entry-level; never Content-Type or Set-Cookie
      <Header-Name>: <CEL or string>
    cookies:                 # optional — one Set-Cookie line each, in order
      - cookie: <ref to an HttpDispatch.Cookie>
        value: <CEL or string>         # optional, cookie-octets
        maxAge: <CEL or duration>      # optional; zero or less clears it
        expires: <CEL or timestamp>    # optional
    content:                 # required when status carries a body; omit for 204/304
      <media-type>:
        # buffer-mode value fields:
        body: <CEL or object>
        schema: <JSON Schema>
        # stream-mode value field:
        encoder: <ref to a Codec.Encoder>
        # per-media-type header overrides (merge over entry-level; per-MIME wins):
        headers:
          <Header-Name>: <CEL or string>
```

### Single buffer response

```yaml
returns:
  - status: 200
    content:
      application/json:
        body: { message: !cel "result.greeting" }
        schema: { type: object, properties: { message: { type: string } } }
```

A `HEAD` of a stream route answers with the status and headers alone: the stream is closed after at most one read.

### Single stream response (NDJSON)

```yaml
returns:
  - status: 200
    mode: stream
    content:
      application/x-ndjson:
        encoder: { kind: Ndjson.Encoder }
```

### Negotiated stream response

```yaml
returns:
  - status: 200
    mode: stream
    content:
      application/x-ndjson:
        encoder: { kind: Ndjson.Encoder }
      text/event-stream:
        encoder: { kind: App.PartEvents }
        headers: { Cache-Control: "no-cache" }
      text/plain; charset=utf-8:
        encoder: { kind: PlainText.Encoder }
```

Every entry is handed the same stream, so an encoder that needs records of its own shape owns that shaping. `Sse.Encoder` writes `Sse.Frame` records (`{ data, event?, id?, retry? }`); `App.PartEvents` above is a kind extending `Codec.Encoder` whose body maps each record to a frame with `Stream.Map` and pipes the frames through `Sse.Encoder` — the pattern is in `modules/http-server/tests/text-stream-via-http.yaml`.

The `Accept` header decides which key wins (see [Content negotiation](#content-negotiation) below).

### Empty response (204, 304)

```yaml
returns:
  - status: 204
    when: !cel "result == null"
    # no `content:` block — status only
```

### Catches entry

```yaml
catches:
  # No body: the entry renders its default problem.
  - when: !cel "error.code == 'UNAUTHORIZED'"
    status: 401
    content:
      application/problem+json: {}
  # A body of its own, reshaping the default problem.
  - status: 500 # catch-all for any declared code not matched above
    content:
      application/json:
        body:
          message: !cel "problem.detail"
          code: !cel "problem.code"
```

`catches:` are buffer-mode only — by the time a catch fires the response is committed pre-stream and there's no upstream iterable to feed an encoder.

**An entry with no `body:` renders its default problem**, sent as `application/problem+json`. That key is the only one that may omit `body:` — every other key of a `catches:` entry's `content:` must write one, and `telo check` refuses a bodiless `text/plain` or `application/json` entry, since it would claim a media type its default problem does not have. An entry with no `content:` sends no body.

**The key is any media type, and editors suggest the common ones.** The `content:` map declares its known keys as `propertyNames.examples` — `application/json`, `application/problem+json`, `text/plain`, `text/html`, `text/event-stream`, `application/octet-stream`, `application/xml`, `application/x-ndjson`, `text/csv` — so completion offers them without closing the set. Any other valid media type (a vendor type, a parameterised one) is accepted exactly as before; `examples` carries no validation.

## Content negotiation

When a `returns:` entry's `content:` map has multiple keys, the dispatcher picks one per RFC 9110 §12.5.1:

1. Filter `returns:` entries by `when:` (existing behaviour).
2. From the matched entry's `content:` map, filter keys by `Accept` header:
   - q-values respected; `q=0` excludes.
   - Wildcards (`text/*`, `*/*`) supported.
   - Highest q-value wins.
   - Tie-break: declaration order of keys in the `content:` map.
3. No key matches → `406 Not Acceptable`, a problem with `code: ERR_NOT_ACCEPTABLE` and the available media types in `data.available`.
4. No `Accept` header (or only `*/*`) → first key in declaration order.

**An error is never refused for `Accept`.** A `catches:` entry negotiates the same way, but when none of its keys matches the `Accept` header it renders its FIRST key instead of a 406 — a client that asked for `application/json` still learns what went wrong.

**Single-key maps still negotiate.** If the only declared key is `application/json` and the client sends `Accept: image/png`, the response is `406 Not Acceptable` (RFC 9110 §15.5.7). This is a deliberate behaviour change vs. the legacy single-`body` shape, which always sent the response regardless of `Accept`. Authors who want to ignore `Accept` entirely can declare `*/*` as a key — but typically you want the matrix response.

**Parameter handling.** Accept entries and content keys are matched on the type/subtype only — anything after the first `;` (e.g. `charset=utf-8`, `q=0.9`) is ignored for matching purposes (q-values are still parsed for ranking). This means `Accept: text/plain; charset=ascii` matches `content: { 'text/plain; charset=utf-8': ... }` — Telo doesn't enforce parameter-level preferences. Authors who need stricter matching should declare distinct keys per parameter combination.

## Rules

- **CEL context.** `returns:` entries see `{ result, request }`. `catches:` entries see `{ error, problem, request }` — `error` is `{ code, message, data, displayMessage }`, `displayMessage` the display message's record (`{ text, context, lang, computed }`, unformatted) or null, and `problem` is the default problem that entry would render, readable in its `when:` as well as its body. Cross-channel references (`result.*` in `catches:`, `error.*` in `returns:`) are rejected by the analyzer.
- **Stream-mode `when:`.** `result.*` is unavailable in stream-mode `when:` — the handler result is an unconsumed `Stream<...>`; iterating it to evaluate the predicate would either fail or consume the stream before bytes flow to the response. Reference only `request.*`. Load-time validator rejects violations.
- **`Content-Type` and `Set-Cookie` are forbidden in `headers:`.** The matched `content[mime]` map key is the only Content-Type source, and `cookies:` the only Set-Cookie one, so a cookie's attributes are always checked. Either one in `headers:` (entry level or per MIME type, case-insensitive) is refused by `telo check` and when the router is created.
- **Cookies.** `cookies:` sits at entry level, on `returns:` and `catches:` alike, because a cookie does not vary by media type. A cookie's attributes come from its declaration; only `value`, `maxAge` and `expires` are per response. See [cookies](cookies.md).
- **`body` and `encoder` are mutually exclusive.** A `content[mime]` value uses `body` (buffer mode) or `encoder` (stream mode), never both.
- **Matching.** Both lists are scanned top-to-bottom. The first entry whose `when:` evaluates truthy wins. The first entry with no `when:` is the list's catch-all; entries following it are unreachable and rejected by the analyzer.
- **`returns:` is required.** Every route must define at least one `returns:` entry. `catches:` is optional when the handler's declared throw union is empty, or when a scope list covers it.
- **Streams on `returns:` only.** `mode: stream` is forbidden on `catches:` entries.
- **Unmatched `InvokeError`.** When no `catches:` entry at any level matches and no catch-all is present, the server answers `500` with the error's problem — except an access refusal, answered with its own status (below).

## Scope lists: the router and the server

Error rendering is usually a property of a whole API rather than of one route, so
`Http.Api` and `Http.Server` each accept a `catches:` list of their own. They form a ladder
with the route's:

**A route's entries are tried first, then its router's, then the server's, and a throw no
entry claims is answered with its 500 problem.**

```yaml
kind: Http.Server
metadata: { name: server }
listen:
  port: !cel "ports.http"
# Applies to every mount, and to notFoundHandler.
catches:
  - when: !cel "error.code == 'UNAUTHORIZED'"
    status: 401
    content: { application/problem+json: {} }
mounts:
  - mount: !ref ordersApi
---
kind: Http.Api
metadata: { name: ordersApi }
# Applies to every route of this router.
catches:
  - when: !cel "error.code == 'NOT_FOUND'"
    status: 404
    content:
      application/json:
        body: { error: !cel "error.code", path: !cel "request.path" }
routes:
  - request: { path: /orders/{id}, method: GET }
    handler: !ref getOrder
    returns:
      - status: 200
        content: { application/json: { body: !cel "result" } }
    # This route alone renders NOT_FOUND differently. UNAUTHORIZED still comes
    # from the server.
    catches:
      - when: !cel "error.code == 'NOT_FOUND'"
        status: 404
        content:
          application/json:
            body: { error: not_found, id: !cel "request.params.id" }
```

- **Fall-through is per entry, not per list.** A route that declares one entry has not opted
  out of everything else its scopes render — only of the codes its own entries match.
- **A route catch-all is a deliberate full override.** An entry with no `when:` makes the
  router's and the server's lists unreachable for that route. The rule that entries after a
  catch-all are unreachable stops at the list boundary, so this is not a diagnostic.
- **`request` is typed by level.** A route entry sees `request.query` / `body` / `params`
  from that route's own `request.schema`. A router or server entry sees `path`, `method` and
  `ip` only — there is no single route to type the rest from, so reaching for
  `request.params.id` there is a `CEL_UNKNOWN_FIELD` error rather than a run-time unknown
  variable.
- **`error.data` and `problem.data` are typed by the entry.** Inside one entry both are the
  `data` the codes that entry matches declare — the codes its `when:` names, or every code
  the list can see for a catch-all or a `when:` that names none — intersected when there are
  several. A misspelled field is a `CEL_UNKNOWN_FIELD` error, and an editor completes the
  declared ones. A `when:` proves which codes it renders by comparing `error.code` or
  `problem.code` with code literals (`==`, `in [...]`, joined by `||`); either spelling
  covers the code. Every catch list of this module — a route's, a router's, the server's, a
  guard's and `notFoundHandler`'s — declares these bindings, marked
  `x-telo-caught-member: code` / `data` in its context, which is what both readings follow.
- **The server's list reaches every mount**, including an `Mcp.HttpEndpoint` or a
  third-party one, because an unclaimed throw leaves the mount rather than being rendered
  inside it. It also covers `notFoundHandler` and every mount's `guard`, whose own entries
  are tried first.
- **A mount's `guard.catches` is a rung of its own**, beside the mount rather than above
  its routes: a guard throw is rendered by `guard.catches`, then the server's list, then
  the 500 problem — a route's or router's entries never see it, because the route
  has not run. Its entries see `request.headers` / `query` / `path` / `method` / `ip`. See
  [Mount guards](mount-guard.md).
- **Non-`InvokeError` failures skip every list.** A catch entry keys on `error.code`; a plain
  `Error` has none, so it is answered with the bare problem of its status.
- **A body over `maxBodyBytes` is not catchable.** Its 413 (`ERR_REQUEST_BODY_TOO_LARGE`) is
  the server's own answer: no rung of the ladder sees it, a catch-all included, and an entry
  naming the code is `UNDECLARED_THROW_CODE`. See [Request bodies](request-bodies.md).

### The server's access refusals

A mount's [authentication and authorization](authentication.md) refuse a request
with one of five codes, which the server raises into the route's, the router's
and its own `catches:` (`x-telo-catches-for: { slot, raises }`):
`ERR_HTTP_UNAUTHENTICATED` (401, `data: { reason }`),
`ERR_HTTP_AUTHENTICATION_THROTTLED` (429, `data: { retryAfter }`, answered with `Retry-After`), `ERR_HTTP_FORBIDDEN` (403,
`data: { requiredScopes? }`), `ERR_HTTP_CROSS_ORIGIN_REFUSED` (403) and
`ERR_HTTP_ACCESS_CHECK_UNAVAILABLE` (503, `data: { stage }`).

- **Any list may name them** in a proving `when:`, and `error.data` / `problem.data`
  are typed from their `data` in an entry naming them.
- **A catch-all renders them where they can arrive**, so there it is typed by them
  too: on a route whose own or whose mount's `authentication` / `authorization`
  is present, on the router's and the server's list above it, and on every list
  of an exported router. Elsewhere it keeps the typing of what the handler throws.
- **No route owes their coverage**: a code no entry claims is answered with its
  own status and problem, not with the 500.
- **They are rendered before the body is parsed**, so `request.body` is null in an
  entry rendering one, and `request.principal` is null for a 401. In every
  `catches:` list `request.principal` is nullable.

### Coverage

`UNCOVERED_THROW_CODE` is asked **once per route** (and once per `guard` and
`notFoundHandler`), over the site's own entries plus every scope enclosing it — so a route
that declares no `catches:` under a router that renders everything reports nothing. The same goes for the unbounded-union rule: one catch-all at the
server satisfies it for every mounted route.

A router mounted on several servers is covered for a code only when every server renders it, and the verdict is per code: one server may render it with an entry whose `when:` names the code and another with a catch-all.

Each list is still checked against its own denominator. A route's is its handler's declared
throw union; a scope list's is everything that resource drives — its routes' handlers, and,
for a server, those of every mount. So an entry naming a code nothing can throw is reported
at that entry's own path, wherever it is written.


## Problem details

Every error response the server builds itself is an RFC 9457 problem, sent as
`application/problem+json`. A `catches:` entry with its own `body:` renders what it writes
instead.

| Member | Content |
|---|---|
| `type` | Always `"about:blank"`: the `code` is the failure's identity. |
| `title` | The registered reason phrase of the status (RFC 9110's for the codes it defines, `Not Found`, `Content Too Large`). Never localized; absent for an unregistered status. |
| `status` | The status code. |
| `detail` | The error's display message — the `displayMessage` its code declares (`throws.codes.<CODE>.displayMessage`), its `throw` step wrote, or the built-in one of an ambient code — formatted in the language it is written in with the error's `data` as its values. Present only when the error has one. |
| `code` | The error's code. |
| `data` | The error's `data`, unchanged. Absent when the error carries none. |

The developer `message` is never part of a problem: it stays in the log record and the
trace. Members appear in this order.

**When the server answers with a problem:**

- **An access refusal no rung claims** — `401`, `403`, `429` or `503`, code `ERR_HTTP_UNAUTHENTICATED`,
  `ERR_HTTP_AUTHENTICATION_THROTTLED`, `ERR_HTTP_FORBIDDEN`, `ERR_HTTP_CROSS_ORIGIN_REFUSED` or `ERR_HTTP_ACCESS_CHECK_UNAVAILABLE`
  ([Authentication and authorization](authentication.md#refusals)).
- **A throw no rung claims** — `500`, all six members the error has.
- **A `catches:` entry with no `body:`** — the entry's status, the error's problem.
- **A body over `maxBodyBytes`** — `413`, code `ERR_REQUEST_BODY_TOO_LARGE`, `data:
  { maxBodyBytes, contentLength? }` ([Request bodies](request-bodies.md)).
- **A host no mount serves, under `unknownHosts: reject`** — `421`, code
  `ERR_HOST_NOT_SERVED`, `data: { host }` ([Host routing](host-routing.md)).
- **A `returns:` entry no representation of which `Accept` admits** — `406`, code
  `ERR_NOT_ACCEPTABLE`, `data: { available }`, no `detail`.
- **A request its route's `request.schema` refuses** — `400`, code `ERR_INPUT_INVALID`,
  `detail` that code's built-in text, and the findings in `data.issues`, below.
- **A failure with no code** — a crash, or the framework refusing a malformed request (an
  unparseable body `400`, an unsupported media type `415`) — exactly `{ type, title,
  status }`: `500`, or the framework's own 4xx.
- **A request no route matches**, including one whose path holds a percent-escape that
  does not decode (`/items/%ZZ`), when the server declares no `notFoundHandler` — `404`,
  exactly `{ type, title, status }`.

`detail` is the text in its source language; a module with no `lang:` writes in `und`.

**The validation findings.** `data.issues` holds one entry per finding, each exactly
`{ pointer, keyword, params }`, and no prose:

- `pointer` is a JSON Pointer into the request as CEL reads it: `/body/month`,
  `/body/items/0/name`, `/query/sort`, `/params/id`, `/headers/x-api-key`, `/cookies/session`. For a missing
  (`required`) or undeclared (`additionalProperties`) property it names that property.
- `keyword` and `params` come from one closed vocabulary — the JSON Schema keywords the
  validators report, each with the names of its params: `type` (`type`), `required`
  (`missingProperty`), `additionalProperties` (`additionalProperty`), `enum`
  (`allowedValues`), `const` (`allowedValue`), `format` (`format`), `minimum` / `maximum` /
  `exclusiveMinimum` / `exclusiveMaximum` (`comparison`, `limit`), `multipleOf`
  (`multipleOf`), `minLength` / `maxLength` / `minItems` / `maxItems` / `minProperties` /
  `maxProperties` (`limit`), `pattern` (`pattern`), `uniqueItems` (`i`, `j`),
  `propertyNames` (`propertyName`). Anything else is `invalid`, with no params. A value of a
  Telo value type that does not read (`Telo.Timestamp` text that is no instant) is
  `format`, `params: { format: Telo.Timestamp }`.
- A body refused inside a union (`oneOf` / `anyOf`) reports the findings of the branch
  the body meant, decided as `telo check` decides it — never one finding per branch
  tried.

The vocabulary is data in `sdk/issue-keywords/`, read by the Node runtime only: the Rust
kernel hosts no HTTP server, and the `Telo.Builtins` archive does not carry it.

```json
{
  "type": "about:blank",
  "title": "Bad Request",
  "status": 400,
  "detail": "The request is not valid.",
  "code": "ERR_INPUT_INVALID",
  "data": {
    "issues": [{ "pointer": "/body/note", "keyword": "maxLength", "params": { "limit": 5 } }]
  }
}
```

**The `problem` binding.** Every catch entry's CEL — its `when:`, its headers and its body —
reads `problem`: the default problem that entry renders, `status` its own status (an
integer). `problem.data` is typed from the `data` schemas of the codes the entry matches,
as `error.data` is, and `problem.code` proves coverage in a `when:` as `error.code` does. A
custom body reshapes it without losing the text: `body: { message: !cel "problem.detail" }`.
`title`, `detail` and `data` are `null` in the binding where the problem has none — the wire
body omits them — and are declared nullable, so a member read through one needs a guard
(`problem.data != null && problem.data.id`; `telo check` asks for it). A body writing
`!cel "problem.detail"` for a code with no display message writes `null` there.

```yaml
catches:
  - when: !cel "problem.code == 'ORDER_NOT_FOUND'"
    status: 404
    content: { application/problem+json: {} }
```

`GET /orders/42`, its handler throwing `{ code: ORDER_NOT_FOUND, displayMessage: "Order
{$id} does not exist.", data: { id: "42" } }`, answers `404` with
`{"type":"about:blank","title":"Not Found","status":404,"detail":"Order 42 does not
exist.","code":"ORDER_NOT_FOUND","data":{"id":"42"}}`.

## Stream-mode pipeline

When a `mode: stream` entry matches:

1. Resolve the encoder ref (post-Phase-5 it's a live `Codec.Encoder` instance).
2. Read the handler's `result.output` (must be a `Stream<...>` or `AsyncIterable`).
3. Call `encoder.invoke({ input: result.output })` — yields `{ output: Stream<Uint8Array> }`.
4. Pipe the encoder's `output` to `reply.raw` via Node's `pipeline()` (handles backpressure).

Cancellation propagates top-to-bottom: client disconnect → Fastify socket close → `pipeline()` aborts → `Readable.from(...)` calls `.return()` on the encoder iterable → encoder's `for await` exits → source's `.return()` is called → `model.stream()` cancels the upstream call.

## Mid-stream throws

If a `mode: stream` `returns:` entry matches, the response is committed (status + headers flushed) before the stream body begins. A throw after that point cannot trigger `catches:` — the chunked transfer is aborted and the socket closed. Authors who need catchable failure inside a streaming pipeline must validate upfront and throw before the stream starts.

The format-codec encoders embed *in-band* error frames at their own level: `Ndjson.Encoder` emits `{"type":"error","error":{"message":"..."}}` and ends; `Sse.Encoder` emits `event: error\ndata: ...\n\n` and ends (`Stream.Recover` before an encoder ends the stream with a value of your own instead); `PlainText.Encoder` and `Octet.Encoder` propagate the error and abort the transport.

Regardless of encoder, a reply's first failure — the handler's stream or the encoder's output throwing — is the request record's error, at `error`, unclaimed: the record is `error` though the status is 200 and an encoder that embeds errors ended the stream cleanly. The server watches the handler's `output` before the encoder and the encoder's output after it, so a failure that can't reach `catches:` is never silent for the operator. An error a handler yields as a value (a chat turn's closing part) is a delivered answer, and an item an `Sse.Encoder` or `Ndjson.Encoder` itself refuses is on the encoder's own `error` line alone. Nothing is reported once the client has left. It is also emitted as an `Http.Api.streamFailed` event for debug tooling, whose `error` is `ctx.errorValueOf(err)` — the failure's error value as a log line writes it (`type`, `message`, the Telo `stack` and `frames`, and a `hostStack` only for an uncoded failure). A handler that fails names the API as `HttpServer.Api.<name>#/routes/<i>/handler` in that trace, `<i>` being the route's position in `routes:`.

## `notFoundHandler`

`Http.Server.notFoundHandler` accepts the same `returns:` and `catches:` split as a route handler — same `content:` map shape, same Accept-header negotiation, same stream-mode rules. The `invoke:` resource runs when Fastify can't match any mounted route; its return value flows through `returns:`, its `InvokeError` throws through `catches:`, and a throw its own entries decline falls through to the server's list like any other.

A request whose path holds a percent-escape that does not decode (`%ZZ`, a truncated `%A`, bytes that are not UTF-8) is such a request too, even where a route such as `/items/:id` would fit: no route handler runs, and the handler governing the path's prefix answers — a mount's own not-found handler where it has one, else this one. It passes the request log, span, `unknownHosts` and mount access hooks as an unknown path does, and sees the target as sent: `request.path` holds `/items/%ZZ`, undecoded. Nothing in the request marks the case.

Its handler receives exactly the evaluated `inputs:` map — `{}` when none is written, as for a route.

Its `returns:` entries read `request` — `method`, `path`, `host`, `params`, `query`, `headers` and `body`, the last untyped since no route declares it — and `result`, typed from the `invoke:` target's `outputType` (open when it declares none). `telo check` types a `when:`, a `status:`, a header or a body expression there against those, so reading a member the target's `outputType` does not declare is refused before the server starts.

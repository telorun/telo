# HTTP Server

Language- and framework-agnostic HTTP server for Telo. Declarative routes, schema-validated requests, and a typed return/catch rendering pipeline.

## Why use this

- **Framework-neutral** — the underlying engine (Fastify, Actix, …) is an implementation detail; the same manifest runs on any compliant adapter.
- **OpenAPI-style paths** — `/users/{id}` syntax everywhere; the adapter translates to its native router.
- **Schema-driven validation** — `request.schema` (`body`, `query`, `params`, `headers`, `cookies`) yields a standard HTTP 400 whose findings point at the refused field.
- **Typed returns and catches** — render successful values and structured `InvokeError`s into status + headers + per-MIME bodies via CEL.
- **Standard error responses** — every error the server builds itself is an RFC 9457 problem (`application/problem+json`) carrying the error's code, data and its display message as `detail`; the developer message never reaches the client.
- **OpenAPI operation metadata** — a route may declare `operationId`, `summary`, `description`, and `tags`; they are rendered into the generated OpenAPI document.
- **Composable mounts** — attach `Telo.Mount` resources (HTTP APIs, MCP endpoints, custom mounts) under any path prefix.
- **Routing by host** — a mount's `hostnames` names the application's public address needs, so one server answers a site, an admin address, tenant subdomains and customers' own domains, with no domain name written in the manifest; `unknownHosts: reject` refuses every other host.
- **Authentication and authorization** — a mount's `authentication:` turns a bearer token, an API key, a session cookie, a client certificate or a request signature (a webhook provider's, or RFC 9421) into `request.principal` through verifiers tried in order, refusing a missing, malformed or failing credential with one 401 that carries every challenge; `authentication.throttle` bounds refused credentials per client address before any verifier runs or body is read, answering 429 with `Retry-After`; `authorization:` asks a policy and answers a denial 403 with the missing scopes; a cookie-authenticated request that changes state must come from this site; `protectedResource:` publishes the mount's RFC 9728 metadata and names it in every 401. `telo check` types `request.principal` per route and refuses a server that leaves one mount open while others authenticate. See [authentication](docs/authentication.md).
- **Inbound guards** — a mount's `guard:` runs one operation or task for every request to that mount's routes, after authentication and before the body is parsed, so an origin or tenant check is declared once and a refusal renders through `catches:`.
- **Browsable API docs** — `Http.Reference` renders the generated OpenAPI document as an interactive page under a prefix you choose, and a mount's `when:` leaves it out of a production deployment.
- **Serve a frontend** — `Http.Static` serves a directory of assets (a built SPA, plain HTML) so one application delivers both its API and its UI.
- **Cookies with checked attributes** — a cookie is declared once (`HttpDispatch.HostCookie`, `SecureCookie`, `UnprefixedCookie`) with secure defaults, an entry's `cookies:` sets or clears it, and every handler reads `request.cookies`; a cookie a browser would reject is refused before the app runs.
- **CORS and content-type parsers** — first-class manifest fields; no controller code needed.
- **HTTPS and mutual TLS** — `listen.tls` serves HTTPS with a `minVersion` floor and client certificates `required` or `optional`; handlers read `request.tls` and `request.clientCertificate` (subject, issuer, validity, whether this listener verified it), and `forwardedClientCertificate` reads one a TLS-terminating proxy forwards (Envoy XFCC, nginx PEM, Traefik base64 DER) behind `trustProxy`.
- **Request language** — `request.lang` is negotiated per request from `preferredLanguages` (a cookie, a query parameter), then `Accept-Language`, against the application's `translations:`; a response that depends on it carries `Content-Language` and `Vary`, and a problem's `detail` is shown in it.
- **Bounded request bodies** — no more than `maxBodyBytes` (1 MiB by default, replaceable per route) of a body, buffered, streamed or multipart, is ever buffered or handed to a handler; a larger one is answered 413 by the server itself, and a body nobody reads to its end is never handed on: its connection is closed rather than drained.

## Kinds

| Kind | Purpose |
| --- | --- |
| `Http.Server` | Long-lived HTTP listener bound to the socket its `listen:` names, hosting mounts by path and by the host a request names. |
| `Http.Api` | Mountable router exposing route definitions with returns/catches rendering. |
| `Http.Reference` | Mountable API reference: the server's OpenAPI document rendered as a browsable page, plus the document itself as JSON and YAML. |
| `Http.Static` | Mountable static-file server for a directory of assets (built SPA, plain HTML, images). |
| `Http.CredentialSource` | Abstract: where a mount's authentication reads a credential. Implemented by `Http.FromAuthorization`, `FromBasic`, `FromHeader`, `FromQuery`, `FromCookie`, `FromClientCertificate`, `FromForwardedIdentity`, `FromMessageSignature` and `FromBodySignature`. |

## Example

```yaml
kind: Telo.Application
metadata: { name: HelloHttp, version: 1.0.0 }
imports:
  Http: oci://ghcr.io/telorun/http-server@0.38.0
targets: [ !ref server ]
---
kind: Http.Server
metadata: { name: server }
listen:
  port: 8080
mounts:
  - path: /api
    mount: !ref api
---
kind: Http.Api
metadata: { name: api }
routes:
  # Declare request.schema and the response content.schema so the route is
  # type-checked AND fully described in the generated OpenAPI document. Put
  # `examples` on each field so the spec shows sample payloads.
  - request:
      method: GET
      path: /hello/{name}
      schema:
        params:
          type: object
          properties:
            name:
              type: string
              description: Name to greet.
              examples: [ "Ada" ]
    inputs:
      name: !cel "request.params.name"
    handler: !ref greet
    returns:
      - status: 200
        content:
          application/json:
            schema:
              type: object
              properties:
                message:
                  type: string
                  description: The greeting.
                  examples: [ "Hello, Ada!" ]
            body: { message: !cel "result.message" }
---
kind: Telo.Value
metadata: { name: greet }
inputType:
  kind: Telo.JsonSchema
  schema:
    type: object
    required: [name]
    properties: { name: { type: string } }
value:
  message: !interpolate "Hello, ${{ inputs.name }}!"
```

## Reference

- [`Http.Server` / `Http.Api` returns & catches](docs/returns-and-catches.md) — outcome lists, MIME negotiation, stream mode.
- [Request bodies](docs/request-bodies.md) — buffered, parsed and streamed bodies, `maxBodyBytes` on the server and per route, the 413 a larger body gets and why no `catches:` entry sees it.
- [Serving a held socket](docs/host-supplied-sockets.md) — a port supplied `0`, whose socket the kernel assigns on `127.0.0.1`, or one the embedding host owns: the server serves the held socket instead of binding, what is held, and what is closed or gets `503`.
- [Design notes](docs/design-notes.md) — why the manifest is shaped as it is, the Scalar bundle pin and the history of the floor.
- [Routing by host](docs/host-routing.md) — `listen:`, `mounts[].hostnames` over `Telo.PublicUrl` / `Telo.PublicHostPattern` needs, precedence, `unknownHosts`, `request.host`, and the scenario table: one server with several addresses, several servers, tenant subdomains, customer domains, and `status.localUrl`, the URL the socket listens on (not a public address).
- [Authentication and authorization](docs/authentication.md) — `mounts[].authentication` and `authorization`, the credential sources, throttling sign-in per client, route overrides, how `request.principal` is typed, the 401 / 403 / 503 refusals and their `catches:`, `protectedResource` and its derived metadata, the origin check, and what is refused before the app runs.
- [Mount guards](docs/mount-guard.md) — `mounts[].guard`: per-mount inbound checks, their CEL context, ordering against CORS and body parsing, and how a refusal renders.
- [The QUERY method](docs/query-method.md) — a route with `method: QUERY`, its body, the origin check and CORS, and the intermediaries that do not forward it.
- [Live reload under `telo run --watch`](docs/live-reload.md) — the event stream, the client script and the tag a page gets while a watch session runs, and the `telo:live-reload` event a renderer cancels.
- [API reference docs](docs/api-reference.md) — `Http.Reference`, the document's OpenAPI 3.2.0 version, choosing its prefix, and leaving the docs out of production with `when:`.
- [Serving static files & frontends](docs/static-files.md) — `Http.Static`, `!module-path` and host-path roots, SPA fallback, asset caching.
- [Serving HTTPS](docs/tls.md) — `listen.tls`: the server certificate and key, `minVersion`, mutual TLS with `clientCa` / `clientCertificate` (`none`, `optional`, `required`), `request.tls`, `request.clientCertificate`, and `forwardedClientCertificate` behind a terminating proxy.
- [Cookies](docs/cookies.md) — declaring a cookie, setting and clearing it from `returns:` / `catches:`, reading `request.cookies`, `request.schema.cookies`, and what is refused.
- [Request language](docs/request-language.md) — `request.lang`, `preferredLanguages`, the order of preference, `Content-Language` / `Vary`, and problem details in the request language.
- [Request time zone](docs/request-time-zone.md) — `request.timeZone`, `preferredTimeZones`, the `telo-time-zone` cookie, the order of preference, `Vary`, and `dateIn(clock.now, request.timeZone)`.
- [Log events](docs/log-events.md) — the `event_name` and attributes every implementation of this kind emits, the one record per request, and how to turn it off.
- [Tracing](docs/tracing.md) — the one span each request is, its name, attributes and outcome, what runs beneath it, and continuing a caller's `traceparent`.

## Languages

The server's refusals are written in English and shipped in German, Spanish, French, Hindi, Italian, Japanese, Korean, Dutch, Polish, Portuguese, Russian, Turkish, Ukrainian and Chinese. List the ones you serve in the application's `translations.catalogs`:

```yaml
translations:
  catalogs: [!ref Http.germanTranslations, !ref Http.polishTranslations]
```

A problem's `detail` is then shown in the [request's language](docs/request-language.md). A `Telo.TextTranslations` of your own, listed later, rewords any text.

## Implementation Contract

The `Http.Server` and `Http.Api` manifests in Telo are designed to be strictly language-agnostic and framework-agnostic. To maintain the "Zero Lock-in" promise, the underlying HTTP engine (e.g. Fastify in Node.js, Actix in Rust) is treated purely as an implementation detail. All HTTP modules integrated into the Telo kernel MUST adhere to this behavioural contract.

### Mount start-up

A mount may do work while the server registers it (a UI mount builds and addresses its browser entries). The server allows each mount up to 120 seconds to finish registering before it fails to start, rather than the framework's 10-second default.

### 1. Routing (path definitions)

Telo standardizes on the OpenAPI specification format for paths.

- **Standard:** path parameters MUST be enclosed in curly braces: `{parameterName}`.
- **Module responsibility:** the underlying HTTP module must parse the Telo path and translate it into its framework's native routing syntax at startup.
- **Length:** a parameter may be as long as the request line allows (Node's `--max-http-header-size`, 16 KiB by default). A route that needs a shorter one says so with `maxLength` in `request.schema.params`.

**Example manifest path:** `/api/v1/users/{userId}`

- Node.js (Fastify) adapter translates to: `/api/v1/users/:userId`
- Rust (Actix) adapter translates to: `/api/v1/users/{userId}`

### 2. I/O context contract

When an incoming HTTP request is received, the underlying framework must normalize it into a standard Telo Request Object before passing it to the handler/CEL engine. Conversely, it must accept a standard Telo Response Object to send back to the client.

#### 2.1 Standardized Telo Request Object (input)

```json
{
  "request": {
    "method": "POST",
    "path": "/api/v1/users/123",
    "host": "shop.example",
    "params": { "userId": "123" },
    "query": { "active": "true" },
    "headers": {
      "content-type": "application/json",
      "authorization": "Bearer token..."
    },
    "cookies": { "__Host-session": "abc123" },
    "body": {
      "name": "Alice",
      "age": 30
    }
  }
}
```

- All `headers` keys MUST be normalized to lowercase.
- `host` is the host the server routed the request by: `Host` (or `:authority` on HTTP/2), lowercased, without its port or a trailing dot — replaced by `X-Forwarded-Host` only when the server trusts the proxy in front (`trustProxy`, or `trustForwardedHeaders: true`). A handler reads its tenant there, never from the raw header.
- `cookies` is the `Cookie` header read per RFC 6265 — a map of name to value, the first occurrence of a repeated name kept, each value as sent with no decoding. A route's `request.schema.cookies` validates it as text, like a query, and documents each cookie as an `in: cookie` parameter. See [cookies](docs/cookies.md#reading-cookies).
- `tls` is `{ protocol }` when the request arrived on a TLS socket and `null` on a plain one; `clientCertificate` is the client certificate the listener received or a trusted proxy forwarded, or `null` — its members are in [Serving HTTPS](docs/tls.md#what-a-handler-reads). Like `lang`, both are read only when an expression reads them.
- `principal` is the caller the mount's `authentication` accepted (an `Auth.Principal`), or `null` for an anonymous request and on a mount without authentication. See [authentication](docs/authentication.md#requestprincipal).
- **Every member of `request` MUST be a value in the CEL value domain**, because `request` is a CEL binding: a map is handed over in the form a host hands a map over — for the Node adapter a plain object — and the member-read seam answers *this value holds no members* for anything else rather than performing a host property read, which is what stops a computed key (`request.query[k]`) from ever reaching a prototype, a method or `constructor`. A framework's own request bags are routinely NOT that: Fastify's query parser builds each one with a prototype of its own, so the adapter copies each bag's own entries over before binding it. An adapter that skips this does not mis-render anything — every expression reading the bag fails, and the route answers 500.
- If the `content-type` is `application/json`, the `body` MUST be parsed into its native JSON value before evaluation — an object, an array, a string, a number.
- **`notFoundHandler.invoke` and a content type `parser` are each a `Telo.Operation`**, since the server passes arguments or reads the answer; a task is refused.
- **A handler receives exactly its route's `inputs:` map** (`inputs: { request: !cel "request" }` hands it the request, `inputs: { id: !cel "request.params.id" }` one field): nothing is spread and nothing nested, a route writing no `inputs:` dispatches `{}`, and so does a written `{}`. `notFoundHandler.inputs` follows the same rule.
- `request.body` is **untyped** in a route's `inputs:` until the route's `request.schema.body` declares it, and always untyped in `notFoundHandler.inputs`, which has no route to declare one. A body is whatever the client sent, so an undeclared one passes `telo check` into a handler argument of any type (`items: !cel "request.body"` into an array) and its members are read unchecked; what the handler then receives is held to its `inputType` at dispatch. Declaring `request.schema.body` types `request.body` and everything beneath it, so a misspelled field is `CEL_UNKNOWN_FIELD` and a body wired into an argument of another type is `CEL_TYPE_ERROR`. `request.query`, `request.headers` and `request.params` are maps in `inputs:` whether or not a schema is declared; in a route's `returns:` / `catches:` a bag is in scope only when `request.schema` declares it.
- A slot of `request.schema` declaring `type: integer` arrives in CEL as an `int`, whatever number form the client sent it in — `request.body.price + 1` is integer arithmetic.
- **A part of a request is read as its encoding carries it.** A query, path-parameter, header or cookie value is text by transport, so it is read into the type its schema declares — `integer` / `number` from its numeric text, `boolean` from `true` / `false`, `null` from empty text, and a single value at a list slot as a one-item list (`?a=x` against `type: array` arrives as `["x"]`); nothing else is converted: `?limit=5` against `type: integer` arrives as the integer `5`, and text that is no integer is a 400. A body arrives parsed and already typed, so it is validated as the value it is and never converted: `"5"` at a property declared `integer`, or a `null` at one declared `string`, `integer`, `number` or `boolean`, is a 400 naming the property. A property that may be `null` says so in its schema (`type: [string, "null"]`). The same holds for a body a `contentTypeParsers` entry's `parser` produced: it is validated as the value the parser returned.
- **Every declared part is judged by the runtime's own validator**, the one every Telo schema is judged by, so a Telo format (`format: css-selector`, `format: re2-pattern`) and a typed member (`x-telo-type: Telo.Duration`) hold in a request exactly as in a manifest, and every `default:` a request leaves out is filled before `request` is read.
- A `pattern`, a `patternProperties` key and `format: regex` in `request.schema` are RE2, as in every Telo schema: searched unanchored, with no lookaround or backreferences, `.` matching a carriage return and `\s` only `[\t\n\f\r ]`. Every `request.schema` entry is JSON Schema, judged before the app runs: a pattern RE2 cannot read is refused by `telo check` at the pattern (`DEPENDENT_SCHEMA_MISMATCH`, `invalid RE2 pattern "<pattern>": <kind>`) and the load is refused with it. The same holds for a `returns` / `catches` entry's `content.<type>.schema`.
- A slot of `request.schema` declaring a value type with a plain encoding (`x-telo-type: Telo.Timestamp`, `Telo.Duration`, `Telo.Bytes`) is validated — and documented in the OpenAPI document — as the text a client sends (`type: string, format: date-time` for a timestamp), and arrives in CEL as the value itself: `request.body.at + duration('1h')` is timestamp arithmetic. Text the type's encoding does not read is the 400 problem below, one finding per refused field, its `pointer` naming the field inside the request (`/body/at`, `/body/items/0/at`), `keyword: format` and `params: { format: Telo.Timestamp }`.
- A slot of `request.schema` may name a shape with `$ref: "telo://<Alias|Self>/<Type>"`, read in the scope of the module that wrote the route — for a route a templated kind's body declares, the kind's own module. The body is typed, validated, decoded and documented through the shape, a recursive one included, its `x-telo-*` annotations left out of what the validator and the document see; a shape holding a value type with a plain encoding, itself or through a shape it names, is validated and documented as a twin of itself holding the text, listed once under `components.schemas` of the OpenAPI document. A reference naming no shape is refused by `telo check` at the `$ref`.

#### 2.2 Standardized Telo Response Object (output)

After the handler executes and the `response.mapping` evaluates, the engine returns an object to the HTTP module. The module must map this directly to the native HTTP response.

```json
{
  "status": 200,
  "headers": {
    "x-telo-runtime": "0.1.0",
    "content-type": "application/json"
  },
  "body": {
    "id": "123",
    "status": "created"
  }
}
```

The matched entry's `cookies:` are written as `Set-Cookie` header lines, one per cookie in written order and never comma-joined; an adapter writes them through the dispatcher's sink as one list (see [cookies](docs/cookies.md)).

A JSON body's reader is not Telo, so a CEL value in it is written in its plain encoding and never type-tagged, whether or not the route declares a response schema: a timestamp as RFC 3339 text in UTC (`"2026-01-15T07:30:00.000Z"`), a duration as seconds (`"5400s"`), bytes as base64url without padding, a `uint` as its digits, NaN and ±Infinity as `"NaN"` / `"Infinity"` / `"-Infinity"`, and a map with int or bool keys as an object keyed by their text. A response schema slot declaring such a type is documented as that text.

### 3. Validation and error handling

When a request fails schema validation (defined in the `request.schema` of the manifest), the route answers `400 Bad Request` with the problem of `ERR_INPUT_INVALID` (normative in [Problem details](docs/returns-and-catches.md#problem-details)). The transport's framework validates nothing: each declared part is read and judged by the runtime (`ctx.readPlainEncoded`, the body `from: json`, every other part `from: text`), and no framework error reaches the client:

```json
{
  "type": "about:blank",
  "title": "Bad Request",
  "status": 400,
  "detail": "The request is not valid.",
  "code": "ERR_INPUT_INVALID",
  "data": {
    "issues": [{ "pointer": "/body/user/age", "keyword": "type", "params": { "type": "integer" } }]
  }
}
```

- **A JSON body is not coerced; query, path, header and cookie values are.** `{"n": "5"}` or `{"n": null}` against `n: { type: integer }` is refused with `{ "pointer": "/body/n", "keyword": "type", "params": { "type": "integer" } }`, while `?n=5` is accepted and read as `5`.
- **One finding per finding of the validator.** The validator stops at the first part of the request it refuses (path parameters, then the body, then the query, then the headers, then the cookies) and at the first finding in it.
- **`pointer`** — a JSON Pointer into the request as CEL reads it: the part (`/body`, `/query`, `/params`, `/headers`, `/cookies`), then the refused value's place inside it (`/body/address/street`, `/body/items/0/name`, `/query/limit`). A missing required property and a property the schema does not declare are each named themselves.
- **`keyword` / `params`** — what was violated, from the closed issue vocabulary (`type`, `required`, `maxLength`, `format`, …, each with its params; anything else `invalid`). A finding carries no prose: the reader words it.
- **Module responsibility:** the module builds `data.issues` from the runtime's structured findings, each pointer prefixed with the part, never from the text of an error message.

### 4. Manifest schema upgrades

To fully support this contract, the `Http.Api` JSON Schema definition includes the following structural definitions for the `request` block:

```yaml
request:
  type: "object"
  properties:
    path:
      type: "string"
      description: "Must use OpenAPI style path parameters, e.g., /users/{id}"
    method:
      type: "string"
      enum: ["GET", "POST", "PUT", "DELETE", "PATCH", "QUERY", "HEAD", "OPTIONS"]
    consumes:
      type: "array"
      items: { type: "string" }
      default: ["application/json"]
    produces:
      type: "array"
      items: { type: "string" }
      default: ["application/json"]
    schema:
      type: "object"
      properties:
        params:
          type: "object"
          description: "Validation schema for path parameters"
        query:
          type: "object"
          description: "Validation schema for query string parameters"
        headers:
          type: "object"
          description: "Validation schema for HTTP headers"
        body:
          type: "object"
          description: "Validation schema for the request payload"
  required: ["path", "method"]
```

### 5. The listening socket, the request's host & OpenAPI `servers`

`listen:` is the socket the server binds — `listen.port`, and `listen.address`, the
network interface. Leave the address unset for an application: the default
`0.0.0.0` accepts connections from other machines, which a container, a runner
session or a proxy in front of the app requires. `127.0.0.1` accepts connections
from the same machine only — right for a mock server inside a test. A hostname
(`localhost`) is bound on every address it resolves to. `listen` is a
`Telo.ListenAddress` serving `http` (`https` under `listen.tls`), so a port wired
in from `ports:` declares that `protocol`, or a protocol of your own running over it
(`acme.example/sync+http`), and a loopback address on a `network`
port is `PORT_LOOPBACK_BIND`; a local-only server declares `exposure: local` on
its port. The top-level `tls:` spelling is rewritten to `listen.tls`
(`DEPRECATED_HTTP_SERVER_TLS`). The top-level
`host:` / `port:` spelling is refused (`HTTP_SERVER_LISTEN_MOVED`, `ERR_HTTP_SERVER_LISTEN_MOVED`
at creation), naming where each moved. When a socket of `listen.port` is held — by the
kernel, for a port supplied `0`, or by the process embedding the kernel — the
server serves it and binds nothing — see [held sockets](docs/host-supplied-sockets.md).

The address a server is REACHED at is not its socket. It is a public address need
the application declares, and a mount names in `hostnames` — see
[Routing by host](docs/host-routing.md). The server derives one host per request,
used for routing, the OpenAPI origin, the access log and `request.host`: `Host`
(or `:authority`), lowercased, without its port — `X-Forwarded-Host` only behind a
trusted proxy.

The generated OpenAPI `servers` block is a **single origin** — each operation is
documented at its full `<mountPrefix><path>`, so different APIs mounted at different
prefixes stay distinct (an `Http.Api` mounted at `/admin` is documented at
`/admin/...`, never flattened to `/...`). The origin resolves identically across
runtimes (Node/Rust/Go) — the inputs are standard HTTP, never a framework's
proxy-config object:

| Manifest | `servers[].url` |
| --- | --- |
| `trustProxy` set, or `trustForwardedHeaders: true` | `<X-Forwarded-Proto>://<X-Forwarded-Host>`, derived per request |
| neither (default) | `/` — **relative**; the client resolves it against the origin the document was loaded from |

- The default is **relative** so the document is correct on every host, behind any
  proxy, ingress or origin, with zero configuration. There is no fixed origin to
  configure: a fixed one is wrong on every host of the server but one.
- The document an `Http.Reference` serves lists exactly the routes the requesting
  host reaches: those of the mounts naming it, and of the mounts naming no
  `hostnames`.
- `trustForwardedHeaders` is a **boolean** on purpose: the only portable cross-runtime
  signal is the standard `X-Forwarded-Proto` / `X-Forwarded-Host` (RFC 7239 `Forwarded`)
  headers. Fine-grained "trusted proxy IP/CIDR/hop" lists are framework-specific and
  MUST NOT leak into the manifest. Default `false`; only enable behind a trusted proxy
  (a client with direct network access could otherwise spoof the headers).

### 6. Log events

Every implementation emits the same log events — `http.server.started`,
`http.server.request.started`, `http.server.request`,
`http.server.request.failed_after_close`, `http.server.stopped` —
with the same OpenTelemetry attributes. See [log events](docs/log-events.md) for
the table.

The `event_name` and the attributes are the contract; the message text is not.
Message strings come from whatever framework is underneath and differ per
runtime, so **a consumer MUST key on `event_name`, never on the message**.

Each request is one unit of work and writes **one** `http.server.request` record
when its response closes, an aborted one included, holding what was added with
`Log.setUnitAttributes`, the outcome, the duration and the deciding error. Every
line logged while it was handled carries its `telo.unit.id`. It is `error` for a
5xx, a crash or an error nothing claimed, else `info`. A mount entry MAY carry
`logging.level` to set its own floor — `warn` silences a health check polled
every second, while its 5xx still surfaces.

**Disable the framework's own request logging**: passing a framework's own access
lines through is how a runtime ends up shipping Pino's or `tower-http`'s record
shape instead of this kind's.

### 7. Request body limit

No more than `maxBodyBytes` of a request body is ever buffered or handed to a handler, and a body is handed on only as far as something asks for it: when the response is finished before the body has arrived in full, the connection is closed instead of drained, and whatever the host still takes off the socket while it closes is discarded.
The limit is the one in force for the matched route — the route's
`maxBodyBytes`, else the server's — however the body is delivered. See
[request bodies](docs/request-bodies.md).

- **A declared length over the limit is refused before anything is read**, and a
  buffered body when the bytes read pass it; no handler runs.
- **A streamed body is counted as the handler pulls it.** On the chunk that
  crosses the limit the implementation cancels the request's own invocation
  with reason `request-body-too-large`, fails the body stream with that
  cancellation without delivering the chunk, and answers at once.
- **The answer is `413` with `Connection: close`** and a problem
  (`application/problem+json`): code `ERR_REQUEST_BODY_TOO_LARGE`,
  `data: { maxBodyBytes, contentLength? }`. A response that already started is
  cut off by closing the connection instead.
- **It is never routed through a `catches:` list**, and nothing the handler
  returns or throws afterwards is rendered.
- **A body that is not read to its end is not drained.** Whenever a response is finished while the request body has not arrived in full — whoever wrote the response — it carries `Connection: close` if its headers were not yet sent, and the connection is closed at its end otherwise. While it closes, the implementation may discard a bounded amount of the remainder — independent of the body's size and of `maxBodyBytes`, at most 8 MiB on Node — and none of it is buffered or handed on. A body that had arrived in full keeps the connection. No `413` is sent for a body nobody pulled.
- **Known host gap.** Under Bun the close does not happen: the remainder of an unread or over-limit body is read to its end and discarded, still never buffered or handed on.
- **The request ends `rejected`** with `error.type`
  `ERR_REQUEST_BODY_TOO_LARGE`, on its record and its span.

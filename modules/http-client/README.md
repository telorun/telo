# HTTP Client

Outgoing HTTP calls for Telo. Language- and engine-neutral request/response contract, with shared `Http.Client` defaults and per-call `Http.Request` overrides.

## Why use this

- **Engine-neutral contract** — `fetch`, `reqwest`, or anything else; the same manifest serializes input and deserializes output the same way.
- **Shared client defaults** — `Http.Client` defines base URL, headers, timeout, and redirect limit once; `Http.Request` overrides per call.
- **Network vs. HTTP errors** — 4xx/5xx return a normal response object; only true network failures throw, as `ERR_NETWORK_UNREACHABLE` (never sent), `ERR_NETWORK_CONNECTION_LOST` or `ERR_NETWORK_TIMEOUT` (outcome unknown).
- **JSON-aware** — `content-type: application/json` request bodies are serialized; JSON responses (`application/json` and every `+json` type, `application/problem+json` included) are parsed automatically.
- **Buffer or stream** — pick `responseType: stream` to receive a readable stream without buffering the response body.
- **Built-in retries** — `retry` re-attempts network failures, and the statuses `retryOn` names; an unkeyed POST is re-attempted only where it was never sent. Its `attempts`, `factor`, `initialDelay`, `maxDelay`, `jitter` and `nonRetryable` accept `!cel`, evaluated once at start.
- **Authentication on the client** — attach an `Http.Credential` and every request through the client is authenticated, with one automatic retry when the server rejects it. It goes to the client's own origins only, never to another server a URL or a redirect names.
- **A list of allowed destinations** — `egress: [public]` keeps a client that fetches users' URLs away from metadata endpoints, `localhost` and private networks, whatever a name resolves to or a server redirects to.

## TLS: private CAs and mutual TLS

`Http.Client` takes a `tls` block, per client, for services whose certificate
chains to a private CA or that want a client certificate. See
[docs/tls.md](docs/tls.md).

```yaml
kind: Http.Client
metadata: { name: cluster }
baseUrl: https://10.0.0.5:6443
tls:
  ca:
    - pem: !cel "secrets.caCertificate"
  cert: { pem: !cel "secrets.clientCertificate" }
  key: { pem: !cel "secrets.clientKey" }
```

## Outbound proxy

`Http.Client` takes `proxy`, per client: `https` servers are tunnelled, `http`
requests forwarded, `noProxy` hosts reached directly. See
[docs/proxy.md](docs/proxy.md).

```yaml
kind: Http.Client
metadata: { name: outbound }
proxy:
  url: http://proxy.acme.internal:3128
  noProxy: ["*.acme.internal"]
```

## Which destinations a client may reach

`Http.Client` takes `egress`, the only destinations it may connect to: `public`,
host names, `*.suffix`, addresses and CIDR ranges. Each connection is judged as it
opens, redirects included; any other destination is `ERR_HTTP_EGRESS_DENIED`. See
[docs/egress.md](docs/egress.md).

```yaml
kind: Http.Client
metadata: { name: reader }
egress: [public, "*.acme.internal"]
```

## Kinds

| Kind | Purpose |
| --- | --- |
| `Http.Client` | Long-lived client carrying base URL, default headers, timeout, redirect policy, TLS, proxy, allowed destinations and an optional credential; every request is sent through it. |
| `Http.Credential` | Abstract: given the request about to be sent, return the headers or query parameters to merge into it. |
| `Http.BearerToken` | A fixed token in the `Authorization` header — the scheme most APIs accept. |
| `Http.BasicAuth` | A username and password as `Authorization: Basic …` (RFC 7617, UTF-8); an empty or `:`-bearing username is refused before the app runs (`SCHEMA_VIOLATION`), and a computed one when the credential is created. |
| `Http.ApiKeyHeader` | A fixed key in a header the service names (`x-api-key` and its equivalents). |
| `Http.QueryKey` | A fixed key in a query parameter, for services that offer only that. |
| `Http.Request` | Per-call HTTP request invocable; references an `Http.Client` for shared defaults. |

## Authenticating requests

`Http.Credential` is a contract. Four static implementations ship here for the
cases where the material is a value you already hold; `OAuthClient.Credential`
covers OAuth 2.0, and a scheme that signs the request (HMAC, SigV4) implements
the same contract. Attach one to a client and the calls through it need no
header wiring:

```yaml
kind: Http.BearerToken
metadata: { name: apiToken }
token: !cel "secrets.apiToken"
---
kind: Http.ApiKeyHeader
metadata: { name: anthropicKey }
header: x-api-key
key: !cel "secrets.anthropicKey"
---
kind: Http.BasicAuth
metadata: { name: serviceLogin }
username: !cel "secrets.serviceUser"
password: !cel "secrets.servicePassword"
---
kind: Http.QueryKey
metadata: { name: studioKey }
parameter: key
key: !cel "secrets.googleAiKey"
```

Use these rather than an `apiKey` field on whatever kind is making the call: an
`apiKey` beside a `credential` reference is two ways to say one thing, and the
`401` re-acquire-and-retry below is inherited only by the credential path.
Material that resolves to nothing is refused at the credential
(`ERR_INVALID_CREDENTIAL`) rather than sent and answered `401` — a failure
reported one indirection from the line that has to change.

```yaml
kind: Http.Client
metadata: { name: Sheets }
baseUrl: https://sheets.googleapis.com/v4
credential: !ref GoogleAuth
```

The credential is consulted once per request and receives the request about to be
sent — method, URL, headers, query — so a scheme that signs the request, rather
than just adding a token, satisfies the same contract. What it returns overrides
the client's default headers and query parameters, and is overridden in turn by
the individual request's own: an explicit per-call `Authorization` is never
silently replaced.

A credential's returned headers and query are marked `x-telo-sensitive`, so the
material is carried as `[redacted]` in trace payloads and on the debug wire
rather than verbatim — which matters because a credential is a dispatched
invocable, and invoke outputs ride that wire on every call under `--inspect`.

A response of `401` re-invokes the credential with `forceRefresh: true` and
retries the call **once**; a second rejection propagates. This lives in the
client's send rather than in each credential kind, because a header is computed
before the call and cannot react to a token the server has just rejected — so
every credential type, and every module sending through a client, inherits the
behaviour. What forcing means is the implementation's own: a token credential
bypasses its cache and renews, a static API key returns the same header
unchanged.

### Where the credential goes

The credential, and every `headers` entry of the client that may identify it, are sent
to the client's origins only: the origin (scheme, host and port) of `baseUrl`, and each
listed under `credentialOrigins`. A request whose absolute `url` names another server,
or a redirect to one, goes without them.

```yaml
kind: Http.Client
metadata: { name: vendor }
baseUrl: https://api.vendor.example/v1
credentialOrigins: ["https://files.vendor.example"]
credential: { kind: Http.BearerToken, token: !cel "secrets.vendorToken" }
```

- An entry of `credentialOrigins` is an exact `http` or `https` origin, with no user,
  path or query, so list each server: a wildcard host is
  `HTTP_CREDENTIAL_ORIGIN_WILDCARD` at `telo check`, and
  `ERR_HTTP_CREDENTIAL_ORIGIN_WILDCARD` when the client is created.
- To another origin, of the client's `headers` only `accept`, `accept-language`,
  `content-language`, `content-type` and `user-agent` go. The credential is not
  consulted, and a `401` does not consult it.
- Headers the request itself writes go to its `url` whatever the origin.
- When a `401` or `403` answers a request sent without them, the `ERR_HTTP_STATUS`
  message and an `info` record say so.
- A client certificate under `tls` is presented to any server that asks for one.

A client with a `credential`, or with another header than those five, must say where
they go. One with neither `baseUrl` nor `credentialOrigins`, a `baseUrl` that is no
`http(s)://` URL included, is `HTTP_CREDENTIAL_ORIGINS_MISSING` at `telo check`, and
`ERR_HTTP_CREDENTIAL_ORIGINS_MISSING` when the client is created and a computed
`baseUrl` is none. What the `base:` of a kind extending `Http.Client` leaves out is
found only when the client is created, and so is a port over 65535.

Implementing one is a plain `Telo.Operation` extending the abstract:

```yaml
kind: Telo.Definition
metadata: { name: ApiKey }
extends: Http.Credential
controllers: [ ... ]
```

## Sending from another module

A module whose kind takes an `Http.Client` sends through it with the client's
`send`, imported as `@telorun/http-client`, and gets everything above —
credential, redirects, timeout, retries, proxy, TLS — without writing it. A send
may name its own credential, which replaces the client's for that request. The
contract is normative in [docs/client-contract.md](docs/client-contract.md).

## Example

```yaml
kind: Telo.Application
metadata: { name: Fetcher, version: 1.0.0 }
imports:
  Http: oci://ghcr.io/telorun/http-client@<version>
targets: [ !ref GetUser ]
---
kind: Http.Client
metadata: { name: GitHub }
baseUrl: https://api.github.com
headers:
  accept: application/vnd.github+json
timeout: 5000
---
kind: Http.Request
metadata: { name: GetUser }
client: !ref GitHub
inputs:
  url: /users/octocat
  method: GET
```

## Where a request's fields are written

`url`, `method`, `query`, `headers`, `body`, `bodyEncoding`, `responseType`,
`idempotencyKey` and `idempotent` may be written in three places. Each field is taken on its own from
the first of these that has it:

1. the call (a step's `inputs:`);
2. the resource's `inputs:`;
3. the resource itself, beside `inputs:`;
4. else its default: `GET`, `utf8`, `json`. A request no place gives a `url` fails with
   `ERR_INPUT_INVALID`.

```yaml
kind: Http.Request
metadata: { name: createOrder }
client: !ref shop
method: POST
url: /orders
```

`query`, `headers` and `body` are taken whole, never merged between the places; the
client's default headers are merged beneath the result.

Whether a request is [safe to repeat](#which-requests-a-retry-repeats) is read from
`method` and `idempotent` in the same order, by a retry and by `telo check` alike, so a
request with `method: POST` on the resource counts as a POST for every call that writes
no `method`. A baked `idempotencyKey`, in either place, is sent but makes no repeat safe,
because every call of the resource sends the same one: pass a key per call.

## Implementation Contract

### 1. Request contract (input serialization)

When the Telo kernel executes an `Http.Request`, the underlying module must construct the outgoing request according to strict rules.

- **Headers normalization:** all header keys provided in the manifest MUST be normalized to lowercase before sending.
- **Idempotency key:** `idempotencyKey`, when present, MUST be sent as the `Idempotency-Key` header, the same value on every re-send of the request (a retry, a redirect, the 401 re-ask), and it replaces a header of that name written in `headers`. `idempotent` sends nothing: it states that the request is safe to repeat.
- **Query parameters:** if `query` is provided as an object, the module MUST safely URL-encode the keys and values and append them to the `url`.
- **Payload serialization (body):**
  - If the `headers` include `content-type: application/json` (the default when `body` is an object or a list), the module MUST serialize the `body` to a JSON string.
  - If the `content-type` is `application/x-www-form-urlencoded`, the module MUST serialize the object into a URL-encoded string.
  - A CEL value in either form is written in its **plain encoding**, never type-tagged, because the receiving server is not Telo: a timestamp as RFC 3339 text in UTC (`"2026-01-15T07:30:00.000Z"`), a duration as seconds (`"5400s"`), bytes inside a JSON object as base64url, a `uint` as its digits, NaN and ±Infinity as `"NaN"` / `"Infinity"` / `"-Infinity"`, and a map with int or bool keys as an object keyed by their text.
  - **Raw bytes** (`Telo.Bytes`) and a **byte stream** (`Telo.Stream of Telo.Bytes`) MUST be sent verbatim, never serialized. They default the content type to `application/octet-stream` where the request declares none.
  - A **string** body is sent as-is unless `bodyEncoding: base64`, which decodes it to bytes first — the escape hatch for a payload that reaches the manifest as text.
  - The `body` schema is an `anyOf`, not a `oneOf`: a reader that does not know `x-telo-type` sees the bytes and stream branches as schemas matching anything, so under `oneOf` a plain string would match several branches and fail.

**A byte-stream body is single-shot.** It has been consumed by the first attempt, so any re-send — a retry, the credential's 401 re-acquire, or a redirect that keeps the body — MUST raise `ERR_HTTP_BODY_NOT_REPLAYABLE` rather than transmit an empty payload, which a server would answer `200` and which would look like a successful upload. Chunk a large upload (see `Stream.Chunk`) so each request carries replayable bytes.

### 2. Response contract (output deserialization)

The output of an `Http.Request` becomes available to the Telo engine (e.g. for mapping via CEL expressions). The underlying engine MUST return a standardized Telo Response Object.

```json
{
  "url": "https://api.example.com/todos/1",
  "status": 200,
  "headers": {
    "content-type": "application/json",
    "x-ratelimit-remaining": "99"
  },
  "body": {
    "userId": 1,
    "title": "Hello World"
  }
}
```

- **`url` is where the response landed:** a `Telo.Url` holding the last URL requested, after redirects, without a fragment — so a page's links resolve against the right base (`string(result.url)` is its text, `result.url.host` its host) and a crawler dedupes on the URL it actually fetched.
- **Header normalization:** the module MUST normalize all incoming response headers to lowercase keys.
- **Body deserialization** is chosen per call by `responseType`:
  - **`json`** (default): if the response media type (`content-type` without its parameters, compared case-insensitively) is `application/json` or carries the `+json` structured-syntax suffix (RFC 6839 — `application/problem+json`, `application/vnd.api+json`), the module MUST attempt to parse the body as JSON. If the response is empty (0 bytes) but claims to be JSON, the module MUST return `null` rather than throw. For any other content type the `body` is a raw string.
  - **`text`**: always a string — the honest name for the old fallback, so whoever wants text says so rather than getting it by omission.
  - **`bytes`**: the body buffered as raw bytes. Required for any binary payload: reading one as text corrupts it.
  - **`stream`**: a byte stream, returned in `body` without buffering.

  `responseType` is an INPUT, so a kind wrapping `Http.Request` can vary it per call; a resource may bake it like any other request field. The config-level `mode` is deprecated and maps onto it (`buffer` → `json`, `stream` → `stream`) only where neither the call nor the resource states one.

### 3. Error handling (network vs. HTTP)

It is crucial to differentiate between an HTTP error (the external server responded) and a network error (the kernel couldn't reach the server).

#### 3.1 HTTP status errors, and what counts as success

**`success` defines what a failure IS; `throwOnHttpError` decides what happens to one.** The two are orthogonal — neither implies the other. `success` takes a list of statuses or a CEL boolean over `status`, `headers` and `body`, and defaults to `status < 400`.

- **Standard:** by default, statuses like `400`, `404` or `500` MUST NOT throw. They are successful network executions, returned as the standard Telo Response Object with their `status`.
- `success` judges the **final** response: redirects are followed first (§4), so `success: [200]` over a `301` to a `200` is a success, and `throwOnHttpError` does not raise for it. A response classified successful is never retried. Only a redirect status carrying a `Location` is followed, so a resumable upload that declares `success: [200, 201, 308]` still reads its `308` (which has none) as an ordinary response.
- `body` is `null` when the response is streamed, so a predicate reading it must guard for null — the analyzer requires the guard.

#### 3.1.1 Retrying

`retryOn` names the FAILED responses worth another try — again a status list or a CEL predicate over the same scope — and is consulted only for responses `success` already rejected, so a status named by both is a success and no precedence rule is needed. It defaults to `408, 429, 500, 502, 503, 504` when `retry.attempts` is non-zero. It belongs on a request that is safe to repeat (below).

`retry` is the shared retry policy: `attempts`, `initialDelay` and `maxDelay` (durations — `250ms`, `30s` — or integer milliseconds; 250ms and 32s when omitted), `factor`, `jitter` (`full` by default, picking each delay uniformly from `[0, delay]` so a fleet that failed together does not re-attempt together), `nonRetryable`, `retryAfter`, plus `honorRetryAfter` (a `Retry-After` header raises the delay, never lowers it). The three network codes are retried whatever `retryOn` says, each attempt follows the whole redirect chain, and network failures and retryable statuses share one attempt counter: an author who says five attempts means five, not five per failure mode. `Http.Client` supplies defaults, since backoff is a property of the API being called rather than of one call.

How many re-attempts a request makes is read in one order, by the request and by `telo check` alike:

1. the request's own `retry.attempts`;
2. else its own `retries` (deprecated), `0` included. With no `retry` on the request it sets the count alone: the client's delays, `factor`, `jitter`, `nonRetryable` and `retryAfter` stay;
3. else none, where the request writes a `retry` without `attempts`;
4. else, writing neither, the client's `retry`.

##### Which requests a retry repeats

A retry never sends twice a request whose repeat could act twice. The rule is one, whether the retry is a step's, the request's own `retry` or `retries`, or its client's:

| The request | Re-attempted after |
| --- | --- |
| is safe to repeat: a safe `method` (GET, HEAD, OPTIONS, TRACE, PUT, DELETE), an `idempotencyKey` passed by the call, or `idempotent: true` | every failure a policy covers |
| is anything else, such as a POST with no key | `ERR_NETWORK_UNREACHABLE` alone: the request was never sent |

So a plain `retry:` around a webhook POST waits out a service that is down, and sends once to one that answers 503, drops the connection or times out:

```yaml
- name: notifyPartner
  invoke: { kind: Http.Request, client: !ref partner }
  inputs: { method: POST, url: /webhooks/orders, body: !cel "steps.order.result" }
  retry: { attempts: 5 }
```

To have such a request retried after every failure, pass a stable `idempotencyKey` where the service honours one (sent as the `Idempotency-Key` header, the same value on every re-send; it replaces a header of that name written in `headers`), or write `idempotent: true` where the request is a read over POST (a search, a GraphQL query) or the service deduplicates it by its content. A request whose resource writes `method: POST`, in `inputs:` or beside it, and whose call omits it is a POST ([where a request's fields are written](#where-a-requests-fields-are-written)).

`retryOn` asks for a repeat after an answer, so `telo check` refuses it under a non-zero budget on a request that is not safe to repeat; where the check cannot see the request, the field is ignored and logged. A failure left unrepeated with budget to spare is raised or returned as it is, and [logged](#5-what-is-logged) as `telo.retry.withheld`.

`nonRetryable` and `retryAfter` read each failure as `error`. A network failure is `ERR_NETWORK_UNREACHABLE` or `ERR_NETWORK_CONNECTION_LOST` (each with `data.reason`) or `ERR_NETWORK_TIMEOUT`, each with `data.url`; a response `retryOn` accepted is `ERR_HTTP_STATUS` — the failure `throwOnHttpError` would raise — with `data.status`, `data.url` (the URL that answered, after redirects), `data.headers` and `data.body` (null for a streamed response). A code in `nonRetryable` ends the loop: a network failure is raised, a response returned. `retryAfter` is CEL over `error` yielding a duration or null: a duration is waited before the next attempt instead of both the computed backoff and the `Retry-After` header — no jitter, capped by `maxDelay` — and null leaves both in force, so `honorRetryAfter` applies only when `retryAfter` yields nothing:

```yaml
retry:
  attempts: 5
  retryAfter: !cel "error.code == 'ERR_HTTP_STATUS' && 'x-ratelimit-reset-after' in error.data.headers ? duration(error.data.headers['x-ratelimit-reset-after'] + 's') : dyn(null)"
```

A conditional's two branches answer one type in CEL, so the branch keeping the computed delay is written `dyn(null)`.

An `Http.Client`'s `retry` is resolved once, when the client is created, so a `retryAfter` written there reads no `error` and is a fixed wait (`telo check` refuses one that reads it); a `retryAfter` that reads each failure is written on the request's own policy.

#### 3.2 Network and engine errors

A request that fails at the network layer raises an `InvokeError` that stops execution unless caught or retried. There are three codes, all declared in the kind's `throws:`; no other code stands for a network failure. A client's proxy failing is its own code, `ERR_HTTP_PROXY_FAILED` ([docs/proxy.md](docs/proxy.md#failures)).

**`ERR_NETWORK_UNREACHABLE`** — the request never reached the peer: resolving its name, connecting, or this client's own check of the server's certificate failed. Raised by a request that is [not safe to repeat](#which-requests-a-retry-repeats) only when nothing of the call was sent: once a redirect was answered, or a `401` sent it again with a fresh credential, the same failure is `ERR_NETWORK_CONNECTION_LOST`. It is the one code the kind marks `retryable: true`. `data`:

- `operation` (`Http.Request`), `url` (the URL being requested when it failed, a redirect's target included), `host`, `port` (when the URL has one);
- `reason` — the portable classification, the same on every platform: `name-resolution`, `connection-refused`, `connection-reset`, `host-unreachable`, `connect-timeout`, `tls` or `other`;
- `cause` — the platform's own code (`ENOTFOUND`, `ECONNREFUSED`, `CERT_HAS_EXPIRED`, …), for diagnosis rather than for branching;
- `detail` — the underlying error's message, when it has one beyond the code; `resource` and `setting` when a caller names them.

The mapping from a platform code is `ENOTFOUND` / `EAI_AGAIN` → `name-resolution`; `ECONNREFUSED` → `connection-refused`; `ECONNRESET` / `EPIPE` / a closed socket → `connection-reset`; `EHOSTUNREACH` / `ENETUNREACH` → `host-unreachable`; `ETIMEDOUT` / `UND_ERR_CONNECT_TIMEOUT` → `connect-timeout`; certificate codes, `EPROTO` and `ERR_TLS_*` / `ERR_SSL_*` → `tls`; anything else → `other`. It is the SDK's `networkFailureReason`; the code is chosen by its `networkFailure`.

**`ERR_NETWORK_CONNECTION_LOST`** — the connection failed once the request may have been sent: a refused, reset or timed-out read or write, a connection the peer closed before its answer was complete, a TLS handshake that was reset or that the peer refused with an alert (a missing client certificate), or a failure that cannot be placed. `data` is `ERR_NETWORK_UNREACHABLE`'s. **The outcome is unknown.**

**`ERR_NETWORK_TIMEOUT`** — the request's `timeout` elapsed while connecting, waiting or reading the body. `data`: `url`, `host`, `port`, and `timeout` (a duration). **The outcome is unknown:** the server may have received the request and acted on it, so only a request that is safe to repeat is retried.

Three further failures are not network failures and are never retried by a request's or its client's `retry`. The first two are marked `retryable: false`: the same call fails the same way again, so a step's `retry:` raises them at once too.

**`ERR_HTTP_EGRESS_DENIED`** — the client's `egress` does not admit the destination of the request or of a redirect, so nothing was sent there. `data`: `url`, with any `user:password@` replaced by `***@`, and `host`. The refused address is in the client's log only ([docs/egress.md](docs/egress.md#a-refusal)).

**`ERR_HTTP_URL_INVALID`** — the assembled URL (`baseUrl` plus `url` plus `query`) is not a URL, so nothing was sent. `data.url` is the URL text with any `user:password@` replaced by `***@`.

**`ERR_HTTP_BODY_INVALID`** — a response arrived whole, but its body is not valid JSON though its media type says it is. `data`: `url`, `status`, `contentType` and `reason` (the parser's message). The peer already answered, so a `retry` policy does not send the request again; a connection that drops while the body is still being read is `ERR_NETWORK_CONNECTION_LOST`.

Cancellation stays `ERR_INVOKE_CANCELLED`.

### 4. Execution policies (timeouts and redirects)

- **Timeouts:** the module MUST enforce a default request timeout of 10,000 ms unless overridden. The timeout covers the whole call — every redirect the request follows, and reading the body — and its failure MUST raise `ERR_NETWORK_TIMEOUT`.
- **Fragments:** a fragment in the request URL is never sent; the request target ends at the first `#`.
- **Redirects** are followed before `success`, `retryOn` and `throwOnHttpError` judge the response. Only `301`, `302`, `303`, `307` and `308` carrying a `Location` are followed; a redirect status with no `Location`, and every other `3xx` (`300`, `304`, `305`, `306`), is returned as an ordinary response, and under the default `success` a `304` is a success. `maxRedirects` (integer, at least 0; 5 by default on `Http.Client`, overridable per `Http.Request`) bounds the chain. `0` follows nothing: the first redirect response is returned and judged by `success` like any status, its `status` and `headers.location` readable — what a crawler that dedupes and checks each hop itself wants. When the response after `maxRedirects` redirects is still a followable redirect, the call raises `ERR_HTTP_TOO_MANY_REDIRECTS` with `data` `{ url, status, location, redirects }` — the last URL requested, its status, the raw `Location` header and the limit. It is terminal: never retried, and `retryOn` is not consulted. Each attempt runs the whole chain, and a retry or the credential's 401 re-send repeats it.
- **The next request** follows WHATWG Fetch. A `POST` answered `301` or `302`, and any method but `GET` / `HEAD` answered `303`, becomes a `GET` with no body and without its `content-*` headers; every other case keeps method, body and headers. A kept stream body raises `ERR_HTTP_BODY_NOT_REPLAYABLE`.
- **The target** is the `Location` resolved against the URL that answered it as a browser resolves a link (`Telo.Url.resolve`), so a relative, absolute-path, scheme-relative or absolute reference all work, and its fragment is dropped. One that resolves to no URL, or to a scheme other than `http` / `https`, is `ERR_HTTP_REDIRECT_INVALID`.
- **Credentials stay with their origins.** At the first hop outside the [client's origins](#where-the-credential-goes), every header the credential returned and every one only the client sets, but `accept`, `accept-language`, `content-language`, `content-type` and `user-agent`, is removed. At the first hop to another origin than the ORIGINAL request's that is not between two of the client's origins, `authorization`, `proxy-authorization` and `cookie` are removed from whatever source. Neither is restored by a hop back, and the credential is not consulted again during the chain.

### 5. What is logged

Records are written on the client's resource (on the request's own when it names no client). A completed request logs at `debug` with `http.request.method`, `http.response.status_code` and the elapsed time. A credential or header [withheld](#where-the-credential-goes) from another origin logs at `debug` too. These log higher, because only the *final* outcome reaches the caller:

- a network failure that is **retried** logs at `warn` with `http.request.resend_count` — otherwise a request that failed twice and succeeded on the third attempt is indistinguishable from one that worked first time;
- a failure or a refused status a policy left **unrepeated** with budget to spare, because the request is not [safe to repeat](#which-requests-a-retry-repeats), logs at `warn` as event `telo.retry.withheld`, with `error.type`, `telo.resource.kind` and `telo.resource.name` (the request), `telo.retry.attempt` and `telo.retry.attempts`; a `retryOn` ignored for the same reason logs at `warn`;
- the **401 re-acquire-and-retry** logs at `info`, so a credential that has to be refreshed on every call does not look like one that never expires;
- a **401 or 403 answering a request sent without the client's credential** logs at `info`, naming the origin that answered;
- a **destination `egress` refused** logs at `warn` with `error.type` and, where a name or an address was judged, the refused address as `network.peer.address`.

**The URL is reported as `url.scheme`, `server.address`, `server.port` and `url.path` — never `url.full`.** The query string and any userinfo are dropped rather than scrubbed, so a presigned URL's `X-Amz-Signature`, a `sig` parameter, or `https://user:pass@host` cannot reach a record; a drop cannot be defeated by a parameter name nobody thought to list. The result is deliberately *not* published as `url.full`, which means the absolute URL — a consumer correlating on it would get a value that silently differs from the request actually made. Request and response **headers are never captured**, per the logging spec's opt-in rule for them.

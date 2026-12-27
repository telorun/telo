# Client contract: sending through an `Http.Client`

This is the contract another module's controller uses to send HTTP requests
through a client the author chose. It is normative: every module that sends
through an `Http.Client` calls `send`, and none of them builds a request, applies
a credential or follows a redirect itself.

The code is the module's `exports.code` specifier `@telorun/http-client`,
available to a module that imports `http-client`:

```ts
import { defaultClient, isHttpClient, type HttpClient } from "@telorun/http-client";

const client: HttpClient = resource.client
  ? ctx.resolveRef(resource.client, isHttpClient, () => "Acme.Fetch 'client'", "Http.Client")
  : defaultClient(ctx);
const response = await client.send(
  { url: "/v1/items", method: "GET", responseType: "json" },
  { timeout: 5000, throwOnHttpError: true },
  invokeCtx,
);
```

## Exports

| Export | What it is |
| --- | --- |
| `HttpClient` | `{ namesOrigin?: boolean, send(request, options?, invokeCtx?): Promise<HttpResponse> }`. |
| `isHttpClient(value)` | Whether a resolved `Http.Client` slot value can send. It checks for the `send` method, never a class. |
| `defaultClient(ctx)` | A client with no settings, for a module whose author named no client. It logs and arms its timers on `ctx`, the caller's context. |
| `SendRequest`, `SendOptions`, `HttpResponse`, `CredentialApplier`, `RetryPolicy`, `RetryFailure`, `ResponseClassifier`, `ResponseFacts`, `ResponseType` | The types below. |

## `send(request, options, invokeCtx)`

- **`request`** is `Http.Request`'s input contract: `url` (absolute, or a path
  joined to the client's `baseUrl` as below), `method` (`GET` by default), `query`,
  `headers`, `idempotencyKey` (sent as the `Idempotency-Key` header on every send,
  replacing a header of that name in `headers`), `idempotent` (below), `body`, `bodyEncoding`
  (`utf8` by default) and `responseType` (`json` by default).
- **`invokeCtx`** is the caller's invocation context. Its cancellation aborts
  the send (`ERR_INVOKE_CANCELLED`), and the credential is dispatched under it.
- **The answer** is `Http.Request`'s output, `{ url, status, headers, body }`.
  Under `responseType: stream`, `body` is a `Stream` of bytes. A caller that does
  not read the stream ends it by ending its iteration, and that aborts the request.
- **The failures** are `Http.Request`'s codes: `ERR_HTTP_STATUS`,
  `ERR_HTTP_BODY_NOT_REPLAYABLE`, `ERR_HTTP_PROXY_FAILED`, `ERR_HTTP_EGRESS_DENIED`,
  `ERR_HTTP_URL_INVALID`,
  `ERR_HTTP_BODY_INVALID`, `ERR_HTTP_REDIRECT_INVALID`,
  `ERR_HTTP_TOO_MANY_REDIRECTS`, `ERR_NETWORK_UNREACHABLE`,
  `ERR_NETWORK_CONNECTION_LOST`, `ERR_NETWORK_TIMEOUT` and `ERR_INVOKE_CANCELLED`,
  with the data the module README describes, and
  `ERR_HTTP_CREDENTIAL_ORIGINS_MISSING` for a `credential` option passed to a client
  naming no origin. Messages name the operation `Http.Request`.

### Stating that a request is safe to repeat

`send` re-attempts after every failure the policy covers only a request that is
safe to repeat: one whose `method` is GET, HEAD, OPTIONS, TRACE, PUT or DELETE,
one with an `idempotencyKey` (a null is no key), or one with `idempotent: true`.
Any other request is re-attempted only on `ERR_NETWORK_UNREACHABLE`, which says
that nothing of the call was sent: never on a status, a timeout, a proxy failure
or `ERR_NETWORK_CONNECTION_LOST`. A streamed body whose reading has begun counts as sent: a refused
connection raised by the body's own source is then `ERR_NETWORK_CONNECTION_LOST`.

**A module that sends a repeatable POST passes `idempotent: true`** — a search, a
query, a model call, a write its service deduplicates by content. Nothing is sent
for it. A module that sends any other POST passes nothing.

This decides what `send` itself repeats. What a retry around the calling kind
repeats — a step's `retry:` — is that kind's to state: with
`x-telo-violates-zone: { repeated }` and the codes it marks `retryable: true` or `retryable: false`.

### Options

Each omitted option takes the client's setting, then the default.

| Option | Type | Client setting, then default |
| --- | --- | --- |
| `credential` | `(inputs, invokeCtx) => Promise<output>`, an invocable with `Http.Credential`'s contract | `credential`, then none |
| `timeout` | milliseconds for the whole call, redirects and body included | `timeout`, then 10000 |
| `maxRedirects` | integer, at least 0 | `maxRedirects`, then 5 |
| `retry` | the shared retry policy; replaces the client's whole. What it repeats depends on the request (above) | `retry`, then no re-attempt |
| `success` | a list of statuses, or `({ status, headers, body }) => boolean` | `status < 400` |
| `retryOn` | the same two forms; ignored, and logged, for a request not safe to repeat under a non-zero budget | 408, 429, 500, 502, 503, 504 |
| `retryAfter` | `(error) => duration \| null`, read for each failure | the policy's own `retryAfter`, then none |
| `throwOnHttpError` | boolean | `throwOnHttpError`, then `false` |

- **`credential` replaces the client's own** for this send; the two are never
  both applied. A controller gets one from a reference slot with the SDK's
  `resolveInvocableDispatcher(slot, ctx, describe)`, so the call stays a traced
  dispatch. Header precedence is: the client's default headers, then the
  credential's headers, then the request's own headers. A query parameter the
  credential returns gives way to one the request sets. Where it is sent is the
  client's to say, as for the client's own ([below](#where-the-credential-goes)).
- **`retry`**: `Http.Request` passes the policy its own fields give, read in one
  order `telo check` shares: its `retry.attempts`; else its deprecated `retries`,
  `0` included, which over an omitted `retry` sets the client's count and keeps the
  client's other settings; else no re-attempt under a `retry` with no `attempts`;
  else nothing, so the client's policy holds. A kind that takes a deprecated count
  beside a policy follows the same order.
- **`success` and `retryOn`**: `body` is null for a streamed response. A
  predicate that throws fails the send with what it threw. `retryOn` is consulted
  only for a response `success` rejected.
- **`retryAfter`** must answer a duration of at least zero, or null to keep the
  computed delay. Any other answer is `ERR_INVALID_VALUE`. Without the option, a
  `retryAfter` written in the policy in force is evaluated against the client's
  context with `error` bound.

## Where the credential goes

The **client's origins** are the origin of its `baseUrl` and its `credentialOrigins`.
The credential in force, the send's own included, and the client's `headers` other
than `accept`, `accept-language`, `content-language`, `content-type` and `user-agent`
are sent to those origins only:

- A request to another origin goes without them, and the credential is not called.
- A redirect out of the client's origins drops them, with `authorization`,
  `proxy-authorization` and `cookie` of the request. A redirect between two of the
  client's origins keeps everything. A redirect back restores nothing.
- The headers of the request itself are sent to its `url`, and on a redirect to
  another origin lose `authorization`, `proxy-authorization` and `cookie`.
- **A `credential` option needs a client that names an origin**: through
  `defaultClient(ctx)`, or a client with neither `baseUrl` nor `credentialOrigins`,
  the send throws `ERR_HTTP_CREDENTIAL_ORIGINS_MISSING` before anything is sent. A
  `baseUrl` that is no `http(s)://` URL names none.
- **`namesOrigin` answers it beforehand**, for a module that holds a credential beside a
  client and wants to refuse the pair when it starts. It is read from the running
  client, so it is right for a computed `baseUrl` and for a kind extending `Http.Client`
  whose `base:` sets one, where the client's declaration is not. A client of an older
  `http-client` has no such member: refuse only on `false`, and let the send decide.
- When the answer is a `401` or `403`, the `ERR_HTTP_STATUS` message and an `info`
  record say what was withheld; any other answer leaves a `debug` record.

A module whose own field takes an absolute URL beside a client says in that field's
description that another origin than the client's gets no credential.

## One 401 re-ask, here only

When a credential is in force (the send's own or the client's), was sent and the
response is `401`, `send` calls the credential again with `forceRefresh: true` and sends
the request once more:

- The re-ask is not counted against `retry`, and it happens even at
  `attempts: 0`.
- A second `401` is the answer.
- A request body that is a consumed stream is refused with
  `ERR_HTTP_BODY_NOT_REPLAYABLE` instead.
- The re-ask is logged at `info`.

This is the only place it happens, so every credential kind and every module
sending through a client gets it without writing it.

## Joining `url` to `baseUrl`

A `url` starting `http://` or `https://`, in any case, is used as written and
the client's `baseUrl` is not read. Any other `url` is joined to `baseUrl` with
exactly one `/` between them, however many trailing slashes the base and leading
slashes the `url` carry; an empty `url` gives the base unchanged, and a client
with no `baseUrl` sends the `url` as written. `query` is appended after the join.

| `baseUrl` | `url` | Sent to |
| --- | --- | --- |
| `http://h` | `/a` | `http://h/a` |
| `http://h/` | `/a` | `http://h/a` |
| `http://h/api` | `users` | `http://h/api/users` |
| `http://h/api/` | (empty) | `http://h/api/` |
| `http://h` | `HTTPS://o/y` | `HTTPS://o/y` |
| `http://h` | `httpbin/x` | `http://h/httpbin/x` |

## What a client brings

`send` uses the client's `baseUrl`, `headers`, `timeout`, `maxRedirects`,
`throwOnHttpError`, `retry`, `credential`, `credentialOrigins`, `egress`, `tls` and
`proxy`. A client that declares `egress`, `tls` or a `proxy` sends only after it has started; before that, the
send throws, naming the client. Records, timers and retry backoff use the
client's own context: a declared client's resource, or the caller's for
`defaultClient(ctx)`.

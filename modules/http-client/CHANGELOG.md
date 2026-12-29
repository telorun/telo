# Changelog

## 0.30.0 - 2026-12-29
### Added
* A client sends its credential and headers to its own origins only, and `egress` lists the destinations it may connect to.
  - Breaking: a client with a `credential`, or a header that may identify it, needs a `http(s)://` `baseUrl` or the new `credentialOrigins`; without one it is `HTTP_CREDENTIAL_ORIGINS_MISSING`.
  - Breaking: a request or redirect to another origin goes without them. List that server under `credentialOrigins` to send them there.
  - `credentialOrigins` lists exact origins: a wildcard host is `HTTP_CREDENTIAL_ORIGIN_WILDCARD`.
  - Breaking: a module passing `send` a `credential` needs a client naming an origin, or it is `ERR_HTTP_CREDENTIAL_ORIGINS_MISSING`; the client's `namesOrigin` says whether it does.
  - `egress: [public]` refuses a private address, a name resolving to one and a redirect to one with `ERR_HTTP_EGRESS_DENIED`.
  - A step's `retry:` raises at once a refused destination and an invalid URL.
  - `proxy.noProxy` refuses an entry that can match nothing, as a port above 65535 or `10.0.0.300`.
### Fixed
* The controller holds no comment and is ASCII, so Node keeps it in memory at one byte per character; the license notices of the code it inlines ship as `<path>.LEGAL.txt` beside it.

## 0.29.0 - 2026-12-26
### Added
* Breaking: `ERR_NETWORK_CONNECTION_LOST` is split out of `ERR_NETWORK_UNREACHABLE`, so a catch list naming only the latter misses a lost connection; an unkeyed POST is retried only after the latter.

  - An unkeyed POST under a queue redelivery or a durable re-run is refused by `telo check`; pass `idempotencyKey` (sent as `Idempotency-Key`) or `idempotent: true`

  - A module sending its own repeatable POST through the client passes `idempotent: true` to keep it retryable after any failure

  - `Http.Request` takes `idempotencyKey`, the same on every re-send, and `idempotent`, which `retry` and `telo check` read alike

  - `Http.Request` declares its request fields beside `inputs:`; a value of the wrong type there, such as a number in `query`, is refused

  - `Http.Request` sends a list `body` as JSON

  - `Http.Request` no longer requires `url` in `inputs:`; a request given none fails with `ERR_INPUT_INVALID`

  - A failure left unrepeated with budget to spare is logged as `telo.retry.withheld`
### Fixed
* Request fields baked into an `Http.Request`, a deprecated `retries` beside a client's `retry` and a failed credential refresh now behave as documented.

  - A `responseType` written on an `Http.Request` beside `inputs:` now chooses how the response is read, over `mode`

  - A `bodyEncoding: base64` baked into an `Http.Request` now decodes the body of a call that writes none

  - An `Http.Request`'s own `retries` now sets the count over its client's `retry`, `retries: 0` included, and keeps the client's delays and other settings

  - A credential whose refresh cannot connect after the request was received fails the call with `ERR_NETWORK_CONNECTION_LOST`, not the retryable `ERR_NETWORK_UNREACHABLE`

## 0.28.0 - 2026-12-21
### Added
* Http.Client reaches the network through a proxy or custom TLS, and its send owns the whole request.
  - Http.Proxy and Http.Tls are new kinds a client takes; a proxy failure is ERR_HTTP_PROXY_FAILED.
  - send applies the credential option over the client's own and resends once after a 401.
  - Break: baseUrl and url are joined with exactly one /, so // is no longer sent and baseUrl: https://h/api with url: users now requests /api/users.
* Requires the telo release that reads a kind's role from `extends:`; an older runtime refuses it with MODULE_REQUIRES_NEWER_RUNTIME.

  - Its kinds state their role with `extends:` instead of `capability:`.

## 0.27.0 - 2026-12-20
### Added
* Requires the telo release whose kernel-clock waits keep an application running; an older runtime refuses it with MODULE_REQUIRES_NEWER_RUNTIME instead of ending mid-wait.
### Fixed
* Retries and waits run on the application clock, and !cel retry integers no longer crash the backoff.
  - Waits, timeouts and retries run on the application clock (ctx.clock), so a host stepping its time drives them, and housekeeping timers never keep a finished app alive.
  - A retry policy's `attempts` and `factor` written as `!cel` integers no longer crash the request's backoff.

## 0.26.0 - 2026-12-07
### Added
* Http.Request follows redirects before success, retryOn and throwOnHttpError judge the response: 301, 302, 303, 307 and 308 carrying a Location are followed, any other 3xx (and a redirect without a Location) is returned as an ordinary response. New maxRedirects (integer, at least 0; default 5 on Http.Client, overridable per request): 0 returns the first redirect, and a chain past the limit raises ERR_HTTP_TOO_MANY_REDIRECTS (url, status, location, redirects), never retried. success no longer stops a redirect being followed. The next request follows WHATWG Fetch (a POST answered 301/302 and a non-GET/HEAD answered 303 become a bodiless GET; a kept stream body is ERR_HTTP_BODY_NOT_REPLAYABLE), a Location that is not http or https is ERR_HTTP_REDIRECT_INVALID, and a hop to another origin drops authorization, proxy-authorization, cookie and the credential's headers for good. The request timeout now covers the whole redirect chain. Breaking: Http.Client followRedirects is removed (it was never read; the HTTP_FOLLOW_REDIRECTS_REPLACED migration rewrites false to maxRedirects: 0), Http.Client no longer accepts keys it does not declare, and network failures are InvokeErrors declared in throws: ERR_NETWORK_UNREACHABLE (data.reason: name-resolution, connection-refused, connection-reset, host-unreachable, connect-timeout, tls, other) and the new ERR_NETWORK_TIMEOUT (data.timeout), replacing the bare codes TIMEOUT, CONNECTION_REFUSED, DNS_RESOLUTION_FAILED and SSL_ERROR and the NetworkError marker. Retry, nonRetryable and retryAfter key on the two codes. A route whose handler calls Http.Request now needs a catch-all (UNCOVERED_THROW_CODE).
* Http.Request raises ERR_HTTP_URL_INVALID (data.url, credentials redacted) for a URL that is not a URL instead of a raw TypeError, and ERR_HTTP_BODY_INVALID (url, status, contentType, reason) for a response body that is not the JSON its media type declares; neither is retried, so a retry policy no longer re-sends a request whose answer arrived. ERR_HTTP_STATUS carries the URL that answered, after redirects.
* Http.Request reports where it landed: the output gains url, the final Telo.Url after redirects and without a fragment. A fragment in a request URL is never sent, and a redirect's Location is resolved against the URL that answered it as a browser resolves a link; a Location that resolves to no URL is ERR_HTTP_REDIRECT_INVALID.

## 0.25.1 - 2026-11-22
### Security
* Refreshed locked dependency versions within their declared ranges, as part of a workspace-wide refresh that clears known security advisories.

## 0.25.0 - 2026-11-04
### Added
* Http.BasicAuth: a static credential rendering Authorization: Basic base64(username:password) as UTF-8 (RFC 7617); an empty username or one containing ":" is refused by telo check and at creation (SCHEMA_VIOLATION), and a computed one when the credential is created.
* Http.Request's retry policy honours nonRetryable and retryAfter, which read each failure as error — a network failure under its own code with data.url, a retried response as ERR_HTTP_STATUS with its status, url, headers and body; a duration retryAfter yields is waited instead of both the backoff and the Retry-After header, capped by maxDelay. initialDelay and maxDelay take durations as well as integer milliseconds. On Http.Client, retryAfter is resolved once when the client is created and reads no error.

## 0.24.1 - 2026-11-01
### Fixed
* Reformatted the manifest to the canonical layout (short lists and maps in flow style); no change in behaviour.

## 0.24.0 - 2026-10-30
### Added
* Http.Client takes a tls block applied per client to every request made through it: extra or replacement CA certificates (caMode), a client certificate and key for mutual TLS (with an optional passphrase), a server name override for SNI and host name checks, and insecureSkipVerify for development. Each certificate is inline PEM or a host file. Unparseable or mismatched material fails the client when it starts with ERR_HTTP_TLS_INVALID, the TLS checks never echo the key, and the key is not published in the client's state. Requests through a client without tls are unchanged. The module now requires telo 0.98.0 or newer.

## 0.23.1 - 2026-10-25
### Fixed
* HttpClient.Request parses a response body as JSON when its media type is application/json or carries the +json structured-syntax suffix (RFC 6839), so an application/problem+json error body arrives parsed instead of as text.

## 0.23.0 - 2026-10-07
### Added
* Released under the MIT License from this version: the manifest declares license MIT, and the published artifact carries the MIT license text in a LICENSE file at the module root. Versions already published keep the license they shipped with.

## 0.22.2 - 2026-09-17
### Fixed
* A JSON or URL-encoded request body writes a CEL value in its plain encoding - a timestamp as RFC 3339 text in UTC, a duration as seconds such as 5400s, bytes inside a JSON object as base64url, a uint as its digits - where a duration and a uint used to leave as an empty object and a timestamp in a form body as locale text.

## 0.22.1 - 2026-09-10
### Fixed
* A template body now has ONE reference spelling: every `resources:` entry is named by a literal and every dispatch slot is a `!ref` to one. The `{ kind, name }` object form and the CEL-computed entry name it existed to reach are removed — each template instance owns its children in a child context of its own, so a per-instance suffix bought nothing, while a `!ref` is looked up verbatim and so could never name such an entry. `crud` and `sql-repository` are rewritten to it. `http-client` drops the raw-manifest fallback in `Http.Request`: a client is resolved through `ctx.resolveRef` like every other slot, so a reference that does not resolve says so instead of being explained as a rule about scopes. `assert` gains `Assert.Manifest.expect.runFails`, which runs the manifest as well and asserts it fails — pinning a static verdict to the runtime one in a single test.

## 0.22.0 - 2026-08-29
### Added
* Three static credentials — `Http.BearerToken`, `Http.ApiKeyHeader` and `Http.QueryKey`. `Http.Credential` had exactly one implementation, OAuth's, which is why every module talking to a keyed API grew its own `apiKey` field: a second way to say the same thing, and a second place for the 401 re-acquire-and-retry not to happen. A static credential answers `forceRefresh` with the same material, which the abstract already anticipates. Material that resolved to nothing is refused at the credential rather than sent and answered 401, one indirection from the line that has to change.
### Fixed
* A consumer that stops draining a streamed response no longer leaves the request running. When the returned stream's iterator is returned — which `for await` does on a break or a throw — the reader is cancelled and the request aborted, so an abandoned response stops rather than being read to completion into a stream nobody holds.
* A refused request reports WHY. `throwOnHttpError` raised a status line and discarded the body, so the server's own explanation never reached the caller; under `responseType: stream` the bytes had already arrived and sat unread, which is exactly how an AI provider answers a bad request. The failure body is now read before throwing, in either response type, and the error is a structured `ERR_HTTP_STATUS` carrying the status and the body rather than a bare `Error`. A streamed body also aborts its request when its iterator is returned: a consumer that stops draining used to leave the pump reading — socket open, tokens billing.

## 0.21.1 - 2026-08-16
### Fixed
* Controllers ship as one bundle per module, selected by PURL fragment, and a module-owned library is resolved at load through the import graph instead of being copied into each dependent's bundle. A shared source file compiled into two bundles was two module scopes, so state a module kept beside its instances silently became two of them.

## 0.21.0 - 2026-08-16
### Added
* The `retry` blocks on Client and Request, and the deprecated `retries` count, are declared from the shared retry fragments instead of being written out per kind. Client's copy had drifted — it declared no defaults at all, so a client policy and a request policy disagreed about every value but `attempts`. The schemas stay closed; `honorRetryAfter` is merged onto the shared shape rather than composed with allOf, which could not have kept them closed. The controller now reads the deprecated `delay` duration string as `initialDelay`, the way the step leaf does — the shared shape carries the field, so accepting it and ignoring it would have made one declared policy mean two different things.

## 0.20.0 - 2026-08-15
### Added
* Request bodies can now carry binary. `body` accepts raw bytes and a byte stream alongside a string and an object, with a sibling `bodyEncoding` for a base64 string — the slot `Fs.FileWrite.content` already ships. A byte value used to be JSON-stringified into `{"0":137,...}` with nothing to notice it. A byte stream is sent chunked and is single-shot - any re-send raises ERR_HTTP_BODY_NOT_REPLAYABLE rather than transmitting an empty payload.
* Which responses count as success and which are worth retrying are now declared per request. `success` and `retryOn` each take a list of statuses or a CEL predicate over status, headers and body; `retry` carries attempts, backoff, jitter and Retry-After handling, with the client supplying defaults. Retry used to be network-failures-only. Classification runs before redirect-following, so a status a request declares successful is returned rather than chased. `responseType` reads the body as json, text, bytes or a stream, chosen per call - a binary response read as text corrupts. Http.Request also declares its call contract, so step inputs are type-checked against it; `mode` and `retries` are deprecated aliases.## 0.19.0 - 2026-08-11
### Added
* Http.Request logs its outbound calls: each completed request with method, status and http.client.request.duration (OpenTelemetry's name, in seconds) at debug, a retried network failure at warn, and the re-acquire-and-retry after a 401 at info. Only the final outcome reaches the caller, so a request that failed and was retried — including the common case where the retry succeeds — was previously invisible. The URL is reported as url.scheme, server.address, server.port and url.path: the query string and any userinfo are dropped rather than scrubbed, so no credential can reach a record by construction, and the result is deliberately not published as url.full, which means the absolute URL.## 0.18.0 - 2026-08-09
### Added
* metadata.name is now HttpClient, so the module contributes its kinds under the `HttpClient.<Kind>` canonical prefix instead of `http-client.<Kind>` — a name rather than a slug, in the PascalCase form the manifest grammar asks for. Importers are unaffected: a kind is always written through the import alias the consumer picks (`<Alias>.<Kind>`), and the `exports.kinds` list is unchanged. Only a manifest that names the canonical `<module>.<Kind>` form directly — a legacy bare-string `x-telo-ref`, or a diagnostic matched by its text — sees the new prefix.## 0.17.0 - 2026-08-08
### Added
* Every `x-telo-ref` slot now declares what this module does with the target: `use: dependency` (held and read), `call` (control transfers during the invocation and returns), `detached`, `trigger.inbound`, `trigger.consumer`, or `schema` for a slot that only names a shape. Slots that accepted `Telo.Invocable | Telo.Runnable` through an `anyOf` now say `Telo.Executable`, the new built-in parent of both. Wiring manifests are unchanged — this is schema metadata, and it is what lets `telo check` answer whether control reaches a referenced resource, and when.## 0.16.0 - 2026-08-01
### Added
* The controller now ships inside the module artifact as a bundle (pkg:telo/local/js) instead of being fetched from npm at load. Importing this module needs no npm registry at run time, and its version is a single number again: metadata.version. The kernel builds the controller from source while the module is a working copy, so a checkout needs no build step.## 0.15.0 - 2026-07-31
### Added
* Data shapes are declared with the kernel built-in `Telo.JsonSchema` instead of `Type.JsonSchema`, so the module no longer imports `std/type` to describe its own contracts. Identical behaviour; `Type.JsonSchema` still resolves for anyone who prefers it, though the `type` module is now deprecated.## 0.14.0 - 2026-07-29
### Added
* Update controller @telorun/http-client to 0.10.0.## 0.13.0 - 2026-07-27
### Added
* Reference slots name their target as an alias-qualified kind (`<Alias>.<Kind>`, `Self.<Kind>`, `Telo.<Kind>`) instead of the `<namespace>/<module>#<Kind>` identity string, so a constraint resolves through this module's own `imports:` map and stays pinned to the version it imports. `metadata.namespace` is dropped — a module's location is the ref it is published under, never anything it declares about itself.## 0.12.1 - 2026-07-27
### Fixed
* Rewrite the library and kind descriptions for the hub's semantic search: each one now states what it does in a single paragraph, without kind names, references to the modules that implement it, or wording that only made sense against the module's history. The README is corrected alongside: reference and CEL syntax the analyzer no longer accepts, unpinned version tags, and examples that named fields or kinds that do not exist.
Declare `metadata.categories` — the domain labels the hub groups its browse view by and the editor filters its resource picker with.## 0.12.0 - 2026-07-27
### Added
* Update controller @telorun/http-client to 0.9.0.## 0.11.0 - 2026-07-19
### Added
* Update controller @telorun/http-client to 0.8.0.## 0.10.0 - 2026-07-19
### Added
* Declare repository and license in module metadata, published as org.opencontainers.image.* annotations on OCI.## 0.9.0 - 2026-07-18
### Added
* Declare `exports.kinds` explicitly, listing every kind the module already exported implicitly, and add a `metadata.description` to every exported kind (and exported resource) so the discovery hub can index them for semantic search. No change to what importers can reference — the module previously relied on the loader treating an absent `exports.kinds` as "export everything", and now states its public kind surface outright.## 0.8.0 - 2026-07-14
### Added
* Update controller @telorun/http-client to 0.7.0.## 0.7.0 - 2026-06-07
### Added
* Schema `examples:` on its kinds so the MCP `get_module_manifest` tool gives authors a copyable template per kind.## 0.6.0 - 2026-06-05
### Added
* Update controller @telorun/http-client to 0.6.0.## 0.5.0 - 2026-06-05
### Added
* Update controller @telorun/http-client to 0.5.0.## 0.4.1

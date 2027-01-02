# Changelog

## 0.54.1 - 2027-01-02
### Fixed
* Serving a request costs less CPU: per-request state and the request logger are set up only as far as the request needs them.

## 0.54.0 - 2026-12-31
### Added
* Each request is one unit of work: one `http.server.request` record saying how it ended, and `telo.unit.id` on every line logged while it was handled.
  - Breaking: `httpserver.request_id` leaves request records; search by `telo.unit.id`.
  - Breaking: `http.server.request.duration` is now `telo.unit.duration`, in seconds.
  - Breaking: `http.server.request.span_failed` is gone; a failure after the record is `http.server.request.failed_after_close`.
  - Breaking: the separate records of an unclaimed failure and of a failed reply stream are gone; the error is on `http.server.request`.
  - A request whose client left now writes its record too.
  - A `HEAD` on a streaming route ends at the headers and closes the stream.
  - `Log.setUnitAttributes` fields appear on the request's record and span.
### Fixed
* A mount's `logging.level` also covers its own `path` with a query string, and a mount without one no longer takes the level of a mount above it.
* A vulnerability scan of the module no longer reports CVE-2026-162274 or CVE-2026-162277 in the `glob` it embeds for serving static files; neither flaw was reachable.

## 0.53.0 - 2026-12-29
### Fixed
* The server takes less memory: `Http.Reference` no longer holds its browser bundle, and the controller is ASCII code with no comment.

  - `Http.Reference` streams its browser bundle from disk per request instead of holding about 4.7 MB of text for the application's life, and a missing bundle fails at init.

  - The controller holds no comment and is ASCII, so Node keeps it at one byte per character; the license notices of the code it inlines ship as `<path>.LEGAL.txt` beside it.

## 0.52.0 - 2026-12-26
### Added
* `listen.port` takes a port whose protocol runs over the one served: `acme.example/sync+http`, or `acme.example/sync+https` under `listen.tls`.
* Open pages reload over the same connection when `telo run --watch` changes a handler; the server keeps its socket.

## 0.51.0 - 2026-12-21
### Added
* `Http.Server` takes an operation as a content type parser and as the not-found handler.

  - Breaking: `contentTypeParsers[].parser` takes a `Telo.Operation` and refuses a task; point it at an operation.

  - Breaking: `notFoundHandler.invoke` takes a `Telo.Operation` and refuses a task; point it at an operation.

  - A content type parser now runs as a dispatched invocation, with its own span.

  - Requires the telo release that reads a kind's role from `extends:`; an older runtime refuses it with MODULE_REQUIRES_NEWER_RUNTIME.
* Request parts are read into the type their schema declares, cookies included, and judged by the runtime's validator.
  - A query, path, header or cookie value reads as integer, number or boolean per its schema.
  - A request schema accepts Telo formats such as css-selector and typed members such as Telo.Duration.

## 0.50.0 - 2026-12-13
### Added
* `Http.Authorization` takes its policy's inputs as an `inputs` map like every other call site: `authorization: { policy, inputs: { action, resource? } }`. The policy slot passes `principal` and `context` itself, so the policy's input contract judges the written inputs at `telo check` (a missing `action` is `CONTRACT_INPUTS_MISMATCH`). The old `authorization: { policy, action, resource? }` spelling is rewritten at load by the library migration `HTTP_AUTHORIZATION_INPUTS_MOVED`, and `telo migrate` writes it back.

## 0.49.0 - 2026-12-07
### Added
* An Http.Api route's request.schema may reference a named shape ($ref: "telo://<Alias>/<Shape>"), read in the scope of the module that wrote the route, a templated kind's body included: the request is validated and decoded by it (a Telo.Duration arrives as a duration), a refused value is a 400 at its pointer, and the OpenAPI document lists the shape's plain twin as a component.
* An `Http.Server` configured with a port supplied `0` serves the socket the kernel assigned on `127.0.0.1` instead of binding, whatever `listen.address` it writes; `http.server.started` then carries `server.socket.supplied_by: kernel` and `status.localUrl` is on `127.0.0.1`.
* Docs and README examples declare each port's protocol (protocol: http), and the testing guidance supplies port 0 and reads status.ports.
* `Http.Server` `listen` is a `Telo.ListenAddress` (http, https under TLS): the `tls` setting moved from the top level to `listen.tls`, and a legacy top-level `tls` is rewritten by the library migration `DEPRECATED_HTTP_SERVER_TLS` (`telo migrate` writes it back). A port wired into a TLS server declares `protocol: https`, and a loopback `listen.address` on a network port is refused.
* The mount and route schemas write `x-telo-context-nullable-when` with `matches: { enum: [allow] }` in place of the legacy `equals: [allow]`; a manifest using the module is unaffected.
* Under telo run --watch, every open page of an application reloads by itself after each edit. Each kernel the watch session builds carries an opaque watchGeneration (ctx.watchGeneration, inherited by child applications); an Http.Server under one answers /_telo/live-reload/events and /_telo/live-reload/client.js at its root and appends a script tag to the HTML a document navigation gets (see docs/live-reload.md), and ui-react cancels the page's telo:live-reload event and revalidates its documents in place, so mounted state and unsaved input survive. It also reopens its event stream when the browser gave up on it. Nothing changes outside a watch run.
### Fixed
* An Http.Api route answers a request body refused inside a union (oneOf / anyOf) with the findings of the branch the body meant, judged as telo check judges it, instead of one issue per branch the validator tried.
* TLS on a socket the host or kernel holds reports a failed handshake as on a bound socket: plain HTTP sent to a TLS port is logged as ERR_SSL_HTTP_REQUEST and a rejected client certificate carries network.peer.address.

## 0.48.0 - 2026-11-29
### Added
* Added `Http.Server.preferredTimeZones` and `request.timeZone`: the viewer's time zone is resolved once per request from `preferredTimeZones`, then the `telo-time-zone` cookie, then the Application's `timeZone`, then `UTC`, and a response that read it varies by `Cookie`. `preferredLanguages`, `preferredTimeZones` and `authentication.throttle.key` now read one shared `HttpDispatch.RequestHead`, so `request.method`, `request.ip` and `request.targetUri` are readable in `preferredLanguages` too.
* The request time zone guide writes the viewer's calendar date as `dateIn(clock.now, request.timeZone)` and explains that one response reads one `clock.now`.
### Fixed
* Http.Reference's browser page title now defaults to the API title of the server's openapi.info, as documented, instead of "Scalar API Reference".
* The OpenAPI document lists each response status under exactly the media types the route's returns: declares, each with its schema when it declares one. A text/plain response was documented as application/json.

## 0.47.0 - 2026-11-27
### Added
* The request validator reads a route schema's `pattern`, `patternProperties` keys and `format: regex` as RE2, through the same seam as every Telo validator, and a route's request and response schemas are judged before the app runs: a pattern RE2 cannot read (a lookahead, a backreference) is refused by `telo check` at the pattern, and the load is refused with it. Breaking: such a route no longer starts, and `.`, `\s` and `\S` in a request pattern match as RE2 matches them.

## 0.46.0 - 2026-11-24
### Added
* Http.Server parses every request body whose media type has the +json suffix (application/merge-patch+json, application/problem+json, a vendor type, under any top-level type, parameters ignored) exactly as application/json: same charset handling, maxBodyBytes accounting, 400 for malformed JSON and validation against the route body schema. A contentTypeParsers entry naming one exact +json type replaces the built-in parse for that type; a stream body for a +json type still needs a { contentType, stream: true } entry. Before, such a body was refused with 415.
* Mounts can verify signed requests. `Http.FromBodySignature` reads a webhook provider's signature over the body (Stripe, GitHub, Slack, Shopify and Standard Webhooks are recipes of its `signature`, `timestamp` and `base` fields) and `Http.FromMessageSignature` reads an RFC 9421 message signature (`label`, `components`), each handing `AuthSignature.Verifier` the signed bytes. A mount or route listing a source that reads the body has the whole body read first, within the route's `maxBodyBytes` (a longer one is the usual 413 before any verifier runs), and every parser, stream and mount then receives exactly the verified bytes. `Http.CredentialRequest` gains `targetUri` and, for such a source, the sensitive `body`; a source's reading may publish `readsBody`. A mount reads the body only through the server. `authentication` on a mount and a route also gains `throttle: { budget, key? }`, which bounds refused credentials per client (the key defaults to `request.ip`) before any verifier runs or body is read: a spent `RateLimit.Budget` answers 429 with `Retry-After` and the new `ERR_HTTP_AUTHENTICATION_THROTTLED`, accepted credentials and requests with none spend nothing, and a budget store that fails is a 503 with `stage: throttle`. `http-server` now imports `rate-limit`.

## 0.45.0 - 2026-11-22
### Added
* Each staged source declares the package its files are a release of (`purl` in `sources:`), the identity a software bill of materials lists.
* Http.Api routes accept method QUERY, the safe method that carries a body, validated as a POST body is and answered by a 400 with issues at /body/… when refused. The cookie origin check treats QUERY as a POST, and a cross-origin QUERY needs cors.methods to list it. The generated OpenAPI document is now 3.2.0 for every server declaring openapi:, listing a QUERY route under its path item query key, so a reader limited to 3.1 or earlier no longer reads it.
### Fixed
* Http.Reference renders QUERY operations: the bundled Scalar reference is updated to 1.80.0, which lists a QUERY route beside the other operations.
### Security
* Updated @fastify/static to 10.x, which fixes the path traversal that bypassed route guards for Http.Static (GHSA-83w8-p2f5-377r, GHSA-x428-ghpx-8j92, GHSA-8pvw-jcv7-9cmj, GHSA-pr96-94w5-mx2h), fastify to 5.12.5 or later (GHSA-p68q-wchp-6fh7, GHSA-hwr6-493r-vm6h) and ajv's fast-uri to a patched release (GHSA-v2hh-gcrm-f6hx).

## 0.44.2 - 2026-11-12
### Fixed
* A request whose path holds a percent-escape that does not decode is answered as a request no route matches — by the mount's not-found handler, notFoundHandler, or the bare 404 problem — and passes the request log, span, unknownHosts and mount access like any request, instead of Fastify's own 400 FST_ERR_BAD_URL body.

## 0.44.1 - 2026-11-12
### Fixed
* A mount that needs time to register (such as a UI app building its browser entries) now has up to 120 seconds before the server fails to start with a plugin timeout, instead of 10 seconds.

## 0.44.0 - 2026-11-09
### Added
* Http.Server reports the URL its socket listens on as status.localUrl (https under tls, a wildcard address written as localhost), and its http.server.started record gains url.full with the same value.
* Http.Server serves a host-supplied socket: when the process embedding the kernel holds the socket of listen.port, the server serves the connections that host admits (the bytes the host already read replayed first, WebSocket and other upgrades included) and binds nothing, and gives the socket back when it stops. Requires the telo release that carries it.
### Fixed
* `requires.telo` now holds the measured floor: the lowest published telo that reads this module.

## 0.43.1 - 2026-11-08
### Fixed
* Documentation links now point at telo.run pages and hub module pages instead of the repository tree.

## 0.43.0 - 2026-11-06
### Added
* A mount declaring protectedResource: must name a verifier in its authentication (PROTECTED_RESOURCE_WITHOUT_AUTHENTICATION at check, ERR_PROTECTED_RESOURCE_WITHOUT_AUTHENTICATION when the server is created); a verifier declaring no issuer is allowed, and the metadata then has no authorization_servers.
* A mount's protectedResource: publishes its RFC 9728 protected-resource metadata at /.well-known/oauth-protected-resource<path>, unauthenticated and on the mount's hostnames, derived from its verifiers' issuers and its sources' bearer methods, and names the document as resource_metadata in every challenge of the mount's 401s. A mounted kind receives the mount's access as a fourth register argument.
* A route handler and the not-found handler are dispatched exactly the map their `inputs:` evaluates to: a route writing none dispatches `{}` (it used to be handed the request), a written `{}` is `{}`, and nothing is spread or nested into the map. A handler that needs the request writes `inputs: { request: !cel "request" }`.
* Http.Api names its handler call site (/routes/<i>/handler) in a failure's Telo trace, and the Http.Api.streamFailed event's error is now the failure's error value (type, message, Telo stack and frames, hostStack only for an uncoded failure) instead of a raw JavaScript stack. Requires telo >=0.130.0.
* `Http.Server`'s mount `guard.inputs` and `notFoundHandler.inputs` and `Http.Api`'s route `inputs` declare `default: {}`, so `telo check` judges a call written without `inputs:` as sending `{}` to its target.
* Mounts authenticate and authorize their callers. A mount's `authentication` tries verifiers in order, each with a credential source (`Http.FromAuthorization`, `FromBasic`, `FromHeader`, `FromQuery`, `FromCookie`, `FromClientCertificate`, `FromForwardedIdentity`), and `authorization` asks a policy; an `Http.Api` route overrides either. Handlers read the caller as `request.principal`, non-null where every mount reaching the route denies anonymous callers. A missing, malformed or refused credential is a 401 with every challenge, a denial a 403 naming the missing scopes, a cookie-authenticated cross-site request that changes state a 403, and a failed check a 503, each through the `catches:` ladder (`ERR_HTTP_UNAUTHENTICATED`, `ERR_HTTP_FORBIDDEN`, `ERR_HTTP_CROSS_ORIGIN_REFUSED`, `ERR_HTTP_ACCESS_CHECK_UNAVAILABLE`), and a catch-all where they can arrive is typed by them. A server leaving one mount open while others authenticate is refused (`MOUNT_IMPLICITLY_PUBLIC`), as are an unsatisfiable authentication and a forwarded identity behind no trusted proxy or on a route.
### Fixed
* The returns-and-catches guide and the streaming test now show serving SSE as a Stream.Map into Sse.Frame records piped through Sse.Encoder, which no longer takes bare values.

## 0.42.0 - 2026-11-04
### Added
* Cookies on Http.Server and Http.Api: every request context — route inputs, returns and catches, scope-level catches, a guard's inputs and catches, the not-found handler and preferredLanguages — carries request.cookies, the Cookie header read per RFC 6265 with the first of a repeated name winning and each value as sent; a route's request.schema.cookies types request.cookies.<name>, is validated as text the way a query is (a refused cookie is answered 400 ERR_INPUT_INVALID at /cookies/<name>) and is documented as in: cookie parameters; a returns or catches entry's cookies are written as Set-Cookie lines and documented as a Set-Cookie response header; preferredLanguages reading a cookie adds Cookie to the response's Vary; and Set-Cookie in a route's headers, like Content-Type, is refused at creation as well as by telo check.
* Http.Server serves client certificates fully: tls.clientCertificate takes optional, which asks for a certificate and completes the handshake without a valid one, and needs clientCa as required does; tls.minVersion (TLSv1.2, the default, or TLSv1.3) sets the oldest protocol negotiated; every request context carries request.tls ({ protocol }, null on a plain socket) and request.clientCertificate (null, or subject, issuer, serialNumber, fingerprint256, validFrom, validTo, subjectAltNames, pem, verified and via), read the same on Node and Bun; and forwardedClientCertificate { header, format: xfcc | pem | base64-der } reads a certificate a TLS-terminating proxy forwards, as verified: false, via: proxy, an unreadable header yielding null and logging http.server.forwarded_certificate.unreadable. Declaring forwardedClientCertificate on a server that trusts no proxy is refused by telo check (HTTP_FORWARDED_CERTIFICATE_UNTRUSTED) and at creation (ERR_HTTP_FORWARDED_CERTIFICATE_UNTRUSTED). Every server now accepts connections on a listener it owns and hands each to HTTP once its TLS handshake completes: a TLS connection closed before it is served (a handshake error, the 120-second handshake timeout, a peer hanging up, or a certificate refused under required) is logged as http.server.tls_handshake.failed with the peer address and the reason; under required the certificate is judged after the handshake, so a refused client sees its connection closed rather than a TLS alert; stopping closes idle and handshaking connections at once and each busy one after its response, running the app's close hooks while it waits so a hook ending a long-lived response (an event stream) lets the stop finish; and a hostname listen.address (localhost) is bound on every address it resolves to on one port, an address the host has no interface for skipped and logged as http.server.address_unavailable.
* The request language is negotiated once per request and read as request.lang in every request context (inputs, returns, catches, guards): Accept-Language by quality and RFC 4647 lookup over the application's served languages, landing on the application's lang:. Http.Server.preferredLanguages (a CEL expression over request returning tags) is tried first, for a cookie, path prefix or query parameter. With more than one served language a response whose production read the language carries Content-Language and Vary, and a problem's detail is worded in request.lang.

## 0.41.2 - 2026-11-01
### Fixed
* Reformatted the manifest to the canonical layout (short lists and maps in flow style); no change in behaviour.

## 0.41.1 - 2026-11-01
### Fixed
* An expression in an `Http.Server` `notFoundHandler.returns` entry is now typed against `request` (`method`, `path`, `host`, `params`, `query`, `headers`, `body`) and `result` (the `invoke:` target's `outputType`), as the server evaluates it — before, `telo check` and the load refused every such expression as `CEL_IN_NON_EVAL_FIELD`.
* The documentation no longer recommends the deprecated JavaScript script kind; its examples use the step grammar with CEL instead.

## 0.41.0 - 2026-10-30
### Added
* Http.Server takes a tls block to serve HTTPS: a certificate and private key (inline PEM or host files, optional passphrase) and, for mutual TLS, clientCa with clientCertificate set to required. Unreadable or mismatched material fails the server's creation with ERR_HTTP_TLS_INVALID without echoing the key. Omitted, the server speaks plain HTTP as before.

## 0.40.0 - 2026-10-25
### Added
* A catches: entry may omit body: only under application/problem+json, the media type of the default problem it renders; telo check refuses a bodiless entry under any other content key.
* Every catch list — a route, a router, the server, a guard and `notFoundHandler` — marks its caught members with `x-telo-caught-member`, so inside an entry `error.data` and the new `problem.data` binding are typed from the `data` of the codes the entry matches, and a `when:` comparing `problem.code` proves coverage as `error.code` does. `notFoundHandler.catches` gains its context: `request` (`path`, `host`, `method`, `ip`, `query`, `headers`, `params`), `error` and `problem`.
* Every catches context — a route's, a router's, the server's, a guard's and notFoundHandler's — declares error.displayMessage, the caught failure's display message as its record (null when it has none), beside error.message.
* Every catches context's problem binding declares title, detail and data nullable, so a member read through one needs a guard, and holds them as null at run time where the problem has none.
* Every error the server builds itself is now an RFC 9457 problem sent as application/problem+json — members type (about:blank), title, status, detail (the error's display message, formatted with its data), code and data — and the developer message never reaches the client. This replaces the {error: {code, message, data}} envelope (a throw no catches entry claims, a catches entry with no body, 413 ERR_REQUEST_BODY_TOO_LARGE, 421 ERR_HOST_NOT_SERVED), the 400 {error: ValidationError, details} body, now code ERR_INPUT_INVALID with data.issues of { pointer, keyword, params } where pointer is a JSON Pointer into the request (/body/month, /query/sort), and Fastify's own body for a crash, a malformed request and the default 404, now the bare { type, title, status }. A catches entry with no body renders its default problem as application/problem+json whatever its key, and an error is never refused for Accept: an entry whose keys match nothing renders its first. Every catches entry's CEL, its when: included, reads the problem binding at run time. Http.Server declares ERR_REQUEST_BODY_TOO_LARGE and ERR_HOST_NOT_SERVED with their display messages; the module now writes in lang en and requires telo >=0.123.0.

## 0.39.1 - 2026-10-23
### Fixed
* Http.Server accepts a computed (`!cel`) integer for `trustProxy`, `cors.optionsSuccessStatus` and `cors.cacheControl`, Http.Static for `maxAge`, and a not-found handler's result may answer with a computed `status`; each behaves as the same literal does. Before, `trustProxy` and `maxAge` refused the server at start, the preflight and not-found responses failed with 500, and `cacheControl` was dropped. A value no number holds exactly is refused, naming the resource and the field.

## 0.39.0 - 2026-10-23
### Added
* `contentTypeParsers` is an entry list: each entry is identified by its `contentType` and dispatches to its `parser`, so an editor lists a server's parsers as it lists its mounts.
* Directory slots declare entry: directory, so telo check refuses a file wired where a directory is wanted (HOST_PATH_ENTRY_MISMATCH) and the kernel refuses an existing file there when the resource is created. Requires telo 0.121.0.

## 0.38.0 - 2026-10-17
### Added
* Breaking: every Http.Server must be edited. The socket moved under listen: { address, port } (listen.port required, listen.address defaulting to 0.0.0.0), and the top-level host/port spelling is refused by the resource rule HTTP_SERVER_LISTEN_MOVED (ERR_HTTP_SERVER_LISTEN_MOVED at creation). baseUrl is removed with no replacement and the server schema is closed, so it and any other undeclared key are a SCHEMA_VIOLATION; the OpenAPI servers entry is relative, or the request's own origin under trust. Added routing by host: a mount's hostnames lists references to Telo.PublicUrl / Telo.PublicHostPattern needs (never domain names), applied to every route the mount registers. The host picks a precedence class before the path is matched: mounts naming it exactly, then each pattern naming it (longest literal suffix first), then unrestricted mounts and, for a host no entry claims, the port's customDomains mount. ERR_HTTP_ROUTE_DUPLICATE names the method, path and both mounts when two mounts of one class register one route; ERR_HOSTNAMES_PORT_MISMATCH names a need served on another port. request.host (Host or :authority, X-Forwarded-Host only behind trustProxy / trustForwardedHeaders) is in every request context. unknownHosts: reject answers any other non-IP host 421 ERR_HOST_NOT_SERVED, refused without hostnames (HTTP_UNKNOWN_HOSTS_NO_HOSTNAMES) and beside a customDomains need (ERR_HTTP_UNKNOWN_HOSTS_CUSTOM_DOMAINS). Http.Reference serves the OpenAPI document of the requesting host's routes. The Listening event carries address and port.

## 0.37.1 - 2026-10-13
### Fixed
* Http.Server's host field description says what the bind address decides: the default 0.0.0.0 is reachable from other machines, 127.0.0.1 from the same machine only.

## 0.37.0 - 2026-10-10
### Added
* Request bodies are bounded. Http.Server takes maxBodyBytes (an integer of at least 1, default 1048576) for every mount, and an Http.Api route's own maxBodyBytes replaces it for that route, larger or smaller; no value switches the limit off. No more than that many bytes of a body are ever buffered or handed to a handler. A body over the limit is answered 413 with Connection: close and the error envelope, code ERR_REQUEST_BODY_TOO_LARGE, data maxBodyBytes and the declared contentLength. The answer is the server's own: no catches list sees it, and its request span ends rejected with that error type. Breaking: streamed bodies (contentTypeParsers stream: true) and multipart bodies were unlimited and are now counted as the handler pulls them, so a route taking more than 1 MiB must set maxBodyBytes; the chunk that crosses the limit cancels the request's invocation with reason request-body-too-large and the 413 is sent at that moment, with whatever the handler already wrote left as it is. Breaking: the 413 for a buffered body was the framework's own body (statusCode, code FST_ERR_CTP_BODY_TOO_LARGE, error, message) and is now the envelope. Breaking: a streamed request.body reaches a mount as an async iterable of byte chunks, no longer the raw request stream. Breaking: a request body not read to its end is no longer drained: the connection is closed after the response. Whenever a response is finished while the body has not arrived in full, whoever wrote it, it carries Connection: close when its headers were not yet sent and the connection is closed at its end otherwise; a body that had arrived in full keeps the connection. New docs page: request-bodies.md.

## 0.36.0 - 2026-10-08
### Added
* BREAKING: a request body is validated as the value it is and no longer coerced to the type its schema declares. A value of another JSON type at a typed property ("5" for an integer, 1 for a boolean), and a null at a property typed string, integer, number or boolean, is now a 400 in the request-validation envelope naming the property (location: body), where it used to be converted ("5" to 5, null to "" / 0 / false) and accepted. A property that may be null declares it (type: [string, "null"]). Query, path-parameter and header values are text by transport and are still read into their declared types; defaults are still applied and undeclared properties are still kept or refused as the schema says.
### Fixed
* A request refused by its route's schema now names what was refused. Each entry of the 400 envelope's details[] is built from the validator's own finding: location is the validated part (body, query, params, headers); path names the refused field from that part's root, property names joined by a dot and a list position written in brackets against its list (note, address.street, items[0].name); message is the validator's own sentence (must NOT have more than 5 characters, must match format "date", must be integer). A missing required property and a property the schema does not declare are each named themselves, the parent's path plus the name. Before, every refusal but a missing required property arrived with an empty path and a message cut out of the validator's prose. The envelope's fields and status are unchanged; a client that matched the old message text must match the new.

## 0.35.0 - 2026-10-07
### Added
* Released under the MIT License from this version: the manifest declares license MIT, and the published artifact carries the MIT license text in a LICENSE file at the module root. Versions already published keep the license they shipped with.

## 0.34.3 - 2026-10-05
### Fixed
* A handler's CEL now reads request.query and request.params: the router hands each of the transport's bags over as a map in the CEL value domain, where Fastify builds them with a prototype of its own and every expression reading one failed, answering HTTP 500.

## 0.34.2 - 2026-10-04
### Fixed
* A handler's CEL now reads request.query and request.params: the router hands each of the transport's bags over as a map in the CEL value domain, where Fastify builds them with a prototype of its own and every expression reading one failed, answering HTTP 500.

## 0.34.1 - 2026-10-03
### Fixed
* `request.body` is untyped in a route's `inputs:` and in `notFoundHandler.inputs` until the route's `request.schema.body` declares it. It was declared an object, which a request never guaranteed — a posted JSON array is accepted — so `telo check` refused `!cel "request.body"` wired into an argument of any other type. `request.query`, `request.headers` and `request.params` stay maps.

## 0.34.0 - 2026-09-28
### Added
* A mount entry on Http.Server may carry a guard: an invocable run for every request that matches one of that mount's routes, after CORS and before the request body is read. A normal return lets the request through; a throw refuses it, rendered by the guard's own catches: list, then the server's; a throw no entry claims is the built-in 500 envelope, so a failing guard never lets a request through. CORS preflight, sibling mounts without a guard and requests matching no route never reach it. The guard's inputs: are CEL over request.headers, query, path, method and ip, checked against the guard's declared input by telo check, and its throws are owed a rendering like any other dispatch site. A mount's path, when and logging are now evaluated per field at startup instead of through a compile mark on the whole mounts list, which is what leaves a guard's CEL to run per request; nothing that was accepted before changes meaning.
* Every request is one span opened by Http.Server before CORS, a mount's guard and body parsing, named '<METHOD> <route>' with http.request.method, http.route and http.response.status_code, ending when the response completes (streamed and hijacked replies included) as ok, rejected, failed or cancelled. The guard, content-type parsers, route handlers, the not-found handler and MCP tool calls all run on its context, so a client disconnect cancels the guard as well as the handler. A request carrying a W3C traceparent continues the caller's trace. Breaking: Http.Api no longer opens a span of its own, and the mount contract is register(app, prefix, requestScope); Http.Api refuses a request when registered without a scope (ERR_HTTP_REQUEST_SCOPE_MISSING). Requires telo >=0.104.0.

## 0.33.0 - 2026-09-22
### Added
* Every declared request location is read through its schema before CEL sees it, so a request field declared `type: integer` arrives in `request.*` as an int rather than a double.
* Breaking: Http.Static root is a Telo.HostPath: an absolute directory. Write a directory that ships with the module as `root: !module-path ./public` — publish and packaging carry it with no files: entry — and one on the host from a variable declared x-telo-type: Telo.HostPath. A relative literal is refused (HOST_PATH_RELATIVE); it used to be resolved against the declaring manifest, which pointed a packaged application at its unpack cache. Requires telo >=0.98.0.

## 0.32.0 - 2026-09-19
### Added
* A request body that declares additionalProperties false now refuses a property it does not declare. BREAKING for an API whose clients send extra fields: those requests previously succeeded with the undeclared value silently discarded, and now answer 400. A misspelled field name was the common case and was indistinguishable from success until someone read the row back. A schema that leaves the object open accepts extra properties and passes them to the handler as before.
### Fixed
* A response header built from CEL is accepted again. Header values were typed as strings, so a computed one — Retry-After from a rate limiter, Location from a created id — arrived as a compiled CEL object and the route was refused at boot with a message about the header rather than about CEL. The dispatcher already expanded them; only the validation disagreed.
* A response header whose CEL yields something that is not text now fails with the header name, the status entry and the type it produced. Loosening the header type so a computed header could be sent left nothing checking what CEL returned, so an object or an integer reached Node and failed inside the server with a message naming none of the three. A number is rendered.

## 0.31.1 - 2026-09-17
### Fixed
* A timestamp, duration or bytes value in a JSON response body is written in its plain encoding - RFC 3339 text in UTC, seconds such as 5400s, base64url - where a duration and a uint used to arrive as an empty object and bytes as an object keyed by index; NaN and Infinity arrive as the strings NaN, Infinity and -Infinity, and a map with int or bool keys as an object keyed by their text. A request schema slot declaring Telo.Timestamp, Telo.Duration or Telo.Bytes is validated and documented in OpenAPI as the text a client sends, arrives in CEL as the value itself, and text its encoding does not read is a 400 ValidationError whose details name each refused field's path.

## 0.31.0 - 2026-09-15
### Added
* Breaking: the controllers ship inside the module artifact instead of being installed from npm at load, and Scalar's browser bundle ships in the assets layer, fetched only by an application that declares an Http.Reference. Requires telo >=0.91.0.

## 0.30.0 - 2026-09-09
### Added
* `Http.Api` and `Http.Server` each accept a `catches:` list of their own, so error rendering is declared once per scope instead of restated on every route. A route's own entries are tried first, then its router's, then the server's; a throw no entry claims renders the same `{error: {code, message, data}}` envelope with status 500 that an unmatched throw produced before, so a manifest declaring no scope-level list is unchanged on the wire. Scope entries see `error` and the request's `path` / `method` / `ip`; `query` / `body` / `params` stay with a route's own list, because there is no single route to type them from. A route entry with no `when:` deliberately overrides both outer lists for that route alone.
Crossing the mount boundary is a rethrow rather than a wider mount contract, so the server's list reaches every mount — a third-party one and an `Mcp.HttpEndpoint` included — and `notFoundHandler`, whose own entries are still tried first. `dispatchCatches` therefore no longer invents a response: it reports whether an entry matched and leaves what an unmatched throw means to the caller, which is the only side that knows whether another rung follows. A caller outside this repository that relied on the built-in 500 must render `errorEnvelope(error)` itself when the call returns false.
Coverage moves with it. `UNCOVERED_THROW_CODE` and `UNBOUNDED_UNION_NEEDS_CATCHALL` are now asked once per dispatch site over every list that can render its throws, so a route declaring no `catches:` under a router that covers everything reports nothing — left per-list they would have fired on precisely the manifests this enables. A server-level catch-all consequently satisfies the unbounded-union rule for every mounted route.
This module needs no higher `requires: telo:` floor, verified by execution: a previous runtime reads it with no issues, because both new annotation forms degrade to silence there. An APPLICATION writing a scope-level `catches:` should declare one, though — such a runtime skips the list and so reports its routes as uncovered.
A route's `returns:` and `catches:` now anchor at `HttpDispatch.Outcomes/$defs/*` like every other outcome slot, instead of carrying a fourth inline copy of those shapes. The entry shapes are also CLOSED now, so a misspelled key is reported wherever it is written — a route's copy always rejected one and the shared carrier did not, which made the identical typo an error on a route and silence in a `notFoundHandler`.

## 0.29.1 - 2026-08-29
### Fixed
* A streaming route's handler throw union is now declared by the `ai` operations it commonly mounts, so a route mounting one must cover its codes with a `catches:` entry or a catch-all. Previously the union was empty and the analyzer could check nothing.

## 0.29.0 - 2026-08-23
### Added
* Controllers return their effects from `init()` / `run()` instead of implementing `teardown()`: each allocation is written beside the inverse that undoes it, and the runtime unwinds them last-in-first-out. A failure part-way through startup now recovers what it already allocated — a bound port releases the kernel hold and unregisters the routes, a connection that fails its health check destroys its pool — and the retry starts from a freshly constructed resource. Declares `requires: telo: '>=0.82.0'`, since an older runtime discards what a controller returns and would allocate nothing.
* Mounts declare their entry grammar (`entries` / `matcher` / `handler`), so the editor renders them as an ordered list of mount points rather than as a set of nodes — making mount order, which is match order, visible and editable.

## 0.28.0 - 2026-08-21
### Fixed
* Declare `inputs: /inputs` on the route handler's `x-telo-ref`, naming the sibling map that holds the call's arguments. Nothing previously tied a route's `inputs:` to the handler it invokes, so an editor could not offer the target's declared input keys there.

## 0.27.0 - 2026-08-20
### Added
* Http.Reference declares a referrer rule requiring the server that mounts it to declare an openapi: block, so a reference with nothing to render is a telo check error on the server's mount slot rather than a failure at boot.
* `Http.Reference` serves the API documentation as a mountable router: the OpenAPI document the server collects is rendered at the prefix its mount declares, alongside the document itself as JSON and YAML. A mount entry now also takes `when:`, resolved once at startup, so the docs — or any other router — can be left out of a production deployment entirely rather than registered and hidden. BREAKING: declaring `openapi:` no longer serves anything by itself; the fixed /reference route is gone, and an app that wants the docs mounts an Http.Reference where it wants them.
### Fixed
* An Http.Server that failed to initialize reported Fastify's duplicate-route error instead of the reason it failed. The multi-pass init loop calls init() again on a resource that failed — which is how a mount not yet injected gets its second chance — while a route registers exactly once, so the second pass raised FST_ERR_DUPLICATED_ROUTE and buried the first failure. Route registration is now resumable: each mount records that it attached and a later pass registers only what is still missing, so a retry that can succeed still does and one that cannot reports its real cause.
* Switch off Fastify's own per-request log lines through the `logController` option and require fastify 5.12, removing the FSTDEP023 deprecation warning the top-level `disableRequestLogging` option now emits. A numeric `trustProxy` hop count is passed to Fastify as the predicate it means, since fastify 5.12 no longer honours the numeric form.

## 0.26.0 - 2026-08-16
### Added
* A multipart request body is accepted out of the box, as raw bytes. Fastify ships parsers for JSON and urlencoded only, so a route receiving a file upload answered 415 before any handler ran — naming a media type the author really did send and pointing at no fix. Raw rather than text because decoding a multipart body as a string corrupts every binary part. A `contentTypeParsers` entry for an exact multipart type still works and takes precedence for that type alone — Fastify consults exact-string parsers before pattern ones — so customizing form-data leaves related and mixed on the default.

## 0.25.0 - 2026-08-11
### Added
* Http.Server emits its own access record instead of passing Fastify's through, so the log is this kind's contract rather than one framework's prose — which is what lets a Rust or Go implementation of the kind produce records a single consumer can read. Each record carries an event_name (http.server.started, http.server.request, http.server.request.started, http.server.stopped); consumers key on that, never on the message text. Attributes follow OpenTelemetry conventions — http.route (the low-cardinality matched template) rather than url.path, and http.server.request.duration in seconds. One info record per request on completion instead of two, with the received-side record at debug where it still catches a request that hangs. Severity follows the response: info, except a 5xx which is error. A mount entry may carry its own logging.level, so a health endpoint polled every second or a static mount serving a built SPA can go quiet (level: warn) while the rest of the server keeps logging — the import-scoped threshold cannot express this, because one server is a single resource in a single scope. A quietened mount still reports its own 500. See docs/log-events.md.
### Fixed
* Http.Server request records no longer leak unbounded cardinality or misreport the server. http.route fell back to the concrete URL when no route matched, so an unauthenticated 404 scan wrote arbitrary strings into the info-level attribute dashboards group on; the key is now omitted, which is also what OpenTelemetry requires with no match. http.server.stopped is emitted only for a server that actually listened, so a consumer pairing start with stop never sees an unmatched close. url.scheme reports the socket rather than the advertised baseUrl, which is routinely https behind a TLS terminator while the socket is plaintext. The logger adapter is also injected unconditionally: gating it on info handed Fastify its null logger at level: warn and silently dropped every diagnostic Fastify owns — its error-handler failures, reply-send failures and aborted-request hooks — which are exactly the records warn is meant to keep.## 0.24.0 - 2026-08-09
### Added
* metadata.name is now HttpServer, so the module contributes its kinds under the `HttpServer.<Kind>` canonical prefix instead of `http-server.<Kind>` — a name rather than a slug, in the PascalCase form the manifest grammar asks for. Importers are unaffected: a kind is always written through the import alias the consumer picks (`<Alias>.<Kind>`), and the `exports.kinds` list is unchanged. Only a manifest that names the canonical `<module>.<Kind>` form directly — a legacy bare-string `x-telo-ref`, or a diagnostic matched by its text — sees the new prefix.## 0.23.0 - 2026-08-08
### Added
* Every `x-telo-ref` slot now declares what this module does with the target: `use: dependency` (held and read), `call` (control transfers during the invocation and returns), `detached`, `trigger.inbound`, `trigger.consumer`, or `schema` for a slot that only names a shape. Slots that accepted `Telo.Invocable | Telo.Runnable` through an `anyOf` now say `Telo.Executable`, the new built-in parent of both. Wiring manifests are unchanged — this is schema metadata, and it is what lets `telo check` answer whether control reaches a referenced resource, and when.## 0.22.0 - 2026-07-30
### Added
* Update controller @telorun/http-server to 0.18.0.## 0.21.0 - 2026-07-27
### Added
* Reference slots name their target as an alias-qualified kind (`<Alias>.<Kind>`, `Self.<Kind>`, `Telo.<Kind>`) instead of the `<namespace>/<module>#<Kind>` identity string, so a constraint resolves through this module's own `imports:` map and stays pinned to the version it imports. `metadata.namespace` is dropped — a module's location is the ref it is published under, never anything it declares about itself.
### Fixed
* Update controller @telorun/http-server to 0.17.1.## 0.20.1 - 2026-07-27
### Fixed
* Rewrite the library and kind descriptions for the hub's semantic search: each one now states what it does in a single paragraph, without kind names, references to the modules that implement it, or wording that only made sense against the module's history. The README is corrected alongside: reference and CEL syntax the analyzer no longer accepts, unpinned version tags, and examples that named fields or kinds that do not exist.
Declare `metadata.categories` — the domain labels the hub groups its browse view by and the editor filters its resource picker with.## 0.20.0 - 2026-07-27
### Added
* Update controller @telorun/http-server to 0.17.0.## 0.19.1 - 2026-07-20
### Fixed
* Update controller @telorun/http-server to 0.16.1.## 0.19.0 - 2026-07-20
### Added
* Update controller @telorun/http-server to 0.16.0.
* Request logging now goes through Telo's structured logger. Fastify's Pino instance is replaced with a Telo-backed adapter, so request records are Telo records at the source and inherit the root Application's `logging:` block — level, encoding, redaction, and sinks. The `logger:` field now means "enable request logging" rather than being a raw Fastify passthrough. Headers are not captured by default.## 0.18.0 - 2026-07-19
### Added
* Declare repository and license in module metadata, published as org.opencontainers.image.* annotations on OCI.## 0.17.1 - 2026-07-14
### Fixed
* Update controller @telorun/http-server to 0.15.2.## 0.17.0 - 2026-07-12
### Added
* Describe exported resource kinds via metadata.description for semantic discovery.## 0.16.1 - 2026-07-06
### Fixed
* Update controller @telorun/http-server to 0.15.1.## 0.16.0 - 2026-06-23
### Added
* Update controller @telorun/http-server to 0.15.0.## 0.15.1 - 2026-06-20
### Fixed
* Update controller @telorun/http-server to 0.14.1.## 0.15.0 - 2026-06-20
### Added
* Update controller @telorun/http-server to 0.14.0.
* Add the `Http.Static` mount — serve a directory of static assets (built SPA, plain HTML, images) on an Http.Server, with a manifest-relative `root`, `spaFallback` for client-side routing, and `maxAge` / `immutable` cache control.## 0.14.0 - 2026-06-20
### Added
* Update controller @telorun/http-server to 0.13.0.## 0.13.0 - 2026-06-18
### Added
* Update controller @telorun/http-server to 0.12.0.## 0.12.1 - 2026-06-16
### Fixed
* Update controller @telorun/http-server to 0.11.1.## 0.12.0 - 2026-06-15
### Added
* Update controller @telorun/http-server to 0.11.0.## 0.11.0 - 2026-06-07
### Added
* Update controller @telorun/http-server to 0.10.0.
* Module `description` and schema `examples:` for registry / MCP discovery (`search_modules` + `get_module_manifest`).
### Fixed
* Validate `Http.Server` mounts strictly — each entry now requires `mount:` and rejects unknown keys, so a misnamed or missing mount reference is caught at `telo check` instead of failing only at boot.## 0.10.0 - 2026-06-07
### Added
* Update controller @telorun/http-server to 0.9.0.## 0.9.0 - 2026-06-06
### Added
* Document the OpenAPI seams on Http.Api routes — request field gains a description pointing at request.schema, and content[mime].schema notes it feeds the generated OpenAPI response. Adds a fully-documented route example (request.schema + response schema with field examples).## 0.8.2 - 2026-06-06
### Fixed
* Clarify the response body field accepts a YAML object (auto-serialized to JSON); don't embed a JSON string.## 0.8.1 - 2026-06-05
### Fixed
* Update controller @telorun/http-server to 0.8.1.## 0.8.0 - 2026-06-05
### Added
* Update controller @telorun/http-server to 0.8.0.## 0.7.0 - 2026-06-04
### Added
* Update controller @telorun/http-server to 0.7.0.## 0.6.1

# Changelog

## 0.26.0 - 2026-12-31
### Added
* A streamed reply that fails is reported on the request, also behind an SSE or NDJSON encoder.
  - Breaking: `dispatchReturns` takes the request's trace (`context`, `reject`) before `streamError`.
  - Breaking: `ResponseSink.stream` drops `onError` and rejects when the body is not delivered.
  - `RequestTrace.reject` takes `{ unclaimed: true }` for a failure nothing had an answer for.

## 0.25.0 - 2026-12-29
### Fixed
* The controller holds no comment and is ASCII, so Node keeps it in memory at one byte per character; the license notices of the code it inlines ship as `<path>.LEGAL.txt` beside it.

## 0.24.0 - 2026-12-21
### Added
* Requires the telo release that reads a kind's role from `extends:`; an older runtime refuses it with MODULE_REQUIRES_NEWER_RUNTIME.

  - Its kinds state their role with `extends:` instead of `capability:`.

## 0.22.0 - 2026-11-29
### Added
* Added `timeZone` on the request scope (`forRequest(request).timeZone`) beside `lang`, and the exported `HttpDispatch.RequestHead` shape of what a transport knows of a request before its body.
### Fixed
* A route's response mapping is one expansion pass: its headers, cookies and body read the same clock.now.

## 0.21.0 - 2026-11-27
### Added
* The request matcher's `schema.params`, `query`, `body`, `headers` and `cookies`, and a return or catch entry's `content.<type>.schema`, are typed as JSON Schema (`telo://manifest#/$defs/JsonSchema7`) instead of any object. Breaking: a value there that is not JSON Schema, or a pattern RE2 cannot read, is refused by `telo check` and at load as `DEPENDENT_SCHEMA_MISMATCH`; a boolean schema is admitted. This version requires the telo release that compiles those schemas, since an older one would check no route's method, status or schemas.

## 0.20.0 - 2026-11-22
### Added
* The shared request matcher accepts QUERY as a method, taking a body like POST; a transport that cannot carry it narrows method in its own schema.
### Security
* Refreshed locked dependency versions within their declared ranges, as part of a workspace-wide refresh that clears known security advisories.

## 0.19.2 - 2026-11-09
### Fixed
* `requires.telo` now holds the measured floor: the lowest published telo that reads this module.

## 0.19.1 - 2026-11-08
### Fixed
* Documentation links now point at telo.run pages and hub module pages instead of the repository tree.

## 0.19.0 - 2026-11-06
### Added
* A cookies: entry whose expires is null writes a browser-session cookie, with no Expires or Max-Age, so a login route can pass an optional expiry straight through.
* A request's scope (`RequestTrace`) carries `principal`, the caller its mount authenticated, or null.

## 0.18.0 - 2026-11-04
### Added
* Cookie declarations: the abstract HttpDispatch.Cookie (name, an RFC 6265 token never spelling a __Host- or __Secure- prefix; httpOnly, default true; sameSite Strict | Lax | None, default Lax; partitioned, default false) and three kinds — HostCookie, rendered __Host-<name> with Secure, Path=/ and no Domain; SecureCookie, rendered __Secure-<name> with Secure, an optional domain and a path (default /); and UnprefixedCookie, with domain, path and secure (default true), where sameSite None and partitioned true both need secure — each refused as SCHEMA_VIOLATION by telo check and at creation, and a computed attribute breaking the same rules refused when the declaration is created. Each publishes its normalized attribute record (CookieAttributes). Outcomes return and catch entries gain cookies, a list of { cookie, value?, maxAge?, expires? } rendered as one Set-Cookie line each in written order; a maxAge of zero or less clears the cookie with Max-Age=0 and a past Expires under the declaration's own scope; a computed value that is not cookie-octets fails the response with ERR_COOKIE_VALUE_INVALID. Request.schema gains cookies. Content-Type and Set-Cookie in an entry's headers are refused statically. ResponseSink.setHeader takes a list, the header's complete set of lines in order, never comma-joined, an empty list removing it; parseCookieHeader and setCookieLine are exported.
* RequestTrace carries lang, the request language negotiated for the request.
* RequestTrace carries tls, the TLS session of the request's socket as a RequestTls ({ protocol }) or null, and clientCertificate, the client certificate the transport received or a trusted proxy forwarded as a ClientCertificate (subject, issuer, serialNumber, fingerprint256, validFrom, validTo, subjectAltNames, pem, verified, via) or null; both types are exported.

## 0.17.1 - 2026-11-01
### Fixed
* Reformatted the manifest to the canonical layout (short lists and maps in flow style); no change in behaviour.

## 0.17.0 - 2026-10-25
### Added
* dispatchCatches binds error.displayMessage in every catch entry's CEL: the caught failure's display message record, or null when it has none.
* errorEnvelope is removed; problemDetails(status, failure?) renders an RFC 9457 problem from a status and a coded failure ({ code, data?, displayMessage? }) — type about:blank, title the registered reason phrase (httpReasonPhrase), status, detail the display message formatted with data, code and data — with PROBLEM_MEDIA_TYPE (application/problem+json) beside it. dispatchCatches takes the failure's displayMessage, binds problem, the default problem each entry renders under its own status, in every entry's CEL including when:, renders an entry with no body as that problem under application/problem+json, and renders an entry whose content keys Accept refuses under its first key rather than a 406. dispatchReturns answers a refused Accept with a 406 problem whose code is ERR_NOT_ACCEPTABLE (was NOT_ACCEPTABLE, exported) and data.available.
* The Catches shape requires body: under every content key but application/problem+json, so telo check refuses a catch entry with no body: under text/plain, application/json or any other key, whose default problem would otherwise be sent as application/problem+json under a key that names another media type.
* The problem binding in a catch entry's CEL holds title, detail and data as null where the problem has none; the rendered problem still omits them.

## 0.16.0 - 2026-10-17
### Added
* HttpDispatch.Request publishes $defs/Hostname, one entry of a host matcher: a reference to a Telo.PublicUrl or Telo.PublicHostPattern need. The library exports the hostname matching every HTTP transport applies: normalizeRequestHost, isIpLiteral, hostnameMatcher, hostnameMatcherOfOrigin, hostnameClaim (an exact host, then the longest pattern suffix), sameHostnameMatcher and describeHostnameMatcher.

## 0.15.0 - 2026-10-07
### Added
* Released under the MIT License from this version: the manifest declares license MIT, and the published artifact carries the MIT license text in a LICENSE file at the module root. Versions already published keep the license they shipped with.

## 0.14.0 - 2026-09-28
### Added
* RequestScope and RequestTrace: the request scope an HTTP transport hands every mount as the third argument of register(app, prefix, requestScope), giving each request's span context and a way to report the error that decided the response.

## 0.13.1 - 2026-09-19
### Fixed
* A response header built from CEL is accepted again. Header values were typed as strings, so a computed one — Retry-After from a rate limiter, Location from a created id — arrived as a compiled CEL object and the route was refused at boot with a message about the header rather than about CEL. The dispatcher already expanded them; only the validation disagreed.
* A response header whose CEL yields something that is not text now fails with the header name, the status entry and the type it produced. Loosening the header type so a computed header could be sent left nothing checking what CEL returned, so an object or an integer reached Node and failed inside the server with a message naming none of the three. A number is rendered.

## 0.13.0 - 2026-09-09
### Added
* `Http.Api` and `Http.Server` each accept a `catches:` list of their own, so error rendering is declared once per scope instead of restated on every route. A route's own entries are tried first, then its router's, then the server's; a throw no entry claims renders the same `{error: {code, message, data}}` envelope with status 500 that an unmatched throw produced before, so a manifest declaring no scope-level list is unchanged on the wire. Scope entries see `error` and the request's `path` / `method` / `ip`; `query` / `body` / `params` stay with a route's own list, because there is no single route to type them from. A route entry with no `when:` deliberately overrides both outer lists for that route alone.
Crossing the mount boundary is a rethrow rather than a wider mount contract, so the server's list reaches every mount — a third-party one and an `Mcp.HttpEndpoint` included — and `notFoundHandler`, whose own entries are still tried first. `dispatchCatches` therefore no longer invents a response: it reports whether an entry matched and leaves what an unmatched throw means to the caller, which is the only side that knows whether another rung follows. A caller outside this repository that relied on the built-in 500 must render `errorEnvelope(error)` itself when the call returns false.
Coverage moves with it. `UNCOVERED_THROW_CODE` and `UNBOUNDED_UNION_NEEDS_CATCHALL` are now asked once per dispatch site over every list that can render its throws, so a route declaring no `catches:` under a router that covers everything reports nothing — left per-list they would have fired on precisely the manifests this enables. A server-level catch-all consequently satisfies the unbounded-union rule for every mounted route.
This module needs no higher `requires: telo:` floor, verified by execution: a previous runtime reads it with no issues, because both new annotation forms degrade to silence there. An APPLICATION writing a scope-level `catches:` should declare one, though — such a runtime skips the list and so reports its routes as uncovered.
A route's `returns:` and `catches:` now anchor at `HttpDispatch.Outcomes/$defs/*` like every other outcome slot, instead of carrying a fourth inline copy of those shapes. The entry shapes are also CLOSED now, so a misspelled key is reported wherever it is written — a route's copy always rejected one and the shared carrier did not, which made the identical typo an error on a route and silence in a `notFoundHandler`.

## 0.12.0 - 2026-08-21
### Added
* Declare the known media types on the returns/catches `content:` maps as `propertyNames.examples`, so an editor can suggest them. `examples` rather than `enum` keeps the set open — any valid media type is still accepted.

## 0.11.0 - 2026-08-09
### Added
* metadata.name is now HttpDispatch, so the module contributes its kinds under the `HttpDispatch.<Kind>` canonical prefix instead of `http-dispatch.<Kind>` — a name rather than a slug, in the PascalCase form the manifest grammar asks for. Importers are unaffected: a kind is always written through the import alias the consumer picks (`<Alias>.<Kind>`), and the `exports.kinds` list is unchanged. Only a manifest that names the canonical `<module>.<Kind>` form directly — a legacy bare-string `x-telo-ref`, or a diagnostic matched by its text — sees the new prefix.## 0.10.0 - 2026-08-08
### Added
* Every `x-telo-ref` slot now declares what this module does with the target: `use: dependency` (held and read), `call` (control transfers during the invocation and returns), `detached`, `trigger.inbound`, `trigger.consumer`, or `schema` for a slot that only names a shape. Slots that accepted `Telo.Invocable | Telo.Runnable` through an `anyOf` now say `Telo.Executable`, the new built-in parent of both. Wiring manifests are unchanged — this is schema metadata, and it is what lets `telo check` answer whether control reaches a referenced resource, and when.## 0.9.0 - 2026-07-27
### Added
* Reference slots name their target as an alias-qualified kind (`<Alias>.<Kind>`, `Self.<Kind>`, `Telo.<Kind>`) instead of the `<namespace>/<module>#<Kind>` identity string, so a constraint resolves through this module's own `imports:` map and stays pinned to the version it imports. `metadata.namespace` is dropped — a module's location is the ref it is published under, never anything it declares about itself.
### Fixed
* Update controller @telorun/http-dispatch to 0.4.2.## 0.8.1 - 2026-07-27
### Fixed
* Rewrite the library and kind descriptions for the hub's semantic search: each one now states what it does in a single paragraph, without kind names, references to the modules that implement it, or wording that only made sense against the module's history.
Declare `metadata.categories` — the domain labels the hub groups its browse view by and the editor filters its resource picker with.## 0.8.0 - 2026-07-19
### Added
* Declare repository and license in module metadata, published as org.opencontainers.image.* annotations on OCI.## 0.7.0 - 2026-07-12
### Added
* Describe exported resource kinds via metadata.description for semantic discovery.## 0.6.0 - 2026-06-07
### Added
* Module `description` so registry search and the MCP `search_modules` tool surface the module's purpose.
* Encoder reference slot uses the unified `!ref` form; the legacy `oneOf` string / `{kind, name}` shapes are removed from the schema.## 0.5.0 - 2026-06-06
### Added
* Clarify that request.schema and returns content[mime].schema drive the generated OpenAPI document (request params/body, response schema), and advise filling fields with type/description/examples.## 0.4.1

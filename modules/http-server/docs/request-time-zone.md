# Request time zone

Every request has a viewer's time zone: `request.timeZone`, an IANA zone name (`Europe/Warsaw`, `UTC`) that is always present, in every context `request.lang` is — a route's `inputs`, `returns` and `catches`, router and server `catches`, mount guards and the not-found handler. It is resolved once per request, before the guard, and typed `string` of `format: time-zone`, so it feeds a zone argument with no cast:

```yaml
returns:
  - status: 200
    content: { application/json: { body: { today: !cel "dateIn(clock.now, request.timeZone)" } } }
```

`clock.now` is an instant and carries no zone, and the catalog's date functions mean UTC without one. Write `dateIn(clock.now, request.timeZone)` to mean the viewer's date. Every expression of one response reads the same `clock.now`, so a date and the instant it was derived from never straddle midnight.

## Order of preference

1. The names `Http.Server.preferredTimeZones` returns, in order.
2. The `telo-time-zone` cookie.
3. The Application's `timeZone:`.
4. `UTC`.

Steps 3 and 4 are the kernel's. A name that is not a zone (exact case: `Europe/Warsaw`, not `europe/warsaw`, `CET` or `+02:00`) is skipped and logged as `telo.time_zone.candidate_rejected` with `time_zone.source` and `time_zone.candidate`: a `warn` when the application named it (`preferredTimeZones[<i>]`), a `debug` when the client did (the cookie). A request never fails because of a zone.

`preferredTimeZones` is an optional CEL expression evaluated per request over `request` — the request head, `HttpDispatch.RequestHead` (`method`, `path`, `targetUri`, `host`, `headers`, `query`, `cookies`, `ip`, `tls`, `clientCertificate`; no `timeZone`) — returning a list of zone names. Any other result, or a list holding a non-string entry, is refused with `ERR_PREFERRED_TIME_ZONES_INVALID` (the request is answered 500). A zone name written literally as a list entry that names no zone is refused by `telo check`.

```yaml
kind: Http.Server
metadata: { name: server }
listen: { port: 8080 }
preferredTimeZones: !cel "'tz' in request.cookies ? [request.cookies.tz] : []"
mounts: [{ mount: !ref api }]
```

A zone the user picked and the app stored in a cookie of its own goes here, ahead of the browser's report.

## The `telo-time-zone` cookie

The client's report of its detected zone. A browser renderer writes it; the server only reads it. Its attributes are the contract a writer follows:

- name `telo-time-zone`, value the zone name;
- `Path=/`, `SameSite=Lax`, `Max-Age=34560000` (400 days);
- `Secure` on https, and not `HttpOnly` — a script writes it.

## Vary

A response whose production read `request.timeZone` carries `Vary` holding `Cookie`, plus every header `preferredTimeZones` reads (a computed header name makes it `Vary: *`); an existing `Vary` is merged. A response that never read it carries no `Vary` for it. Reading the query or the path adds nothing.

## Notes

- `request.timeZone` is not enumerable on the `request` object: it is read by name, and reaches a handler only when its `inputs:` map names it.
- A mount registered by another module reads it from its request scope: `requestScope.forRequest(request).timeZone` (see `@telorun/http-dispatch`). Reading it is what makes the response vary.

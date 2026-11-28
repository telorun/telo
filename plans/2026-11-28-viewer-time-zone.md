---
status: done
priority: medium
depends-on: []
packages: [sdk, cel/nodejs, cel/rust, analyzer/nodejs, analyzer/rust, kernel/nodejs, kernel/rust, modules/http-server, modules/http-dispatch, modules/ui, modules/ui-react, examples/ui-showcase, apps/hub, apps/authoring-agent, docs]
refinement: not-started
---

# The viewer's time zone

## Problem

Nothing in Telo knows which time zone the person on the other end is in.
- **A route** computing "this month's report" or an email saying "due today" can only write `today()`, which is UTC, or hard-code a zone.
- **A page** has no zone at all.
- **Once pages evaluate CEL**, the browser would guess its own zone while the server has none. "Today" on the page and "today" in the route then disagree for every viewer far from UTC.

`lang` already solves the same problem for the language: the transport negotiates it per request (`request.lang`, `Http.Server.preferredLanguages`, then `Accept-Language`, then the Application's `lang`). The zone has no counterpart, and no HTTP header or Client Hint carries one. The only proposal, an IETF draft from 2009, expired.

## Constraints

None.

## Surface

**Added**
- `timeZone`: an Application-only key beside `lang`, the default zone.
  - It is a literal or compile-time `!cel` over `variables`, resolved at load.
  - Without it the default is `UTC`.
  - On a `Telo.Library` it is `SCHEMA_VIOLATION`.
- `time-zone`: a Telo format for an IANA zone name the host's zone database knows, `UTC` included. Fixed offsets (`+02:00`) and abbreviations (`CET`) fail it.
- `ERR_TIME_ZONE_UNKNOWN`: a resolved `timeZone` at load that names no zone, naming the key, the value and its source.
- `ctx.resolveTimeZone(candidates)`: the kernel's one resolution step.
  - Each candidate is labelled with its source and whether the application or the client supplied it.
  - It returns the first known zone, else the Application's `timeZone`, else `UTC`.
- `telo.time_zone.candidate_rejected`: a log record with `time_zone.source` and `time_zone.candidate` (at most 64 characters). It is `warn` for an application-supplied candidate and `debug` for a client-supplied one.
- `request.timeZone`: the request's resolved zone (`string`, `format: time-zone`), in every context `request.lang` is in, non-enumerable.
- `Http.Server.preferredTimeZones`: CEL over the request view returning zone names in preference order.
- `ERR_PREFERRED_TIME_ZONES_INVALID`: answered 500 when `preferredTimeZones` returns anything but a list of strings.
- The `telo-time-zone` cookie: the client's report of its detected zone. Its attributes are `Path=/`, `SameSite=Lax`, `Max-Age` 400 days, `Secure` on https, and not `HttpOnly`.
- `timeZone` on http-dispatch's request scope (`forRequest(request).timeZone`), beside `lang`.
- `timeZone` on `UiReact.App`'s application document: the zone resolved for that request.
- `timeZone` on the `time` node and the `list` time column, with its wire field. It is optional: a literal, or a chain whose source declares `format: time-zone`.
- The `sdk/formats/time-zone.json` conformance lists.

**Changed**
- The request view `preferredLanguages` reads becomes one named shape. `preferredTimeZones` reads the same shape.
- `Vary`: a response whose production read `request.timeZone` varies by `Cookie` plus every header `preferredTimeZones` reads.
- The `time` node and list time column draw in the delivered zone, not the browser's.

**Removed**
None.

## Solution

**One concept, split the way `lang` is.** The kernel owns the vocabulary, the default and the resolution step. Each transport that has a viewer owns how that viewer states a zone on its wire, and exposes the result on its inbound context as `timeZone`. On HTTP the order is:
1. `preferredTimeZones`, in order: the app's own choice, such as a zone the user picked and the app stored in a cookie of its own, a query parameter, or a header.
2. The `telo-time-zone` cookie.
3. The Application's `timeZone`.
4. `UTC`.

Rungs 3 and 4 are inside `ctx.resolveTimeZone`, so a WebSocket upgrade or a later viewer-bearing transport resolves identically. The zone is resolved once per request, before the guard.

**No viewer, no zone.** A queue worker, a schedule or an MCP tool call has no ambient zone. There the zone is data: a schedule kind's own `timeZone` field, a message field, a tool input. The Application's `timeZone` is not readable from CEL anywhere, so a background job cannot silently fall back to it.

**The browser reports through a cookie.** `ui-react`'s renderer writes `telo-time-zone` at boot, before its first request, from `Intl.DateTimeFormat().resolvedOptions().timeZone`, whenever the cookie differs. A cookie is the only client-held channel that reaches a navigation, a plain link and a form post.

The renderer writes the report before its first request, so every document it holds was resolved with it; the shell carries no document. When the cookie changes behind an open page — another tab booting in another zone, or the machine's zone changing — the documents it holds no longer match what its requests resolve. So the renderer remembers the report its documents were requested under, re-reports when the viewer returns to the page (focus, or a restore from the back/forward cache), compares before every request, and on a difference revalidates every document it holds once. Those documents are digest-ETagged, so where the application's own choice still wins, the revalidation is a 304 and nothing redraws.

**The page never overrides the server.** The delivered `timeZone` is the page's zone: the `time` node draws in it, and the browser-CEL plan's `locale.timeZone` is exactly it. So a page and a route agree on "today" by construction.

**Bad zones fall through and are logged.** A request never fails because of a zone. A candidate the database does not know is skipped and logged as `telo.time_zone.candidate_rejected`. A typo in the app's own data (`warn`) reaches the author; a stale or forged cookie (`debug`) does not alarm anyone.

At check time, `preferredTimeZones` is typed `list<string>` of `format: time-zone`, so a literal that names no zone is refused. A resolved zone keeps the spelling the database gives it and is not canonicalised. "Is this a zone" is one predicate, exported by `@telorun/cel` (which owns the calendar) and used by both analyzers' format check, `ctx.resolveTimeZone` and the catalog's literal guards.

**Catalog functions keep UTC.** `today()`, `nowIso()`, `dateIn`, `isoIn`, `startOfMonth` and `addMonths` mean UTC with no zone. A route writes `today(request.timeZone)`. An expression's meaning is fixed by its text, wherever it runs.

## Decisions

- **The kernel owns the default and the validation, and transports own the wire.** A default on `Http.Server` would give a second viewer transport its own default and its own validation. A kernel-level inbound field has no kernel inbound context to live on.
- **`timeZone` is the name.** It is the converged term (ECMA-402 `timeZone`, Kubernetes CronJob `spec.timeZone`, Rails `time_zone`, Django `TIME_ZONE`).
- **`preferredTimeZones` mirrors `preferredLanguages` exactly.** It is one negotiation pattern on one kind. A list lets a bad candidate fall through to the next instead of masking the browser's report. A single value cannot do that, and putting the default inside the expression would let it outrank the report.
- **The report is a cookie only.** A header on renderer fetches never reaches a navigation, and two channels can disagree. A `__Host-` prefix needs `Secure`, so the report would silently never be stored on plain-http development servers.
- **Rejected candidates are skipped and logged.** Refusing a bad cookie lets any client break every request. Skipping silently, as `lang` does for an unserved tag, would show every viewer the default forever with nothing pointing at the mistyped profile zone.
- **No ambient zone in catalog functions.** A context-dependent default makes `today()` mean different things in different places, invisible to `telo check` and to a reader. Rails needs lint rules to undo exactly that.
- **No zone names are shown or translated.** Nothing displays a zone's name, so no CLDR metazone data is added. A zone picker lists IANA names as data, with labels the app supplies.

## Complete example after the change

```yaml
kind: Telo.Application
metadata: { name: Reports }
lang: en
timeZone: !cel "variables.defaultTimeZone"
variables:
  defaultTimeZone: { env: DEFAULT_TIME_ZONE, type: string, format: time-zone, default: Europe/Warsaw }
ports:
  http: { env: PORT, protocol: tcp, default: 8080 }
imports: { Http: ../../modules/http-server, Ui: ../../modules/ui, UiReact: ../../modules/ui-react }
targets: [!ref server]
---
kind: Http.Server
metadata: { name: server }
listen: { port: !cel "ports.http" }
preferredTimeZones: !cel "'tz' in request.cookies ? [request.cookies.tz] : []"
mounts:
  - { path: /api, mount: !ref routes }
  - { path: /, mount: !ref ui }
---
kind: Http.Api
metadata: { name: routes }
routes:
  - request: { path: /report, method: GET }
    handler: { kind: Telo.Value, value: {} }
    returns:
      - status: 200
        content:
          application/json:
            body:
              today: !cel "today(request.timeZone)"
              monthStart: !cel "isoIn(startOfMonth(now(), request.timeZone), request.timeZone)"
              flightDeparts: "2026-12-01T09:30:00Z"
---
kind: Telo.JsonSchema
metadata: { name: Report }
schema:
  type: object
  required: [today, monthStart, flightDeparts]
  properties:
    today: { type: string, format: date }
    monthStart: { type: string, format: date-time }
    flightDeparts: { type: string, format: date-time }
---
kind: Ui.Page
metadata: { name: reportPage }
path: /
title: This month
children:
  - type: query
    query: { kind: Ui.Query, model: !ref Report, url: /api/report }
    content:
      - type: time
        value: !cel "data.monthStart"
      - type: time
        value: !cel "data.flightDeparts"
        timeZone: Europe/Lisbon
---
kind: UiReact.App
metadata: { name: ui }
title: Reports
theme: !ref UiReact.defaultTheme
pages: [!ref reportPage]
```

## Verify

- `timeZone: Europe/Nowhere` fails `telo check` with `SCHEMA_VIOLATION`.
- `timeZone: !cel "variables.tz"` with `DEFAULT_TIME_ZONE=Nowhere` fails `telo run` with `ERR_TIME_ZONE_UNKNOWN`, naming the key and the variable.
- `timeZone:` on a Library is refused. A queue worker's CEL context has no `timeZone`. The Rust kernel refuses `timeZone:` with `ERR_UNSUPPORTED_MANIFEST_FEATURE`.
- The `time-zone` format's lists, run by both analyzers and both kernels:
  - Valid: `UTC`, `Europe/Warsaw`, `America/Argentina/Buenos_Aires`, `Etc/GMT+5`.
  - Invalid: `Europe/Nowhere`, `+02:00`, `CET`, the empty string, a 65-character string.
- In http-server manifest tests, asserted with `Assert.Equals`:
  - `?tz=Asia/Tokyo` under a query-reading `preferredTimeZones` yields `request.timeZone == 'Asia/Tokyo'`.
  - With nothing supplied, the request gets the Application zone.
  - A non-list result answers 500 with `ERR_PREFERRED_TIME_ZONES_INVALID`.
  - A `Mars/Olympus` cookie resolves to the Application zone and logs one `debug` record.
  - A computed `Europe/Warsw` from `preferredTimeZones` logs one `warn` record and falls through.
  - `preferredTimeZones: !cel "['Europe/Warsw']"` fails `telo check`.
- `Vary`: a response that read the zone carries `Vary` holding `Cookie`; one that did not carries none for it.
- First visit: with no cookie under `timeZone: Europe/Warsaw`, a browser in `Asia/Tokyo` receives `timeZone == 'Asia/Tokyo'` in its first application document, after one application-document request and no revalidation. With `preferredTimeZones` returning `['Europe/Warsaw']` it receives Warsaw, also with no revalidation.
- Cookie changed behind an open page: after another tab rewrites `telo-time-zone` to `Asia/Tokyo`, the page's next request or return revalidates its held documents once, and the application document then says `Asia/Tokyo`. With `preferredTimeZones` winning, that revalidation is answered 304 and nothing redraws. A return with the cookie unchanged sends no request.
- Zone changed while open: with detection moved to `Asia/Tokyo` and the cookie still `Europe/Warsaw`, a `focus` rewrites the cookie and revalidates once. A back/forward-cache restore after a cookie change revalidates too.
- A `time` node:
  - With no `timeZone` it draws in the delivered zone.
  - A chain to a property without `format: time-zone` is refused by `telo check`.
  - A literal `Europe/Lisbon` draws in Lisbon.
- The catalog conformance rows for the no-zone forms are unchanged, and `today(request.timeZone)` type-checks with no cast.

## Bookkeeping

- **Guides:**
  - The root and analyzer `CLAUDE.md`: a `timeZone` paragraph beside `lang`.
  - http-server's `request-time-zone.md` beside the request-language page.
  - The `ui` nodes docs and `ui-react` docs.
  - The authoring-agent primer and the hub's `build-ui` guide.
- **Ledger:** a "viewer's time zone" entry under Standard library.
- **Release:**
  - Add an http-server `restrictions:` floor for `ctx.resolveTimeZone`, and run `telo release floor` for everything adopting `timeZone:` or the format.
  - Add `Added` fragments on `sdk`, `cel`, `analyzer`, `kernel`, `http-server`, `http-dispatch`, `ui` and `ui-react`.

---
status: draft
priority: medium
depends-on: []
packages: [modules/ui, modules/ui-react, modules/http-server, modules/auth, modules/authz, blueprints/agent-app, examples/sign-in, apps/hub, docs]
refinement: ready
---

# Screens that know who is signed in

## Problem

A screen cannot tailor itself to the signed-in person. A node's `when`, a navigation entry's `when` and a token set's `when` run per request, but their `request` holds only `headers`, `ip`, `lang` and `timeZone`. An admin-only menu entry, a page only managers may open, or a greeting by name today means a `Ui.Query` over a session route plus a browser-side `visible`, which hides content without withholding it: the nodes are still delivered to everyone who opens the page's path.

The principal already exists: a mount's `authentication:` produces a typed `request.principal` (`Auth.Principal`) that routes, guards and policies read; screens do not.

Listing a session verifier on a screen's mount, which reading the principal needs, also exposes a second gap. A refused credential is a 401 even under `anonymous: allow`, so once a session expires its cookie answers every read of the application 401, the page load itself included: the person sees a raw problem document instead of the screen offering sign-in, until the browser drops the cookie.

## Constraints

None.

## Surface

**Added**

- `when` on `Ui.Page`: a per-request condition withholding the page's content.
- `absentWhenRefused: true` in a credential source's reading: on a read under `anonymous: allow`, a refused or malformed credential from this source counts as not presented. `Http.FromCookie` publishes it.
- `telo.auth.refusal.reason`: a span attribute on a verifier's dispatch, why it refused the credential.
- `Ui.PageRequest`: a named shape, the request a page and everything drawn around it is delivered for: `headers` (required), `ip`, `lang`, `timeZone`, `principal` (null when left out).

**Changed**

- `request` in every per-request screen context (nodes, panes, layout regions, navigation entries, `UiReact.App.tokens[].when`) and in the `request` input of `ui`'s component contracts is `Ui.PageRequest`, and so gains `principal`, an `Auth.Principal` or null.
- `authentication: { anonymous: allow }`: a read (`GET`, `HEAD`, `OPTIONS` or `QUERY`, not a protocol upgrade) whose refused or malformed credential comes from a source publishing `absentWhenRefused` (a cookie) is served as if it had not presented it, instead of 401.
- `authentication.throttle`: such a credential on such a read is not charged.
- `authorization:`: a denial of a request with no principal, where the route or its mount lists a verifier, answers 401 `ERR_HTTP_UNAUTHENTICATED` with `data.reason: absent` and the verifiers' challenges, instead of 403 `ERR_HTTP_FORBIDDEN`.
- `Ui.Page`'s output: the page as delivered for the request, or null when its `when` is false.
- `_telo/ui/page` answers 404 for a declared page whose `when` is false. The renderer draws that answer as not-found instead of as a request failure, and keeps the page when it is already on screen.

**Removed**

- None.

## Vocabulary

None. `when`, `Ui.PageRequest`, the principal's member and `absentWhenRefused` are module surface, and the span attribute is an existing annotation used as it stands; no built-in kind, annotation, tag or CEL root is added.

## Impact

**Performance**: one CEL condition per request for a page that writes `when`. An App whose mount lists a verifier so that its screens can read the principal pays that verifier on every request carrying the credential, for a session two store reads each and an occasional write: the shell, each document, one per event-stream connection, and each asset on a browser's first load of a release. While the session store is down those requests answer 503.

**Complexity**: one import (`ui` of `auth`) and one shape replacing about a dozen restatements of the request; two conditions in the mount's access step, one member in a credential source's reading and one span attribute on the verifier contract; in the renderer's main page and its opened pages, a 404 answer held for a declared page, drawn in the layouts it names and ignored while that page is on screen; in the App, a page answering null, the page `notFound` names included.

## Solution

**`request.principal` on every screen.** `ui` imports `auth` and declares `Ui.PageRequest` once; every contract and per-request context uses it, and `ui-react` supplies the value the serving mount produced. `principal` is null when no verifier accepted the request: no credential, an expired session on a read (below), or a mount listing no verifier. A caller that invokes a page or an element itself and leaves it out gets the same null, so a condition written with its guard holds there too. It is readable wherever `request` is today and, as today, not in a composite, which is resolved with no request (`CEL_UNKNOWN_IDENTIFIER`). It may always be null, so a member read without a guard is `CEL_NULLABLE_ACCESS`; an element or entry nothing places also guards `request` itself, as today. A kind of another module whose `inputType` restates `request` as a closed object takes `Ui.PageRequest` instead.

**An expired session reads as signed out.** Under `anonymous: allow`, a credential whose source publishes `absentWhenRefused`, as `Http.FromCookie` does, that is refused or malformed on a read is treated as absent: later verifiers are still tried, and with none accepting, the principal is null. The verifier's span carries the reason (`telo.auth.refusal.reason`), so a cookie refused by a misconfiguration is told from an expired one. Everything else keeps its 401: a bearer token, every request that is not a read, a protocol upgrade, and every mount that denies anonymous callers. A `QUERY` whose credential is accepted keeps its origin check: that check asks whether another site may use the credential, and one counted as absent cannot be used. The dead credential is not charged against `authentication.throttle` either, as one that was never presented is not; refused bearer tokens, Basic credentials and writes are charged as today. A policy that denies a request with no principal answers 401 with the verifiers' challenges, not 403, wherever a verifier is listed, whether a dead credential was sent or none was: a read behind `authorization:` still says the session ended, and a policy that admits anonymous callers still does.

**Writes after an expiry.** A write with a dead cookie keeps its 401, and a route cannot empty its mount's verifiers, so where a route stands decides what the person meets:
- a write that never reads the principal, such as a sign-in, a sign-up or a contact form, or a `Ui.Query` written with `method: POST`, which the server cannot tell from a write, goes on a mount with `authentication: { anonymous: allow }` and no verifier, where the cookie is never looked at;
- a write that uses the principal when there is one stays behind the verifier, and its 401 says the session ended; to let the person go on as a guest, the route's `catches:` entry for `ERR_HTTP_UNAUTHENTICATED` clears the cookie, so the next submission is knowingly a guest's;
- a sign-out route needs the verifier, and the same entry clears the cookie and redirects, so signing out after an expiry does not end on a problem document.

**A page can be withheld.** `Ui.Page` gains `when`, evaluated on each fetch of the page document over the same `request`. When it is false the page answers null, and the page document is the not-found answer an unknown path gets, with status 404, and no node, `query` or `width` of the page is in any document of that request. The renderer draws that answer as it draws an unknown path's, in the layouts the answer names, whether the page was moved to or opened in a dialog, and titles the document by the application alone. A page already on screen stays there when a re-read answers 404, so a stream reconnecting after an expiry never discards a form being filled in; the layout is read apart and turns signed out around it. A `when` that fails to evaluate fails the request; it never delivers the page. On the page `notFound` names it means the same: when false, the built-in heading and sentence are drawn in the application's own router's layouts. The answer varies by the headers the page's `when` reads, beside the not-found page's. The built-in sentence names the address asked for, so moving from one withheld address of a page to another reads again, and a held 404 answer is dropped once the page is left or answers 200.

**The path and title are not secret.** The application document lists every page for everyone, a direct load of a withheld path still answers the shell with 200, and a link to it stays a link that opens the not-found page. A page's layouts are delivered whether or not the page is: what is private in a layout carries its own `when`. The author hides what leads to a page with the same condition on the entry or link, written once as a `Telo.Function` and called in each place. The data a page shows is protected by its routes' own `authentication:` and `authorization:`, never by the page's `when`.

**When to gate a page.** Gate a page when its own nodes are not for everyone: a role, or text only staff may read. A page that holds only forms and reads needs no `when`, since its routes refuse, keep what was typed and say why. A gated page reads as not-found after an expiry, so reach it by a move from another page, where the layout is read again and offers sign-in, rather than in a dialog.

**The principal is true at delivery.** A page and its layout are read when the screen is loaded or moved to another page, when the event stream reconnects and when the time zone changes; the application document, which holds the token set, not on a move. A move between two addresses of one page, a path variable or the query alone, reads neither, as today, so it behaves like an open screen; only a held 404 answer is read again. A session that ends while a screen stays open therefore changes nothing on it until one of those, and its routes answer 401 meanwhile. A reconnecting stream and the re-reads after it authenticate like any request, so on a tab left open they count as activity and extend an idle deadline; `absoluteLifetime` is what bounds it. Where a form needs a condition, it goes on its page, and nodes conditional on the principal go in the layout or below the form: a node withdrawn above a form on a re-read redraws the form from scratch, as a header condition does today. What must follow the session on an open screen is a `Ui.Query` with `reloadOn: [focus, unauthorized]`, as today. Signing in or out through a route that is not a page and redirects back is a full load, so the menu and the token set are read afresh; a sign-in or a sign-out by a mutation ends its `onSuccess` with a `Ui.Navigate` to such a route.

**What the principal says.** A non-null `request.principal` means a verifier listed on the mount accepted the request; it means signed in when every verifier listed there is a sign-in. Its `roles` are what the credential asserted, for a session those given to `Session.Start`, so a changed role shows at the next sign-in. An application whose roles are assigned in an `Authz.RbacPolicy` does not test `principal.roles`, which that policy never reads: it guards its routes with the policy, shows or hides with a `Ui.Query` over a route answering `Authz.GetEffectivePermissions`, and puts an area that must be refused whole on a mount of its own with `authorization:`. There a refusal is a problem document in place of the screen, after an expiry too, so the server's `catches:` sends the area's page loads to sign-in with an entry for `ERR_HTTP_UNAUTHENTICATED`.

## Decisions

- **Server-side `when` only; no browser root for the principal.** Content a condition hides in the browser has already been delivered, so it is not access control. A browser root would invite exactly the mistake this plan exists to remove.
- **Nullable everywhere, not typed from the mount as a route's is.** Typing it would carry a context region from the App through routers, layouts, menus and templated features, all kept in step to save one comparison, and a library's page is checked where nothing mounts it, so it needs the guard anyway. Rejected: a rule refusing a principal read on an App no authenticating mount reaches, since a null principal is an ordinary answer there.
- **An expired session is signed out, not refused, on a read.** A person cannot stop their browser sending a dead cookie. A write stays refused, or a signed-in person's submission would be recorded as a guest's. Rejected: a setting on the mount, which every author discovers after their first expiry; a sign-in destination the renderer follows on a 401, which never runs because the page load itself is refused; serving a write as a guest's, or clearing the cookie on refusal so that the next write is one, either of which changes whose a submission is without anyone deciding so.
- **A source says a refused credential is stale, not a guess, with a member of its own.** Rejected: reading it from `originCheck`, which promises only the cross-site check: a source of passwords or certificates, which a browser also sends on its own, would take that check and silently lose its 401 and its throttle.
- **A policy's denial of an unidentified caller is a 401.** It asks who the caller is; a 403 is for a caller who is known. Rejected: telling authors to write `anonymous: deny` on such reads, which is found after the first expiry and cannot serve a policy open to anonymous callers for some actions; keeping the 401 of a dead cookie wherever a policy stands, which refuses that person what the policy opens to everyone; a 401 only for a dead cookie, which gives one request two answers.
- **A dead cookie is not charged to the throttle.** A session token is random, so there is nothing to guess, and the page load, each document and each file would spend a unit: one or two loads after an expiry would lock out everyone at that address. Rejected: serving reads as signed out once the budget is spent, which signs out every valid session behind the same address; telling authors to keep a throttle off a screen's mount, which leaves the lock-out for whoever has not read it.
- **The reason stands on the verifier's own span.** It covers every verifier and every transport with no code. Rejected: an attribute on the request span, which repeats what the child span names and covers HTTP only; a `debug` log event, a second record every implementation keeps in step.
- **A session-store outage answers 503, on every request of the App that carries the cookie.** An outage is not a sign-out, and the documents that need the principal could not be answered anyway; an open screen stays as it is. Rejected: treating the outage as signed out, which hides pages from people who may see them; skipping the verifier for routes marked as reading no principal, a promise nothing could check, to draw a shell that then shows the same failure.
- **An open screen is not re-read when the session changes.** Re-reading on a 401 withdraws a form standing under a `when` on the principal, and the unsaved input with it; today a refused save keeps the draft and says the session has ended. A re-read made for another reason keeps the drawn page for the same reason: its content is already in the browser, and the person's input exists nowhere else. Rejected: re-reading every held document on a 401, on returning to the window or after a write.
- **A withheld page is not-found, not forbidden, and only its content is withheld.** Not-found is the answer a missing page already gives and needs no new screen. Rejected: hiding the path and title too, which needs a rule for every link, listing destination and toast that carries an address, and one missed carrier breaks the promise.
- **A withheld page's not-found is framed by the not-found answer's layouts, as an unknown path's is.** Rejected: the withheld page's layouts, which draw one answer in two frames depending on why it was sent.
- **A withheld page answers null.** A page's answer is whole or absent. Rejected: optional `children`, `query` and `width`, under which a page forgetting them by mistake reads as not-found instead of as a contract error; a `withheld` member, a second state to keep consistent.
- **The page list and the menu are not filtered.** The page list is read at boot, so a filtered one is stale after a sign-in or a role change, and a page just allowed would stay missing. Rejected: dropping navigation entries that name a withheld page, which adds a member to the page contract and still misses every link that is not a menu entry; reading the application document again on every move.
- **A page is gated for what its own nodes hold, not for being behind a sign-in.** Rejected: gating every page that needs a session, which turns an expiry into "no such page", in a dialog with nothing around it to sign in by.
- **The condition stands on the page only.** A ten-page area writes one function call ten times. Rejected: `when` on a router's `mounts` entry or on `Ui.PageRouter`, which every router kind would have to answer per request. A library's mounted feature is gated by an App of its own on a mount with `authentication:` and `authorization:`; the router guide says so.
- **`when` over the principal, not an `authorization:` policy on the page.** Access is decided where the data is; a policy per page would make a policy outage take the screens down and give two ways to gate one page.
- **The principal is `auth`'s, unchanged.** The screens define no user, session or role vocabulary of their own.
- **No principal inside composites.** A composite is resolved with no request; a per-person one is a page node with `when`, or a `Ui.Query` over a route that answers per person.
- **No new caching rule.** Every screen document is already built per request and sent `private, no-cache` with an `ETag` over its own body, so no cache serves one person's document to another.

Bookkeeping:
- `ui` docs: `page.md` (`when`, the null answer, what it withholds and what it does not, when to gate a page and where a form's condition goes), `nodes.md`, `navigation.md`, `page-layout.md` (a layout is delivered whether or not its page is), `elements.md` (`Ui.PageRequest` in the contracts), `router.md` (gating an area and a library's feature, with the server `catches:` entry that sends such an area's page loads to sign-in), `conditions.md` (its mention of `when` over `request.principal` becomes true, with the one-line rule on when to use a query). `page.md` carries the role example beside the `Authz.RbacPolicy` paragraph.
- `ui-react` docs: `app.md` (the principal, when each document is read, that a re-read answering 404 keeps a page or dialog on screen, the ways to sign in and out, principal for what is delivered and query for what must follow, the withheld page, and the correction that documents are built per request rather than kept per language), `urls.md` (the page document's 404 and its layouts); one sentence each in `app.md` on the 503, on a reconnecting screen counting as session activity, and that a `throttle` on the App's mount is sized for a cold load's parallel requests.
- `http-server` docs: `authentication.md`, "How the entries are tried" and its throttle section with the one exception, `absentWhenRefused` in the list of a source's reading (never published by a source whose credential a person chooses or types), that a declared token read from a cookie must be random, and the three rules for writes beside "Overriding on a route"; `design-notes.md`, the reading; `query-method.md`, the one difference from `POST`; in `authentication.md` the list of reads, with a sentence on why the origin check's list is shorter. `authentication.md` and `mount-guard.md` stop saying a request matching no route reaches no access check, which is untrue under a mount answering its own not-found, such as an App. `tracing.md` shows a tolerated refusal. `authentication.md`'s refusals table, its line on `allow: false` and its paragraph on the 403's challenge, the `authorization` description on a mount, the same sentence in `blueprints/agent-app` and `authz`'s `rbac-policy.md` say which status an unidentified caller gets. `authentication.md` and `mount-guard.md` add that a read needing a caller is gated by `authorization:` or `anonymous: deny`: only those answer 401, while a `guard:` or a handler that refuses a null principal answers its own refusal.
- `auth` docs: `verifiers.md` (the attribute, and that a reason is a short text from a bounded set, holding no value of the credential, which every verifier in the standard library already keeps).
- `examples/sign-in`: the home page's session query loses its "session has ended" branch, which nothing reaches once an expired cookie on the session route reads as nobody signed in. Its pages take no `when`, since they hold only a form and reads their routes protect, and its App's mount lists no verifier. Tests under its `tests/`.
- The hub `build-ui` guide (within its size bound) and the primer (its line that a denial is a 403 included), each with the role example, the `Authz.RbacPolicy` paragraph and the rules on when to use a query, when to gate a page and where a form's condition goes, and that sign-in goes on a mount without the session verifier; `modules/CLAUDE.md`, its list of source readings included; a ledger entry under Standard library, "Screens and menus per signed-in person".
- `Added` fragments for `ui`, `ui-react` and `auth`, one for `http-server` stating the changed answer and the four methods, naming `absentWhenRefused`, and saying that a `catches:` entry for an anonymous caller's denial now names `ERR_HTTP_UNAUTHENTICATED`; one for `authz`, whose docs state the status; `telo release floor`.

## Verify

- On a mount with a session verifier and `anonymous: allow`: a page whose `when` asks for an admin answers its document to an admin; to another user and to an anonymous request it answers the not-found document of an unknown path, status 404, and none of its node text is in any document of that request.
- The same through a `Ui.OpenPage` dialog: the not-found page is drawn in it.
- After signing in without reloading the application document, the admin's page opens; after signing out, moving to it draws the not-found page.
- Invoking a page with `request: { headers: {} }` reads a null principal; a page whose `when` is then false answers null, a page kind extending `Ui.Page` with `base:` included; an answer without `children` is `ERR_OUTPUT_INVALID`.
- With input typed on a page whose `when` asks for a principal, end the session and reconnect the event stream: the page document answers 404, the form and its input stay, and the layout shows its signed-out nodes; the same in a `Ui.OpenPage` dialog. Moving to another such page from there, or reloading, draws the not-found page.
- With `/admin` under a router with its own aside and `notFound` in the root router, a withheld `/admin` and an unknown `/admin/x` draw the same frame, without the aside. Moving from a withheld `/notes/1` to `/notes/2` names `/notes/2`. After signing in without a full load, returning to the page draws it in its own layouts with no not-found in between.
- With a trace sink attached, a `GET` whose cookie names a session of another set answers 200 and its verifier's span carries `telo.auth.refusal.reason: unknown`; a tampered bearer token answers 401 with its reason there; an accepted credential's span carries `enduser.id` and no reason.
- On an `anonymous: allow` mount listing the session verifier, a `GET` whose policy needs a caller answers 401 with `data.reason: absent` and the `Session` challenge, with an expired cookie and with no cookie alike, and charges no throttle; an identified caller the policy denies gets 403; an action the policy opens to anonymous callers answers 200 with the expired cookie. On a mount listing no verifier the denial stays 403. A `Ui.Query` with `reloadOn: [unauthorized]` around such a read re-reads after the expiry.
- With the session store failing, a request with the cookie answers 503 for the shell and logs `http.server.access_check.unavailable`, and one without it answers 200; a page already open stays with its input.
- With `when` false on the page `notFound` names, the built-in heading and sentence are drawn.
- With an expired session cookie on that mount, the shell, the application, page and layout documents and the assets answer 200 with a null principal; a `POST`, and a `GET` with a tampered bearer token, answer 401. The same cookie on a mount that denies anonymous callers answers 401.
- On that mount with a throttle budget of 2: ten reads, one after another, with an expired cookie all answer 200 and leave the budget untouched; three `POST`s with it answer 401, 401, 429; three tampered bearer tokens on a fresh budget answer 401, 401, 429.
- On an `anonymous: allow` mount, a source publishing `originCheck` but not `absentWhenRefused`, and `Http.FromBasic` with a wrong password, answer a `GET` 401 and are charged.
- With an expired session cookie: a `POST` sign-in on a mount listing no verifier succeeds and sets a new cookie; a `POST` on a mount listing the session verifier answers 401, also through a route writing `authentication: { anonymous: allow }`; with the `catches:` entry that 401 carries the clearing `Set-Cookie`, and the repeated `POST` is served with a null principal.
- After a sign-in by a mutation ending in a `Ui.Navigate` to a redirecting route, the menu and the token set are the signed-in ones.
- In `examples/sign-in`, with the page open and the session ended on the server: a refused notes request leads to the signed-out branch and its sign-in link with no page load; "new" still opens the form, and a refused save keeps its text and shows the session message; `GET /api/session` with the ended session's cookie answers 200 with an empty user.
- In the StaffReports example, opening `/desk` or `/desk?tab=open` with an expired cookie redirects to sign-in and `/desk/_telo/ui/page` answers 401. Moving from one address of a gated page to another after the expiry keeps the page on screen. Moving to `/new` after the expiry draws not-found with "Sign in" in the header, and the guidance text is in no document of that request.
- On an `anonymous: allow` mount listing the session verifier, a `QUERY` with an expired cookie answers as one with no cookie does and is not charged, from another origin too; the same request as `POST` answers 401. A `QUERY` with a valid cookie from another origin answers 403 `ERR_HTTP_CROSS_ORIGIN_REFUSED`. A `Ui.QueryView` over a public `QUERY` route draws its answer after the expiry.
- After a sign-out through a redirecting route, the menu and the token set are the signed-out ones.
- `request.principal.roles` without a guard is `CEL_NULLABLE_ACCESS`; `request.principal` inside a composite is `CEL_UNKNOWN_IDENTIFIER`.
- Two users reading one page in one language get different bodies and `ETag`s, and the first user's `ETag` sent with the second user's cookie answers 200, not 304.
- An element, a pane and a navigation entry defined in another module read `request.principal`, and no copy of the request's members is left in `ui` or `ui-react`.
- No file under `modules/ui` or `modules/ui-react` names a visitor kind.

## Example

Before, the administration page hides its content in the browser, through a route saying who is signed in. Anyone who opens `/admin` is delivered it, and the menu entry is shown to everyone:

```yaml
kind: Telo.Application
metadata: { name: TeamTasks, version: 1.0.0 }
lang: en
imports:
  AuthBasic: oci://ghcr.io/telorun/auth-basic@0.5.0
  Crypto: oci://ghcr.io/telorun/crypto@0.3.0
  Http: oci://ghcr.io/telorun/http-server@0.52.0
  HttpDispatch: oci://ghcr.io/telorun/http-dispatch@0.24.0
  Identity: oci://ghcr.io/telorun/identity@0.5.0
  KvStoreMemory: oci://ghcr.io/telorun/kv-store-memory@0.10.0
  Session: oci://ghcr.io/telorun/session@0.6.0
  Ui: oci://ghcr.io/telorun/ui@0.23.0
  UiReact: oci://ghcr.io/telorun/ui-react@0.27.0
variables:
  administrators: { env: ADMINISTRATORS, type: array, items: { type: string }, default: [ada] }
secrets:
  adaHash: { env: ADA_PASSWORD_HASH, type: string }
  bobHash: { env: BOB_PASSWORD_HASH, type: string }
ports:
  http: { env: PORT, protocol: http, default: 8080 }
targets:
  - !ref server
---
kind: Session.Sessions
metadata: { name: sessions }
store: { kind: KvStoreMemory.Store }
name: tasks
idleTimeout: 30m
absoluteLifetime: 12h
---
kind: HttpDispatch.HostCookie
metadata: { name: sessionCookie }
name: session
---
kind: Http.Api
metadata: { name: sessionApi }
routes:
  - request: { path: /, method: GET }
    returns:
      - status: 200
        content:
          application/json:
            body:
              user: !cel "request.principal != null ? request.principal.subject : ''"
              admin: !cel "request.principal != null && 'admin' in request.principal.roles"
---
kind: Ui.Query
metadata: { name: viewer }
model:
  kind: Telo.JsonSchema
  schema: { type: object, required: [user, admin], properties: { user: { type: string }, admin: { type: boolean } } }
url: /api/session
---
kind: Http.Api
metadata: { name: authApi }
routes:
  - request: { path: /login, method: GET }
    handler: { kind: Session.Start, sessions: !ref sessions }
    inputs:
      principal:
        subject: !cel "request.principal.subject"
        issuer: null
        kind: user
        claims: {}
        scopes: []
        roles: !cel "request.principal.subject in variables.administrators ? ['admin'] : []"
        permissions: []
        org: null
        amr: [pwd]
        acr: null
        sessionId: null
        authenticatedAt: null
        via: login
    returns:
      - status: 302
        headers: { Location: / }
        cookies: [{ cookie: !ref sessionCookie, value: !cel "result.token" }]
        content: { text/html: { body: "<p>Signed in</p>" } }
    catches:
      - when: !cel "error.code in ['ERR_SESSION_CONTENDED', 'ERR_SESSION_STORE_UNAVAILABLE', 'ERR_SESSION_STORE_INCONSISTENT']"
        status: 503
        content: { text/html: { body: "<p>Sign-in is unavailable; try again</p>" } }
---
kind: UiReact.App
metadata: { name: app }
title: Team tasks
theme: !ref UiReact.defaultTheme
router:
  kind: Ui.PageRouter
  layout:
    kind: Ui.PageLayout
    header:
      - kind: Ui.Navbar
        title: Team tasks
        navigation:
          items:
            - { kind: Ui.NavigationPage, page: !ref home }
            - { kind: Ui.NavigationPage, page: !ref administration }
        end:
          - kind: Ui.QueryView
            query: !ref viewer
            content:
              - { kind: Ui.Value, value: !cel "data.user", visible: !cel "data.user != ''" }
              - kind: Ui.Link
                text: Sign in
                to: { kind: Ui.Navigate, href: /auth/login }
                visible: !cel "data.user == ''"
  pages:
    - kind: Ui.Page
      metadata: { name: home }
      path: /
      title: Tasks
      children:
        - { kind: Ui.Text, text: Tasks, style: title }
    - kind: Ui.Page
      metadata: { name: administration }
      path: /admin
      title: Administration
      children:
        - kind: Ui.QueryView
          query: !ref viewer
          content:
            - { kind: Ui.Text, text: Quarterly headcount plan, style: title, visible: !cel "data.admin" }
---
kind: Http.Server
metadata: { name: server }
listen: { port: !cel "ports.http" }
mounts:
  - path: /auth
    mount: !ref authApi
    authentication:
      verifiers:
        - from: { kind: Http.FromBasic }
          verifier:
            kind: AuthBasic.Verifier
            realm: Team tasks
            passwords:
              kind: Identity.PasswordVerifier
              hasher: { kind: Crypto.PasswordHash, algorithm: argon2id }
              lookups:
                - kind: Identity.DeclaredUsers
                  users:
                    ada: { passwordHash: !cel "secrets.adaHash" }
                    bob: { passwordHash: !cel "secrets.bobHash" }
  - path: /api/session
    mount: !ref sessionApi
    authentication:
      anonymous: allow
      verifiers:
        - { verifier: { kind: Session.Verifier, sessions: !ref sessions }, from: { kind: Http.FromCookie, cookie: !ref sessionCookie, scheme: Session } }
  - { path: /, mount: !ref app, authentication: { anonymous: allow } }
```

After, the page, its menu entry and an administrator's accent colour carry one condition the server decides, and the session route and its query are gone:

```yaml
kind: Telo.Application
metadata: { name: TeamTasks, version: 1.0.0 }
lang: en
imports:
  Auth: oci://ghcr.io/telorun/auth@0.6.0
  AuthBasic: oci://ghcr.io/telorun/auth-basic@0.5.0
  Crypto: oci://ghcr.io/telorun/crypto@0.3.0
  Http: oci://ghcr.io/telorun/http-server@0.53.0
  HttpDispatch: oci://ghcr.io/telorun/http-dispatch@0.24.0
  Identity: oci://ghcr.io/telorun/identity@0.5.0
  KvStoreMemory: oci://ghcr.io/telorun/kv-store-memory@0.10.0
  Session: oci://ghcr.io/telorun/session@0.6.0
  Ui: oci://ghcr.io/telorun/ui@0.24.0
  UiReact: oci://ghcr.io/telorun/ui-react@0.28.0
variables:
  administrators: { env: ADMINISTRATORS, type: array, items: { type: string }, default: [ada] }
secrets:
  adaHash: { env: ADA_PASSWORD_HASH, type: string }
  bobHash: { env: BOB_PASSWORD_HASH, type: string }
ports:
  http: { env: PORT, protocol: http, default: 8080 }
targets:
  - !ref server
---
kind: Telo.Function
metadata: { name: isAdmin, description: True for a signed-in administrator. }
params: [{ name: principal, schema: !ref Auth.Principal }]
returns: { schema: { type: boolean } }
body: !cel "'admin' in principal.roles"
---
kind: Session.Sessions
metadata: { name: sessions }
store: { kind: KvStoreMemory.Store }
name: tasks
idleTimeout: 30m
absoluteLifetime: 12h
---
kind: HttpDispatch.HostCookie
metadata: { name: sessionCookie }
name: session
---
kind: Http.Api
metadata: { name: authApi }
routes:
  - request: { path: /login, method: GET }
    handler: { kind: Session.Start, sessions: !ref sessions }
    inputs:
      principal:
        subject: !cel "request.principal.subject"
        issuer: null
        kind: user
        claims: {}
        scopes: []
        roles: !cel "request.principal.subject in variables.administrators ? ['admin'] : []"
        permissions: []
        org: null
        amr: [pwd]
        acr: null
        sessionId: null
        authenticatedAt: null
        via: login
    returns:
      - status: 302
        headers: { Location: / }
        cookies: [{ cookie: !ref sessionCookie, value: !cel "result.token" }]
        content: { text/html: { body: "<p>Signed in</p>" } }
    catches:
      - when: !cel "error.code in ['ERR_SESSION_CONTENDED', 'ERR_SESSION_STORE_UNAVAILABLE', 'ERR_SESSION_STORE_INCONSISTENT']"
        status: 503
        content: { text/html: { body: "<p>Sign-in is unavailable; try again</p>" } }
---
kind: UiReact.App
metadata: { name: app }
title: Team tasks
theme: !ref UiReact.defaultTheme
tokens:
  - tokens: { kind: Ui.DesignTokens, color.accent: "#b91c1c" }
    when: !cel "request.principal != null && Self.isAdmin(request.principal)"
router:
  kind: Ui.PageRouter
  layout:
    kind: Ui.PageLayout
    header:
      - kind: Ui.Navbar
        title: Team tasks
        navigation:
          items:
            - { kind: Ui.NavigationPage, page: !ref home }
            - kind: Ui.NavigationPage
              page: !ref administration
              when: !cel "request.principal != null && Self.isAdmin(request.principal)"
        end:
          - kind: Ui.Text
            text: !cel "request.principal != null ? request.principal.subject : ''"
            when: !cel "request.principal != null"
          - kind: Ui.Link
            text: Sign in
            to: { kind: Ui.Navigate, href: /auth/login }
            when: !cel "request.principal == null"
  pages:
    - kind: Ui.Page
      metadata: { name: home }
      path: /
      title: Tasks
      children:
        - { kind: Ui.Text, text: Tasks, style: title }
    - kind: Ui.Page
      metadata: { name: administration }
      path: /admin
      title: Administration
      when: !cel "request.principal != null && Self.isAdmin(request.principal)"
      children:
        - { kind: Ui.Text, text: Quarterly headcount plan, style: title }
---
kind: Http.Server
metadata: { name: server }
listen: { port: !cel "ports.http" }
mounts:
  - path: /auth
    mount: !ref authApi
    authentication:
      verifiers:
        - from: { kind: Http.FromBasic }
          verifier:
            kind: AuthBasic.Verifier
            realm: Team tasks
            passwords:
              kind: Identity.PasswordVerifier
              hasher: { kind: Crypto.PasswordHash, algorithm: argon2id }
              lookups:
                - kind: Identity.DeclaredUsers
                  users:
                    ada: { passwordHash: !cel "secrets.adaHash" }
                    bob: { passwordHash: !cel "secrets.bobHash" }
  - path: /
    mount: !ref app
    authentication:
      anonymous: allow
      verifiers:
        - { verifier: { kind: Session.Verifier, sessions: !ref sessions }, from: { kind: Http.FromCookie, cookie: !ref sessionCookie, scheme: Session } }
```

Reading the principal without a guard is refused. With the administration page's condition written `when: !cel "'admin' in request.principal.roles"`:

```console
$ telo check ./telo.yaml
telo.yaml:111:13  error  UiReact.App/app: !cel: 'request.principal' may be null — guard it (e.g. 'request.principal != null && …' or 'request.principal == null ? … : request.principal.roles') before accessing '.roles'  CEL_NULLABLE_ACCESS

1 error
```

On the wire (`$ADA` and `$BOB` hold the session cookies of an administrator and another user, `$OLD` one whose session has expired). The renderer fetches a page as a document; before the change this one answers 200 to all four with the headcount text in it:

```console
$ curl -s "localhost:8080/_telo/ui/page?path=/admin" -H "cookie: $ADA"
{"bundle":"f66b865187d0fca87d6ffcf8ef5d93a5287727f56e4213bf009b37338ad2f1db","children":[{"fill":false,"style":"title","text":{"lang":"en","message":["Quarterly headcount plan"]},"type":"text"}],"digest":"0c1f5b0f2d1c4c0b9a5e3c4f7a86d2e91b7c3d5f60718293a4b5c6d7e8f90a1b","lang":"en","path":"/admin","query":{},"specVersion":2,"title":{"lang":"en","message":["Administration"]},"width":"full"}

$ curl -s -i "localhost:8080/_telo/ui/page?path=/admin" -H "cookie: $BOB"
HTTP/1.1 404 Not Found
cache-control: private, no-cache
content-type: application/problem+json; charset=utf-8

{"type":"about:blank","title":"Not Found","status":404,"layouts":["6d1e0b4a91c2"],"children":[{"type":"text","text":{"set":"Ui.Translations","key":"notFound"},"style":"title","fill":false},{"type":"text","text":{"message":["This application has no page at ",{"placeholder":"path"},"."],"lang":"en","values":{"path":{"value":"/admin"}}},"fill":false}]}

$ curl -s -o /dev/null -w '%{http_code}\n' "localhost:8080/_telo/ui/page?path=/admin"
404
```

An expired session is signed out on a read. Before the change, a mount listing the session verifier answers the page load itself with a problem document:

```console
$ curl -s -i localhost:8080/ -H "cookie: $OLD"
HTTP/1.1 401 Unauthorized
www-authenticate: Session
content-type: application/problem+json; charset=utf-8

{"type":"about:blank","title":"Unauthorized","status":401,"detail":"Authentication is required to access this resource.","code":"ERR_HTTP_UNAUTHENTICATED","data":{"reason":"refused"}}
```

After:

```console
$ curl -s -o /dev/null -w '%{http_code} %{content_type}\n' localhost:8080/ -H "cookie: $OLD"
200 text/html; charset=utf-8

$ curl -s -o /dev/null -w '%{http_code}\n' "localhost:8080/_telo/ui/page?path=/admin" -H "cookie: $OLD"
404

$ curl -s -i -X POST localhost:8080/ -H "cookie: $OLD"
HTTP/1.1 401 Unauthorized
www-authenticate: Session
content-type: application/problem+json; charset=utf-8

{"type":"about:blank","title":"Unauthorized","status":401,"detail":"Authentication is required to access this resource.","code":"ERR_HTTP_UNAUTHENTICATED","data":{"reason":"refused"}}
```

The hard case is a form open when the session ends. Its condition stands on the page, never on the form, and what turns signed out stands in the layout. The page is gated because its guidance is for staff. The mount is throttled, an area refused whole by an RBAC policy sends its page loads to sign-in, signing out works after an expiry, and the not-found page keeps its staff note from everyone else:

```yaml
kind: Telo.Application
metadata: { name: StaffReports, version: 1.0.0 }
lang: en
imports:
  AuthBasic: oci://ghcr.io/telorun/auth-basic@0.5.0
  Authz: oci://ghcr.io/telorun/authz@0.5.0
  CacheMemory: oci://ghcr.io/telorun/cache-memory@0.14.0
  Crypto: oci://ghcr.io/telorun/crypto@0.3.0
  Http: oci://ghcr.io/telorun/http-server@0.53.0
  HttpDispatch: oci://ghcr.io/telorun/http-dispatch@0.24.0
  Identity: oci://ghcr.io/telorun/identity@0.5.0
  KvStoreMemory: oci://ghcr.io/telorun/kv-store-memory@0.10.0
  RateLimit: oci://ghcr.io/telorun/rate-limit@0.16.0
  Session: oci://ghcr.io/telorun/session@0.6.0
  Sql: oci://ghcr.io/telorun/sql@0.35.1
  SQLite: oci://ghcr.io/telorun/sqlite@0.20.1
  Ui: oci://ghcr.io/telorun/ui@0.24.0
  UiReact: oci://ghcr.io/telorun/ui-react@0.28.0
variables:
  dbFile: { env: DB_FILE, type: string, x-telo-type: { name: Telo.HostPath, entry: file }, default: reports.db }
secrets:
  adaHash: { env: ADA_PASSWORD_HASH, type: string }
ports:
  http: { env: PORT, protocol: http, default: 8080 }
targets:
  - !ref migrate
  - !ref server
---
kind: SQLite.Connection
metadata: { name: db }
file: !cel "variables.dbFile"
---
kind: SQLite.Schema
metadata: { name: migrate }
connection: !ref db
tables:
  - kind: SQLite.Table
    table: reports
    columns:
      id: { type: integer, primaryKey: true, identity: always }
      author: { type: text, nullable: false }
      text: { type: text, nullable: false }
      published: { type: integer, nullable: false, default: 0 }
---
kind: Session.Sessions
metadata: { name: sessions }
store: { kind: KvStoreMemory.Store }
name: reports
idleTimeout: 30m
absoluteLifetime: 12h
---
kind: Session.Verifier
metadata: { name: sessionVerifier }
sessions: !ref sessions
---
kind: HttpDispatch.HostCookie
metadata: { name: sessionCookie }
name: session
---
kind: Http.FromCookie
metadata: { name: fromSessionCookie }
cookie: !ref sessionCookie
scheme: Session
---
kind: Http.Api
metadata: { name: authApi }
routes:
  - request: { path: /login, method: GET }
    handler: { kind: Session.Start, sessions: !ref sessions }
    inputs: { principal: !cel "request.principal" }
    returns:
      - status: 302
        headers: { Location: / }
        cookies: [{ cookie: !ref sessionCookie, value: !cel "result.token" }]
        content: { text/html: { body: "<p>Signed in</p>" } }
    catches:
      - when: !cel "error.code in ['ERR_SESSION_CONTENDED', 'ERR_SESSION_STORE_UNAVAILABLE', 'ERR_SESSION_STORE_INCONSISTENT']"
        status: 503
        content: { text/html: { body: "<p>Sign-in is unavailable; try again</p>" } }
---
kind: Http.Api
metadata: { name: accountApi }
routes:
  - request: { path: /sign-out, method: GET }
    handler: { kind: Session.End, sessions: !ref sessions }
    inputs:
      sessionId: !cel "request.principal.sessionId != null ? request.principal.sessionId : ''"
      subject: !cel "request.principal.subject"
    returns:
      - status: 302
        headers: { Location: / }
        cookies: [{ cookie: !ref sessionCookie, maxAge: 0s }]
        content: { text/html: { body: "<p>Signed out</p>" } }
    catches:
      - when: !cel "error.code == 'ERR_HTTP_UNAUTHENTICATED'"
        status: 302
        headers: { Location: / }
        cookies: [{ cookie: !ref sessionCookie, maxAge: 0s }]
        content: { text/html: { body: "<p>Signed out</p>" } }
      - { status: 503, content: { text/html: { body: "<p>Signing out is unavailable; try again</p>" } } }
---
kind: Telo.JsonSchema
metadata: { name: ReportText }
schema: { type: object, required: [text], additionalProperties: false, properties: { text: { type: string, title: Report, minLength: 1 } } }
---
kind: Authz.CelPolicy
metadata: { name: reportsPolicy }
rules:
  - { when: !cel "action == 'read' || principal != null", allow: true }
  - { when: !cel "true", allow: false, reason: drafts are for staff }
---
kind: Http.Api
metadata: { name: reportsApi }
routes:
  - request:
      path: /
      method: POST
      schema: { body: { type: object, required: [text], additionalProperties: false, properties: { text: { type: string, minLength: 1 } } } }
    handler: { kind: Sql.Command, connection: !ref db }
    inputs:
      sql: "INSERT INTO reports (author, text) VALUES (?, ?)"
      bindings: [!cel "request.principal.subject", !cel "request.body.text"]
    returns:
      - { status: 201, content: { application/json: { body: { saved: true } } } }
  # Anyone reads what is published; drafts need a signed-in caller.
  - request: { path: /, method: GET }
    authentication: { anonymous: allow }
    authorization: { policy: !ref reportsPolicy, inputs: { action: read } }
    handler: { kind: Sql.Query, connection: !ref db }
    inputs: { sql: "SELECT id, text FROM reports WHERE published = 1 ORDER BY id" }
    returns:
      - { status: 200, content: { application/json: { body: { reports: !cel "result.rows" } } } }
  - request: { path: /drafts, method: GET }
    authentication: { anonymous: allow }
    authorization: { policy: !ref reportsPolicy, inputs: { action: read-drafts } }
    handler: { kind: Sql.Query, connection: !ref db }
    inputs: { sql: "SELECT id, text FROM reports WHERE published = 0 ORDER BY id" }
    returns:
      - { status: 200, content: { application/json: { body: { reports: !cel "result.rows" } } } }
  - request:
      path: /search
      method: QUERY
      schema: { body: { type: object, required: [words], additionalProperties: false, properties: { words: { type: string, minLength: 1 } } } }
    authentication: { anonymous: allow }
    handler: { kind: Sql.Query, connection: !ref db }
    inputs:
      sql: "SELECT id, text FROM reports WHERE published = 1 AND text LIKE '%' || ? || '%' ORDER BY id"
      bindings: [!cel "request.body.words"]
    returns:
      - { status: 200, content: { application/json: { body: { reports: !cel "result.rows" } } } }
---
kind: UiReact.App
metadata: { name: deskApp }
title: Records desk
theme: !ref UiReact.defaultTheme
router:
  kind: Ui.PageRouter
  pages:
    - { kind: Ui.Page, path: /, title: Records desk, children: [{ kind: Ui.Text, text: Records desk, style: title }] }
---
kind: UiReact.App
metadata: { name: app }
title: Staff reports
theme: !ref UiReact.defaultTheme
notFound: !ref missing
router:
  kind: Ui.PageRouter
  layout:
    kind: Ui.PageLayout
    header:
      - kind: Ui.Navbar
        title: Staff reports
        navigation:
          items:
            - { kind: Ui.NavigationPage, page: !ref home }
            - { kind: Ui.NavigationPage, page: !ref newReport, when: !cel "request.principal != null" }
        end:
          - kind: Ui.Link
            text: Sign out
            to: { kind: Ui.Navigate, href: /account/sign-out }
            when: !cel "request.principal != null"
          - kind: Ui.Link
            text: Sign in
            to: { kind: Ui.Navigate, href: /auth/login }
            when: !cel "request.principal == null"
  pages:
    - kind: Ui.Page
      metadata: { name: home }
      path: /
      title: Reports
      children:
        - { kind: Ui.Text, text: Reports, style: title }
    - kind: Ui.Page
      metadata: { name: newReport }
      path: /new
      title: New report
      when: !cel "request.principal != null"
      children:
        - { kind: Ui.Text, text: "Name your source. Anything about the merger goes to the records desk first." }
        - kind: Ui.Form
          model: !ref ReportText
          onSubmit:
            mutation: { kind: Ui.Mutation, inputModel: !ref ReportText, url: /api/reports }
            inputs: { text: !cel "values.text" }
    - kind: Ui.Page
      metadata: { name: missing }
      path: /not-found
      title: Not found
      when: !cel "request.principal != null"
      children:
        - { kind: Ui.Text, text: "No such report. Ask the records desk, extension 4417.", style: title }
---
kind: Http.Server
metadata: { name: server }
listen: { port: !cel "ports.http" }
# Page loads of the area go to sign-in; its documents and files keep the 401.
catches:
  - when: !cel "error.code == 'ERR_HTTP_UNAUTHENTICATED' && request.path.matches('^/desk([/?]|$)') && !request.path.startsWith('/desk/_telo/')"
    status: 302
    headers: { Location: /auth/login }
    content: { text/html: { body: "<p>Sign in to open the records desk</p>" } }
mounts:
  - path: /desk
    mount: !ref deskApp
    authentication:
      verifiers: [{ verifier: !ref sessionVerifier, from: !ref fromSessionCookie }]
    authorization:
      policy:
        kind: Authz.RbacPolicy
        permissions: { kind: Authz.Permissions, permissions: { desk.open: { description: Open the records desk } } }
        roles: [{ kind: Authz.DeclaredRoles, roles: { clerk: { permissions: [desk.open] } } }]
        assignments: [{ kind: Authz.DeclaredAssignments, subjects: { ada: [clerk] } }]
      inputs: { action: desk.open }
  - path: /auth
    mount: !ref authApi
    authentication:
      verifiers:
        - from: { kind: Http.FromBasic }
          verifier:
            kind: AuthBasic.Verifier
            realm: Staff reports
            passwords:
              kind: Identity.PasswordVerifier
              hasher: { kind: Crypto.PasswordHash, algorithm: argon2id }
              lookups:
                - { kind: Identity.DeclaredUsers, users: { ada: { passwordHash: !cel "secrets.adaHash" } } }
  - path: /account
    mount: !ref accountApi
    authentication:
      verifiers: [{ verifier: !ref sessionVerifier, from: !ref fromSessionCookie }]
  - path: /api/reports
    mount: !ref reportsApi
    authentication:
      verifiers: [{ verifier: !ref sessionVerifier, from: !ref fromSessionCookie }]
  - path: /
    mount: !ref app
    authentication:
      anonymous: allow
      throttle: { budget: { kind: RateLimit.Budget, store: { kind: CacheMemory.Store }, limit: 100, window: 10m } }
      verifiers: [{ verifier: !ref sessionVerifier, from: !ref fromSessionCookie }]
```

Ada has typed a report on `/new` when the session idles out (`$OLD` is its cookie). The stream reconnects, the page document answers 404, and the form stays on screen with its text while the header offers "Sign in". Saving is refused and keeps the text; signing in from another tab and saving again stores it:

```console
$ curl -s -o /dev/null -w '%{http_code}\n' "localhost:8080/_telo/ui/page?path=/new" -H "cookie: $OLD"
404

$ curl -s -i -X POST localhost:8080/api/reports -H "cookie: $OLD" -H 'sec-fetch-site: same-origin' -H 'content-type: application/json' -d '{"text":"Lift out of order"}'
HTTP/1.1 401 Unauthorized
www-authenticate: Session
content-type: application/problem+json; charset=utf-8

{"type":"about:blank","title":"Unauthorized","status":401,"detail":"Authentication is required to access this resource.","code":"ERR_HTTP_UNAUTHENTICATED","data":{"reason":"refused"}}
```

A policy's denial asks an unidentified caller to sign in, whether the cookie is dead or missing, while what the policy opens to everyone stays open. Before the change a dead cookie is refused whatever it asks for, and a caller with none is told 403:

```console
$ curl -s -o /dev/null -w '%{http_code}\n' localhost:8080/api/reports -H "cookie: $OLD"
401

$ curl -s -i localhost:8080/api/reports/drafts
HTTP/1.1 403 Forbidden
content-type: application/problem+json; charset=utf-8

{"type":"about:blank","title":"Forbidden","status":403,"detail":"You are not allowed to perform this action.","code":"ERR_HTTP_FORBIDDEN","data":{}}

$ curl -s -o /dev/null -w '%{http_code}\n' -X QUERY localhost:8080/api/reports/search -H "cookie: $OLD" -H 'content-type: application/json' -d '{"words":"lift"}'
401
```

After. A `QUERY` is a read like the others:

```console
$ curl -s -o /dev/null -w '%{http_code}\n' localhost:8080/api/reports -H "cookie: $OLD"
200

$ curl -s -i localhost:8080/api/reports/drafts
HTTP/1.1 401 Unauthorized
www-authenticate: Session
content-type: application/problem+json; charset=utf-8

{"type":"about:blank","title":"Unauthorized","status":401,"detail":"Authentication is required to access this resource.","code":"ERR_HTTP_UNAUTHENTICATED","data":{"reason":"absent"}}

$ curl -s -X QUERY localhost:8080/api/reports/search -H "cookie: $OLD" -H 'content-type: application/json' -d '{"words":"lift"}'
{"reports":[]}
```

A route that words this refusal itself names the other code. Before, on the drafts route above:

```yaml
catches:
  - when: !cel "error.code == 'ERR_HTTP_FORBIDDEN'"
    status: 403
    content: { application/json: { body: { message: Sign in to read drafts } } }
```

After:

```yaml
catches:
  - when: !cel "error.code == 'ERR_HTTP_UNAUTHENTICATED'"
    status: 401
    content: { application/json: { body: { message: Sign in to read drafts } } }
```

The records desk is refused whole by its mount. Opening it after the expiry leads to sign-in, while its documents keep the 401:

```console
$ curl -s -o /dev/null -w '%{http_code} %{redirect_url}\n' localhost:8080/desk -H "cookie: $OLD"
302 http://localhost:8080/auth/login

$ curl -s -o /dev/null -w '%{http_code}\n' "localhost:8080/desk/_telo/ui/page?path=/" -H "cookie: $OLD"
401
```

Signing out after the expiry lands on the home page, and an unknown address shows the staff note to Ada and the built-in text to anyone else:

```console
$ curl -s -i localhost:8080/account/sign-out -H "cookie: $OLD"
HTTP/1.1 302 Found
www-authenticate: Session
location: /
set-cookie: __Host-session=; Max-Age=0; Path=/; HttpOnly; Secure; SameSite=Lax
content-type: text/html; charset=utf-8

<p>Signed out</p>

$ curl -s "localhost:8080/_telo/ui/page?path=/nope" -H "cookie: $ADA" | grep -c "extension 4417"
1
$ curl -s "localhost:8080/_telo/ui/page?path=/nope" | grep -c "extension 4417"
0
```

The budget is sized for the parallel requests of a first load. Reading with the dead cookie never spends it, while writes with it do:

```console
$ for i in $(seq 150); do curl -s -o /dev/null -w '%{http_code}\n' localhost:8080/ -H "cookie: $OLD"; done | sort | uniq -c
    150 200
$ for i in $(seq 101); do curl -s -o /dev/null -w '%{http_code}\n' -X POST localhost:8080/ -H "cookie: $OLD"; done | sort | uniq -c
    100 401
      1 429
```

Before the change the first loop answers `100 401` and `50 429`. What was refused is in the trace of each request:

```
GET /                           ok        200
└── invoke sessionVerifier      ok             telo.auth.refusal.reason=expired
```

A credential source states what its credential is in its reading, which another module's source publishes the same way. What `Http.FromCookie` publishes, before and after:

```json
{ "schemes": ["Session"], "originCheck": { "trustedOrigins": [] } }
```

```json
{ "schemes": ["Session"], "originCheck": { "trustedOrigins": [] }, "absentWhenRefused": true }
```

A page answers null when it is withheld. Called directly, as the `ui` module's own tests do through their probe, with no principal and with an administrator:

```yaml
kind: Telo.Application
metadata: { name: WithheldPageTest, version: 1.0.0 }
lang: en
imports:
  Assert: ../../assert
  Probe: ./__fixtures__/probe
  Ui: ..
targets:
  - !ref main
---
kind: Ui.Page
metadata: { name: administration }
path: /admin
title: Administration
when: !cel "request.principal != null && 'admin' in request.principal.roles"
children: [{ kind: Ui.Text, text: Quarterly headcount plan }]
---
kind: Telo.Sequence
metadata: { name: main }
steps:
  - name: anonymous
    invoke: { kind: Probe.Invoke, target: !ref administration }
    inputs: { request: { headers: {} } }
  - name: administrator
    invoke: { kind: Probe.Invoke, target: !ref administration }
    inputs:
      request:
        headers: {}
        principal:
          subject: ada
          issuer: null
          kind: user
          claims: {}
          scopes: []
          roles: [admin]
          permissions: []
          org: null
          amr: [pwd]
          acr: null
          sessionId: null
          authenticatedAt: null
          via: login
  - name: answers
    invoke: { kind: Assert.Equals }
    inputs:
      actual:
        withheld: !cel "steps.anonymous.result == null"
        delivered: !cel "size(steps.administrator.result.children)"
      expected: { withheld: true, delivered: 1 }
```

An element of another library that writes its own `inputType` names the shape instead of restating it. Before:

```yaml
kind: Telo.Library
metadata: { name: Team, version: 1.0.0 }
lang: en
imports:
  Ui: oci://ghcr.io/telorun/ui@0.23.0
exports: { kinds: [Greeting] }
---
kind: Telo.Definition
metadata: { name: Greeting, description: Greets the person a page is drawn for. }
extends: Ui.Element
schema: { type: object, additionalProperties: false }
inputType:
  kind: Telo.JsonSchema
  schema:
    type: object
    additionalProperties: false
    properties:
      request:
        type: object
        additionalProperties: false
        required: [headers]
        properties: { headers: { type: object, additionalProperties: { type: string } }, ip: { type: string }, lang: { type: string } }
      roots: { type: object, additionalProperties: { type: object } }
resources:
  - kind: Ui.Text
    metadata: { name: root }
    text: !cel "request != null && 'x-name' in request.headers ? 'Hello ' + request.headers['x-name'] : 'Hello'"
invoke: !ref root
```

After:

```yaml
kind: Telo.Library
metadata: { name: Team, version: 1.1.0 }
lang: en
imports:
  Ui: oci://ghcr.io/telorun/ui@0.24.0
exports: { kinds: [Greeting] }
---
kind: Telo.Definition
metadata: { name: Greeting, description: Greets the person a page is drawn for. }
extends: Ui.Element
schema: { type: object, additionalProperties: false }
inputType:
  kind: Telo.JsonSchema
  schema:
    type: object
    additionalProperties: false
    properties:
      request: !ref Ui.PageRequest
      roots: { type: object, additionalProperties: { type: object } }
resources:
  - kind: Ui.Text
    metadata: { name: root }
    text: !cel "request != null && request.principal != null ? 'Hello ' + request.principal.subject : 'Hello'"
invoke: !ref root
```

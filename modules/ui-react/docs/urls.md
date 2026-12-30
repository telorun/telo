# What an application serves

Everything is under the mount path. With the application mounted at `/admin`,
`_telo/ui/app` below is `/admin/_telo/ui/app`.

| URL | Returns | Cache |
| --- | --- | --- |
| any address a page opens, and any other path not under `_telo` | the shell; status 404 when no page [opens](app.md#routing) the address | `no-cache` |
| `_telo/ui/app` | the application document | `private, no-cache`, `ETag` |
| `_telo/ui/layout?id=<layout id>` | the [layout document](#the-layout-document) of that layout for this request; the 404 problem when no layout has the id | `private, no-cache`, `ETag`, `Vary: *` |
| `_telo/ui/page?path=<address path>` | the document of the page the address opens; the 404 problem with the `layouts` and not-found `children` when none does | `private, no-cache`, `ETag` |
| `_telo/ui/page/locations?path=<address path>` | [where each expression](#locations) of that page document is written; the not-found `children`'s for an address no page opens | `private, no-store` |
| `_telo/ui/layout/locations?id=<layout id>` | where each expression of that layout document is written; the 404 problem when no layout has the id | `private, no-store` |
| `_telo/ui/events` | server-sent events | — |
| `_telo/ui/assets/<sha256>/<name>` | a file by content address | `public, max-age=31536000, immutable` |

The application, page and layout documents — a 304 and a 404 included — carry `telo-clock-now`,
the server's instant as the reply is sent (RFC 3339, milliseconds, `Z`). It is a header only: no
body, digest, `ETag` or `Vary` holds it, so it never moves a document's identity.

Anything else under `_telo`, an unknown layout id, and an asset no address names, is the same 404 problem
(`{ type, title, status }`, `application/problem+json`). Query keys beginning `_telo` are
reserved to the renderer.

An address whose path is not valid percent-encoding (`/plans/%ZZ`) opens no
page: its page document is the 404 problem and the renderer draws the
not-found page. Loaded directly, it is answered `404` with the shell, which
draws the same not-found page.

## The open key

A [surface](https://hub.telo.run/module/oci/ghcr.io/telorun/ui/) declared with
`address: { name }` is addressed on its page by the query key
`_telo.open.<name>`, which holds the **app-relative address of the page open in
it**. A record's edit page, a create page and any other page a destination
opens are addressed the same way:

| Address | |
| --- | --- |
| `/todos` | nothing is open |
| `/todos?_telo.open.todo=%2Ftodos%2F42` | the page `/todos/42` open in the surface named `todo` |
| `/todos?_telo.open.todo=%2Ftodos%2Fnew` | the create page open in it |
| `/posts/hello` | post `hello` as a page of its own |

A filter overlay, a `tabs` node and a tab bar keep **their own values** under
their own names in the same space: `_telo.open.filters=` is the open overlay,
`_telo.open.section=details` the chosen tab. The renderer tells them apart by
what the key holds — only an app-relative address is a page.

- **Restoring.** An address opened cold looks for the surface in the current
  route's page document, then in its layout's header, aside and footer, each
  in tree order, and opens the page in the surface of the first destination
  opening a page under that name — whatever page the value names. That
  declaration stands in for what opened the page: a panel is drawn beside the
  nearest composite holding it, a popover is anchored to it and an inline
  surface drawn after it where it is itself the pressed element — each only
  outside a listing's or a list's regions, which bind `row`, and only where that
  element is drawn when the page first is. Otherwise (a listing's `create`,
  `edit` or `press`, pending `query` content, an unchosen tab) the surface's
  `compact` is drawn, else a dialog; so is one opened by a press whose element
  has since been redrawn. Back and forward restore it the same way.
- **Writing.** The key is written only where that search would restore a
  surface equal, member for member, to the one the page opens in; otherwise —
  a surface with no `address`, or a name declared only inside an opened page —
  the opened page is held in memory, so a reload never opens the wrong surface
  or nothing, and shows the page beneath alone.
- **Dropping.** Of several keys holding an app-relative address the first, in
  query order, that names a surface a destination declares opens its page;
  every other such key is dropped by replacing the entry. A value that is no
  address (a tab's, an overlay's) is never touched.
- **History.** Opening a page while none is open adds a history entry when its
  key is written. Opening one while one is open replaces it and takes its
  entry, so back never walks a chain of opened pages. Closing drops the key —
  by going back when the current entry is the one opening it added, otherwise
  by replacing the current entry. Another key of the address stays.
- **In memory.** Every address an opened page's own nodes write — `_telo.open.*`
  of a tab or an overlay, `_telo.f.*`, `_telo.v.*`, a component's `navigate` to
  the page's own path — is kept in memory with the page, so only the opened
  page's address enters the application's. A page opened in a drawer, a panel
  or an inline surface is a context of its own in this way.
- **Unsaved input.** A form there holding unsaved input asks before the page
  closes, is replaced by another record opening in the same surface, or the
  application moves on. Every other form with unsaved input asks before the
  application moves to another page, wherever it is placed; `unsaved: discard`
  on the form asks nothing.
- Every history entry the application writes carries its position in
  `history.state`, as `teloPosition`; the entry present when it starts is
  stamped too. That is what lets a step back from a form holding unsaved input
  be undone while the user is asked.

A filter bar drawn in an addressed overlay
([`Ui.OverlayPlacement`](https://hub.telo.run/module/oci/ghcr.io/telorun/ui/) over a
surface with `address: { name }`) uses the same key with an **empty** value:
`/todos?_telo.open.filters=` is the open overlay. Opening adds the entry, back
closes it, a cold load opens it. Done closes the overlay and nothing else.

A [`tabs` node](https://hub.telo.run/module/oci/ghcr.io/telorun/ui/) declared with
`address: { name }` uses the same key for its chosen tab, the value the tab's
[key](#entry-keys): `/reports?_telo.open.section=details` is the tab written
with the text `Details`. The first choice adds a history entry and later ones
take it, so back returns to the page as it was before a tab was chosen. A
value naming no delivered tab chooses the first.

A [tab bar](https://hub.telo.run/module/oci/ghcr.io/telorun/ui/) whose `surface` declares
`address: { name }` holds there the key of the tab whose sheet is open — a
group's, or `~more` for More.

## Entry keys

A navigation entry and a tab of a `tabs` node are named — in the address and
in browser storage — by a key derived from what their author wrote, never by
their position, so an entry gated off by `when` or added elsewhere moves no
other's key. The key is the entry's source text — the untranslated text,
taking `other` at a plural selection — lower-cased, accents dropped, and every
run of anything but letters and digits one `-`: `Admin reports` is
`admin-reports`. A navigation entry inside a group is keyed under the group's
key and `/` (`admin/audit-log`). Of siblings whose keys would be equal, each
after the first takes `~2`, `~3` and so on, in declaration order. A text with
no letter or digit is keyed `entry` (a navigation entry) or `tab`. The
application document carries each navigation entry's key as `key`, and a page
document each tab's.

A name is one key on its page: give an overlay, a tab bar and a surface a name
each, since two of them would write one value.

## Filter state

A [filter bar](https://hub.telo.run/module/oci/ghcr.io/telorun/ui/) declaring `policy.state` keeps
what is applied in it under its `key`.

### In the address

With `address: true`, one query key per filter:

| Filter | Key |
| --- | --- |
| `eq` on `isDone` | `_telo.f.<key>.isDone` |
| any other operator, e.g. `gte` on `dueOn` | `_telo.f.<key>.dueOn.gte` |
| `in` on `status` | `_telo.f.<key>.status.in`, once per value |
| a date range on `startedAt` | `_telo.f.<key>.startedAt.range` |
| the bar's search | `_telo.f.<key>.search` |

`/todos?_telo.f.todos.isDone=false&_telo.f.todos.status.in=open&_telo.f.todos.status.in=blocked`

- A key that is present and empty (`_telo.f.todos.isDone=`) is a filter on
  show holding nothing, or a declared default the viewer cleared. An absent
  key is a filter never touched.
- The address says what is applied: it is brought up to date when the bar
  starts and on every change, and when a step back or forward arrives at
  another entry of the same page, by replacing the current history entry,
  never by adding one.
- A key is matched whole against the filters the bar declares; nothing is
  parsed out of it. A key under `_telo.f.<key>.` that is no declared filter's
  is left as it is.
- A value relative to now, on a `date` or `date-time` filter compared with
  `eq`, `gt`, `gte`, `lt` or `lte`, is written `now<sign><count><unit>`
  (`_telo.f.inbox.revisedAt.lte=now-1day`, `now+0hour`), the unit one of
  `minute`, `hour`, `day`, `week`, `month`, `year`, and read back as relative;
  the store holds the same spelling. It is resolved against the page's server
  clock in the zone the page is delivered in, never the device's, when a listing
  reads its first page.
- A date range holds a preset's name (`_telo.f.time.startedAt.range=thisWeek`)
  or two days (`2026-11-30/2026-12-06`, `..` for an open end:
  `2026-01-01/..`); present and empty, it is cleared, and stays cleared until
  Reset. A name is resolved to its days, in the zone the page is delivered in,
  when a listing reads its first page, and every later page of that sequence
  sends the same days — so `thisWeek` kept in a link is the current week when
  the link is next opened. The store holds the same spelling.

### In browser storage

With a `store`, one entry in local storage (`Ui.LocalStore`) or session
storage (`Ui.SessionStore`):

| | |
| --- | --- |
| Key | `telo.ui:<mount path>:f:<key>` — the mount path is `/` at the root, `/admin` under `/admin` |
| Value | `{ "v": 1, "values": { "isDone": ["false"], "status.in": ["open", "blocked"] }, "open": false }` |

`values` is keyed as the address is, without the prefix — the property, with
`.<operator>` unless it is `eq`, or `.range` for a date range — and each value
is a list of strings. `open`
is the fold of a collapsible bar — as its placement declares it until the
viewer folds or unfolds it, their choice from then on; it is stored only,
never written to the address. An entry whose `v` is not `1` is discarded.

The entry is written on every change, and once at the start when what it held
had to be corrected. The mount path keeps two applications on one origin
apart; two bars of one application declaring the same `key` share the entry.

### Which wins

At the start: the address, when it carries any of the bar's keys; otherwise
the stored entry; otherwise the declared defaults — a date range's own
`default`, else the viewer's default for its presets, else its presets'
`default`, skipping a preset that is unknown or cannot be chosen today. With
both declared, every change is written to both.

Whatever is read is held to the fields and schemas the page document carries:
an entry for a filter the bar does not declare, more than one value where the
operator is not `in`, a value the property's type or `enum` refuses,
`false` for a filter entered with a toggle, or a date range naming a preset its
presets lack or no valid interval, is dropped, and the store — and the address —
rewritten without it.

## Values of a form in the page's own parameters

A form with `parameters` reads and writes the query parameters it names, with
no prefix of the renderer's: `/sales?from=thisMonth&to=thisMonth&region=south`.

- Text is written as it is, a number and a boolean as JSON, and a list repeats
  its key. An absent key is the value the form starts with; a present and empty
  one (`region=`) is cleared.
- A date range chosen as a preset writes the preset's name to both ends. Both
  holding one name the field offers read as that preset; anything else is read
  end by end. Two days of a property holding instants are written as the start
  of the first and the start of the day after the last, in the field's zone,
  else the page's.
- The current entry is replaced, never added to: at once for a choice, Enter
  and leaving the field, 300 ms after the last keystroke for typed text. Every
  other change of the address — a chart's selection, a link, back — is followed.
- A value the model refuses is not written. A text the field does not take is
  left in the address and said under the field (`field-warning`), and the value
  the form starts with applies.
- **Reset** (`form-reset`) takes every parameter of the form out of the address.

The rows are `ui`'s `conformance/form-parameters.json`.

## Date range presets

The presets a date range offers keep each viewer's pins and default where their
`state` says, apart from the bar's or the form's own state, and never in the
address: a link shares a range, never one viewer's pins.

| | |
| --- | --- |
| Key | `telo.ui:<mount path>:r:<key>` — the mount path as a filter bar's; presets naming one `key` share the entry |
| Value | `{ "v": 1, "pinned": { "yesterday": true, "today": false }, "default": "thisQuarter" }` |

The entry holds only what differs from the manifest: a preset pinned or
unpinned against the presets' `initialPins`, and a default other than the
presets' own. A preset pinned by a later manifest therefore reaches a viewer
who changed only another pin, and an entry back at the manifest's choices is
removed. Every control naming the presets follows a change at once, a filter
bar's and a form's alike. A pin or a default naming no preset of a control's
own is ignored by that control and stays in the entry, since another set of
presets naming the key may offer it; a write changes only the pin it makes. An
entry whose `v` is not `1` is discarded. Presets with
no `state` keep a viewer's choices in memory, for each control alone, and a
store the browser refuses is reported in the console and kept in memory.

A browser that refuses storage — to be read, or only to be written, as under
a full quota — is reported once per store in the console (`The browser
refuses local storage, so filters are kept in memory: …`) and the bar
continues in memory. A bar with no `state` writes nothing anywhere.

## Navigation state

A [navigation column](https://hub.telo.run/module/oci/ghcr.io/telorun/ui/) naming a
`state` keeps one entry in local storage (`Ui.LocalStore`) or session storage
(`Ui.SessionStore`); it writes nothing to the address. A column with no `state`
keeps its open groups in memory.

| | |
| --- | --- |
| Key | `telo.ui:<mount path>:n:<key>` — one per column `state.key`, its mount path as a filter bar's; two columns with different keys keep their open groups apart, and columns naming one key share the entry |
| Value | `{ "v": 3, "open": ["admin", "admin/logs"] }` |

`open` lists the groups open in the column, each by its
[key](#entry-keys) — `admin` the group written `Admin`, `admin/logs` the group
`Logs` inside it. The entry is written on every change the viewer makes, never
at the start. What is read back is held to the tree drawn: a key naming no
group of it is ignored, and an entry whose `v` is not `3` is ignored and
replaced by the next write. A store the browser refuses is reported in the
console and the column continues in memory. A column in a folded aside is a
rail whose floating groups are not kept, and whether the aside is folded is
the aside's own entry, under its `collapse.state` key (below).

## Aside state

A [split view](https://hub.telo.run/module/oci/ghcr.io/telorun/ui/) naming `collapse.state`
keeps one entry in the store it names; it writes nothing to the address.

| | |
| --- | --- |
| Key | `telo.ui:<mount path>:s:<key>` — the mount path as a filter bar's; asides naming one `key` share the entry |
| Value | `{ "v": 1, "collapsed": true }` |

The entry is read when the aside mounts — a split view's or a layout's — and beats `collapse.collapsed`,
and written on every change the viewer makes, never at the start. An entry
whose `v` is not `1` is ignored and replaced by the next write. A store the
browser refuses is reported in the console and the choice stays in memory.

## The shell

Answered with `Content-Security-Policy: frame-ancestors …`, `'self'` and each
entry of `frameAncestors`, or `*` — see [Embedding](embedding.md). One HTML document, the same for every page: the cascade layer order, an
import map, and the renderer's script. It holds no content: it shows a spinner
for as long as its root is empty, and the renderer draws nothing until the
application's stylesheets have loaded — or, after five seconds, without them —
and its controls are loaded, so a page is never shown unstyled. A failure is
drawn at once. The import map
gives `react`, `react/jsx-runtime`, `react-dom`, `react-dom/client`,
`@telorun/ui-react` and `@telorun/cel` — the running telo's own CEL engine, the
one that checked the application's expressions — each one content-addressed URL, and maps a file two
entries share onto a single address, so the page holds one React and one host.

## The launcher script

`<mount>/_telo/ui/launcher.js`, served where the application declares
`launcher:` and 404 without. One script holding the label in the request's
negotiated language, the sites `frameAncestors` lists, the page's address, the
glyph and the custom properties of the theme, the request's token set and the
application's stylesheets, in that order. It is sent `private, no-cache` with a
strong `ETag`, so it is revalidated on every load. See
[The launcher](embedding.md#the-launcher).

## The application document

```json
{
  "specVersion": 2,
  "bundle": "<renderer digest>",
  "digest": "<digest of this document>",
  "title": "Todo Admin",
  "lang": "en",
  "timeZone": "Europe/Warsaw",
  "pages": [
    { "path": "/", "title": "Todos", "layouts": ["6d1e0b4a91c2"] },
    { "path": "/sign-in", "title": "Sign in", "layouts": [] }
  ],
  "pageAddresses": { "Admin.todos": "/", "Admin.signIn": "/sign-in" },
  "stylesheets": [ "/admin/_telo/ui/assets/…/renderer.css", "…" ],
  "controls": {
    "stylesheets": { "Select": "/admin/_telo/ui/assets/…/select.css", "…": "…" },
    "sets": [ { "module": "/admin/_telo/ui/assets/…/controls.js", "exports": [ "Select" ] } ]
  },
  "compactBelow": "40rem",
  "fallbackSurface": { "type": "dialog", "size": "md", "modal": true, "dismiss": { "escape": true, "outside": true, "closeButton": true } },
  "buttonSize": "md",
  "visitor": { "issue": "/api/visitor", "claim": "/api/account/claim" }
}
```

`visitor` is present where the application declares it — see
[Visitors](embedding.md#visitors).

`lang` is present unless the negotiated language is `und` (the application declares none and serves no other). `timeZone` is the zone
the server resolved for the request, always present: the zone every time is drawn in, and the
document `Vary`s by `Cookie` for it. `stylesheets` is in
cascade order — the renderer's layout, each of the theme's control sets'
stylesheets, the theme's token values and stylesheets, the token set chosen
for this request, then the application's own — so two requests may get
different lists; a theme's or a control set's stylesheet is named by a
stylesheet importing it into its layer. `controls` names the mechanics
stylesheet of each built-in control in use, by control — none for a control a
set replaces — and each set of controls the [theme](theme.md) supplies: its
module and the controls it exports, which the renderer loads before it draws
the page; see [the controls contract](controls-abi.md).
`fallbackSurface` is the resolved dialog a cold-loaded opened page falls back on, and `buttonSize` the step of a button outside every sized element, both from the application's [`defaults`](app.md#defaults). `compactBelow` is the application's
breakpoint, always present: below that viewport width every surface's
`compact` replacement applies. A surface open when the viewport crosses the
breakpoint is swapped in place: what was entered stays.
`pages` lists every page the application serves, in order — what a move
within it may reach — each at its full address (the page's path joined with the
prefixes of the mounts above it) and with `layouts`, the ids of the layouts
drawing it, outermost first, `[]` for a page in routers naming none. An id is a
digest of the place of the first router drawing the layout, so every replica
says the same and two routers naming one declaration share it. The document
carries neither a navigation nor a header: those travel in the layout document.
It holds no link's declaration; every link by reference is an address.
`pageAddresses` holds the address of every page, and of every router with a
page at `/`, by the name of the module declaring it and its own: what a link in
a [fragment's answer](#fragments) names. A name several of them have is
`null`, so a link never leads to the wrong one; one in no router has no entry.

## The layout document

```
GET /admin/_telo/ui/layout?id=6d1e0b4a91c2
200 OK
Cache-Control: private, no-cache
ETag: "<digest>"
Vary: *
```

```json
{
  "specVersion": 2,
  "bundle": "<renderer digest>",
  "digest": "<digest of this document>",
  "id": "6d1e0b4a91c2",
  "width": "contained",
  "header": [ { "type": "navbar", "title": "Acme", "start": [], "end": [], "navigation": { "items": [ { "type": "page", "key": "home", "path": "/", "text": "Home", "icon": { "digest": "…", "name": "house.svg" } } ] }, "placement": { "type": "header", "compact": { "type": "overlay", "…": "…" } } } ],
  "aside": { "side": "start", "size": "md", "frame": "flush", "toggle": { "…": "…" }, "label": "Shortcuts", "collapse": null, "compact": { "type": "drawer", "…": "…" }, "actions": [], "content": { "type": "navigation-column", "navigation": { "items": [ "…" ] }, "state": null } },
  "footer": [ { "type": "text", "text": "Acme Corporation", "style": "muted" } ]
}
```

The layout is evaluated for each request: its nodes' `when` and values read the
request, and every pane it places is invoked with it, so a navbar follows a
sign-in, a session expiry or a role header at the next navigation. Its `digest` is
a hash of the document produced for that request alone, so a conditional request
carrying a digest produced for other headers is answered `200` with the new
document, never `304`. The document varies by the whole request (`Vary: *`).
`width` is the layout's, else the application's `defaults.elements.page.width`, else `full`;
`aside` is absent when the layout has none, and an empty layout is `{ width, header: [], footer: [] }`; each region's nodes are
`Ui.SpecNode`s. A navigation entry's `icon` is `{ digest, name }`, the file served
at `_telo/ui/assets/<digest>/<name>` — by every replica from boot, whether or not it has
answered a document. The renderer fetches the document the first time it needs
an id, and revalidates it with each page document and when the event stream
reconnects ([Layouts](app.md#how-the-renderer-gets-a-layout)).

## A page document

```json
{
  "specVersion": 2,
  "bundle": "<renderer digest>",
  "digest": "<digest of this document>",
  "path": "/",
  "title": "Todos",
  "query": {},
  "width": "contained",
  "children": [ { "type": "text", "text": "Open work", "style": "heading" } ]
}
```

`path` is the page's full address, its variables as written (`/plans/{id}`),
whichever address opened it; the renderer reads the variables from the address.
`title` is absent for a page that declares none — in this document and in the
application document's `pages` — and names the browser tab and the page's navigation entries; no heading is drawn for it. `children` are `Ui.SpecNode`s, produced for this request: no `when` is left in
them, and every `visible` is carried as written. `query` is the page's declared
query parameters, `{}` when it declares none; the renderer reads each from the
address as the page's `query` root. `width` is how wide the page's content is
drawn, `contained` or `full` — the page's own, else the application's
`defaults.elements.page.width`, else `full` ([page width](app.md#page-width)). The document
names no layout: the application document does, as `pages[].layouts`.

It varies by the headers its own expressions read, and by the whole request,
`Vary: *`, when the page places a [pane](https://hub.telo.run/module/oci/ghcr.io/telorun/ui/),
since a pane is handed the request.

### The not-found problem

An address no page opens answers `404`, `application/problem+json`, with the
layouts and nodes the renderer draws:

```json
{
  "type": "about:blank",
  "title": "Not Found",
  "status": 404,
  "query": {},
  "width": "full",
  "layouts": ["6d1e0b4a91c2"],
  "children": [ { "type": "text", "text": "Nothing here", "style": "title" } ]
}
```

With a [`notFound` page](app.md#not-found) named, `query`, `width`, `layouts` and
`children` are that page's, produced for this request (`private, no-cache`,
varying by the headers they read); the same page answers `200` at its own
address. With none, `layouts` is those of the application's own router, there
is no `query` or `width`, and `children` is a heading and a sentence naming the
address in the request's language.

## Digests

`digest` is a hash of the document as produced, so it differs exactly when
what the viewer would see differs — per request included. It is also the
`ETag`: a request carrying it in `If-None-Match` answers 304.

No served document holds a `location`, so a digest does not move when an
expression is written on another line.

## Locations

A page or layout document's expressions arrive without the line they were
written on. `_telo/ui/page/locations?path=<address path>` and
`_telo/ui/layout/locations?id=<layout id>` answer where each is written, for
the renderer to read on a document's first failure:

```json
{
  "locations": [
    { "expression": "row.title", "location": { "module": "Acme", "file": "pages/home.yaml", "line": 12, "column": 17 } }
  ]
}
```

`module` is the module's `metadata.name` and `file` its module-root-relative
path, so both are the same on every host; the entry of an expression a template
forwarded names the consumer's line. The list is distinct and sorted by
expression, module, file, line, column, and an expression `ui` made itself (a
default column, a failure tree) has no entry. The answer is produced by the
same code that produces the document for that request, so the mount's
authentication and authorization refuse it as they refuse the document, and an
address no page opens answers the locations of the not-found `children`. It is
`private, no-store`: it is read only when something failed.

`bundle` is the renderer's digest. The renderer compares both: another
`bundle` means the server holds a newer renderer, and the page reloads;
another `digest` re-renders in place, keeping what is mounted.

## Events

`_telo/ui/events` opens with `hello`, carrying `bundle`, and sends a comment
every 25 seconds to keep the connection open. The renderer reads a second
`hello` as a reconnect — the server may have restarted — and re-fetches its
documents conditionally. Streams end when the server stops.

## Addresses

Every address the page document carries — the `href` of a destination (the
`to` of a `link` node, a menu item, a `value` or `time` node, a
`Ui.TableLayout` column, a relation, an option source, a navigation `link`
entry, a press and an `onSuccess` effect), a query's `url`, a mutation's
`url` and `invalidates` — is `{ path, pathParams,
queryParams }`, expanded in the browser over the roots its site binds (`row`,
`query`, `params`, `data`, `input`, `result`). A collection source's templated
`basePath` is `{ path, pathParams }` and expands the same way, over `params`
and `query`. The renderer holds a twin of the expansion
in `ui`, and both answer `modules/ui/conformance/addresses.json` row for row:
a `{name}` segment is the percent-encoded value of its path parameter (an empty,
absent or null value does not resolve), query parameters follow in declaration
order with null and empty lists left out and a list repeating its key, and
the result must be an address under the mount or an `https:`, `http:` or
`mailto:` one. An app-relative address is requested and linked under the mount.

A property a component's export declares as `Ui.RequestTarget` is expanded the
same way and handed to the component as that app-relative text.

- **Unresolved.** A link or cell is drawn as plain text, a menu item is left
  out, a query sends nothing and draws its `failure` nodes, a call sends
  nothing and draws its `failure` tree, an invalidation is skipped, a component is
  not given the property and a navigation goes nowhere; each is reported once in the console as
  `ERR_UI_ADDRESS_UNRESOLVED`, naming the parameter.
- **Following one.** An address a declared page [opens](app.md#routing) moves
  within the application; any other is an ordinary load. A cell link to
  anything but a page of the application keeps `target="_blank"`.
- **A destination.** Every `to` is drawn as a real link to its address — for a
  `Ui.OpenPage`, the opened page's own address, so a middle click or a new tab
  opens the full page. A modified click (Ctrl, Meta, Shift, Alt, any button
  but the first) is the browser's; an unmodified one goes to the destination,
  as a menu item, a navigation entry and a success do. An opened page is
  followed to its own address.
- **The page already shown.** A move to the page being shown (same path, new
  query or fragment) fetches no document and keeps every node mounted — what a
  form holds, a listing's loaded pages — and each query node
  re-reads the query parameters its query declares from the new address. A move to another
  value of its variables fetches no document either, and draws the page afresh.

## Invalidation

Readers and writers meet at one key: the resolved, percent-encoded,
app-relative path, its query left out. After a 2xx the renderer announces a
mutation's resolved `url` path, each resolved `invalidates` path and, inside a
listing, its `basePath` and the record's path (`<basePath>/<key>`); a write with
no answer, or a status neither 2xx nor 4xx, announces the same but for an entry
reading `result`, its effect being unknown. Announcing reloads, by exact equality:
every query whose resolved `url` path is that path, whatever its method (an `invalidates`
entry whose literal path holds a `*` / `**` segment instead reads again every
subscribed reader — query, listing or chat — whose key it matches, segment by
segment: `*` one non-empty segment, `**` any number, none included), every listing
whose resolved `basePath` is (with its facet and relation label reads), and a `chat`
whose open conversation path (`<basePath>/conversations/<id>`) is — read again
unless a turn is running in it. A chat announces its own `invalidates` when a send
is admitted and when a turn ends.

**The kept validator.** While a `query` node reading a path is drawn, the
renderer keeps, per that same key, the `ETag` of the latest `GET`, `PATCH` or
`PUT` answer at the path — the query's read, a write's answer — and sends it as
`If-Match` with every `PATCH`, `PUT` and `DELETE` to the path that carries none
of its own, whoever makes the request (a call, a row action, a listing's delete,
an inline field, a component's `useHost().fetch`). It is dropped with the last such node, so a record page
closed earlier never refuses a later write, and a change announced while every
such node is hidden drops it until the read made when one is shown. A write's
answer replaces it, an answer with no `ETag` (or a weak one, `W/…`, which
`If-Match` never matches) drops it, a removed or missing record drops it, and a
`POST` keeps nothing, its `ETag` being the new record's. A write held behind
another that announced its path waits for the read that announcement starts,
and carries its `ETag`. A server that sends none is sent no
`If-Match`. A `412` announces the path like a success does, so every reader of it
reads again and takes the new validator, and the write's own failure is drawn
with the problem's `code` (`ERR_UI_PRECONDITION_FAILED` when it names none); a
form keeps its entered values and reads its record again at once.

**A form's own validator.** A form whose `initialValues` read a `query` node's
`data` sends an `If-Match` of its own with a `PATCH`, `PUT` or `DELETE` to that
node's path, shown or hidden: the strong `ETag` of the read its values are based
on. All placements of the form share it.

| Event | The form's validator |
| --- | --- |
| the form starts | that read's `ETag` |
| a read with the same `ETag`, or with none, or while the form holds none | that read's |
| any other read | that read's, unless the server's value of a changed field is neither the one the input was made against nor the one held: then it stays |
| its own `PATCH` or `PUT` to the path succeeds | the answer's `ETag`, unless a merge patch's answer brings a change to a field typed in since that the patch did not name: then it stays |
| another of its writes succeeds | unchanged |
| a write of it to the path answers `412` | unchanged, and accepted for the fields the viewer changed: the next read's is taken whatever it changed of them, while a write sending a field left alone that differs in the newest read still carries the old one |

A write is judged as its request starts, after the reads it waited for, by the
values it sends: a record save by its patch, a mutation by every property of the
form its inputs read, and by what they read of `data`, which refuses it when the
newest read holds another value. A form holding no validator, or writing to another path,
sends the kept one like any other write. Both rules are
pinned by `modules/ui/conformance/merge-patch.json`.

## Queries

A `query` node carries its query's spec — `{ id, schema, method, url, input,
query, form, reloadOn }`, `form` the id of the form it follows or `null`, plus `reloadEvery` in milliseconds when set — and three node
lists, `content`, `loading` and `failure`, laid out as a `box` lays out its
children.

- **One read per query and request.** Every `query` node naming the same `id`
  — in the page, a layout region, a page opened over it — and resolving to the
  same request (address and body) draws from one read: one request, one state,
  each node drawing it with its own lists. Two queries with different ids stay
  two reads, whatever they resolve to.
- **Hold, read, drop.** A read is held while a mounted node resolves to it,
  shown or hidden — by `visible`, or in a tab that is not chosen; it reads only
  while one of them is shown, and once more when one is shown after all were
  hidden, whatever triggered it meanwhile. A node in a grid cell far from the
  viewport is not hidden: the read sends nothing while every node shown is far,
  and reads once as one comes near only if it was never read, or a change,
  focus or `reloadEvery` tick came meanwhile, or its request changed. When the
  last node unmounts or resolves to another request, the read is dropped and
  its request in flight aborted, so a node holds at most one read however
  often its body changes.
- **Drawing.** `loading` is drawn before a node's first answer; a node whose
  request changes keeps drawing its last answer until the new one is in, and
  an answer to a request it no longer makes is never drawn. Where reading
  the same request again fails — on an interval, on focus, after a change —
  `content` stays, `failure` is drawn beneath it over `error` and `data`, null
  wherever `content` does not stand, and a line says when what stands was read
  (`query-stale`). A 401, 403, 404 or 410 takes
  `content` out of sight, until an answer brings it back: the viewer may no
  longer see it, or it is gone. So does the failure of a changed request, whose
  last answer was to another question.
- **What is sent.** `GET` when `input` is null, else `method` (`QUERY` or
  `POST`) with the body as JSON and `content-type: application/json`. The body
  template is evaluated over `query` and `params` as
  `modules/ui/conformance/template-bindings.json` pins: a value holding nothing
  — a missing chain step, or `null` — leaves its member or list item out, a literal is sent
  as written (`null` included), a map is sent even when empty, a whole body
  holding nothing sends no body, and an expression of it that fails sends none
  either and draws `failure` with `ERR_UI_REQUEST_FAILED`. The browser does not judge the
  body; the route does, and a refusal draws `failure`. A `url` that does not
  resolve sends nothing and draws `failure` with `ERR_UI_ADDRESS_UNRESOLVED`.
- **Answers.** A 2xx JSON object valid against `schema` is a success; anything
  else, or no answer, is a failure (`ERR_UI_RESPONSE_INVALID` for a 2xx that
  is not one).
- **Reading again.** When the resolved request changes; when a node drawing it is
  shown after all were hidden — by `visible`, in a tab that was not chosen, or in
  folded content; on `focus` (and a restore from the back/forward cache); every
  `reloadEvery`, skipped while a read is in flight or the document is hidden; when
  its path is announced
  ([invalidation](#invalidation)), once however many nodes draw it; and, under
  `reloadOn: [unauthorized]`, when a request made by anything drawn in any of
  its nodes' lists answers 401 — its own read never counts. Any number of
  triggers during a read cause exactly one more.
- **Following a form.** A query naming a form (`form` is its id) resolves its
  `url` and body over `form` too: the form's settled, valid record, which the
  renderer keeps per form id and page (the page and each page opened over it
  keep their own) for as long as that page is drawn, so a form placed twice is
  one record. A `form` reading with no valid record yet sends nothing and draws
  nothing, not even `loading`; a query whose form is not on the page draws
  nothing; a form that starts again (its `initialValues` read at another address)
  discards its record. A change to what `url` and body resolve to reads again —
  at most one read in flight, the drawn answer kept while the next is awaited.
  The settle rule and the rows are `ui`'s `conformance/form-writes.json`. A
  listing carries `form` the same way for its `filters` and row actions.
- **Query parameters.** A declared parameter the address leaves out, gives
  twice for a scalar, or gives a value its declaration refuses is absent —
  `format: date` / `date-time` included, so `?to=oops` under
  `{ type: string, format: date }` reads `to` as absent.

## Fragments

A `fragment` node is read by `GET` from its address, on this origin alone, as a
query's request is: one read per address, the same rules for a failed one.

- **Mount path.** Each request says where the application is mounted:
  `Telo-Mount-Path: /admin`, left out at the root. The route answering takes
  that path off its own request path before it writes an address, and answers
  `Vary: Telo-Mount-Path`, so an application served under a prefix, or behind a
  proxy that strips one, needs no setting.
- **Links by name.** A link in the answer may name its page
  (`"path": { "page": "Shop.orderPage" }`). It is replaced by the address
  `pageAddresses` gives the name before anything is drawn, its `pathParams`
  filled as usual. A name with no entry, a page in no router, and a name
  whose entry is `null`, one several pages have, are drawn as
  `ERR_UI_PAGE_UNROUTED` where the link stands, each saying what to do.
- **What stays.** A node answered again keeps its place, whatever its position,
  and so what it read and holds. A changed `grid` is updated in place: the cells
  whose content is still there stay, and only new ones read.

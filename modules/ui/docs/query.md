# Ui.Query

A declared read that draws nothing: the shape of an answer, where it is read
from, what it sends, and when it is read again. Nodes draw it — a
[`Ui.QueryView`](nodes.md#query-views) places one query's answer in a page, a
layout region or a [view](view.md), and any number of nodes may draw the same
query from one read.

| Field | | |
| --- | --- | --- |
| `model` | required | the shape of the answer: a `!ref` to a `Telo.JsonSchema`, or one inline. A 2xx JSON object valid against it is a success |
| `url` | required | where the answer is read from, under [the record contract](record-contract.md): a `Ui.RequestTarget` over `query` and `params` — an app-relative path string, or `{ path, pathParams, queryParams }` like an [address](nodes.md#addresses) that is never a page. `path` may be a template (`/accounts/{id}`) filled by `pathParams`; `queryParams` are sent as the query. A value that holds nothing leaves the read unsent |
| `input` | none | what the read sends as a JSON body: `{ method?, model, body }`. Without it the read is a `GET` |
| `query` | none | the [query parameters](conditions.md#query-parameters) the query reads, as `query` |
| `form` | none | the [`Ui.Form`](form.md) whose values the query [follows](#following-a-form), read as `form` |
| `reloadOn` | none | what reads the answer again: `focus`, `unauthorized` |
| `reloadEvery` | none | how often the answer is read again while a node drawing it is shown, a duration of at least `5s` — see [When it reads](#when-it-reads) |

```yaml
kind: Ui.Query
metadata: { name: account }
model:
  kind: Telo.JsonSchema
  schema:
    type: object
    required: [authorized]
    properties:
      authorized: { type: boolean }
      email: { type: string, title: Email }
url: /api/auth
reloadOn: [focus, unauthorized]
```

A query used by one node is written inline at its `query` slot; one drawn by
several gets a name and is `!ref`-ed. A sign-in gate is a query, a
[condition](conditions.md) on its answer, and `reloadOn: [unauthorized]` — no
kind of its own.

## A read with a body

`input` says what the read sends. `method` is `QUERY` — the safe method with a
body, which says a read sent again on every change, focus and tick is harmless
— unless written `POST`; any other method, `GET` included, is a
`SCHEMA_VIOLATION`, so a body under `GET` cannot be written.

`body` is a template: a map or list to any depth, each leaf an expression over
`query` and `params` or a literal.

```yaml
kind: Ui.Query
metadata: { name: report }
model: !ref ReportAnswer
query:
  from: { type: string, format: date }
  to: { type: string, format: date }
  project: { type: array, items: { type: string } }
url: /api/report
input:
  method: QUERY
  model: !ref ReportRequest
  body:
    period: { from: !cel "query.from", to: !cel "query.to" }
    projects: !cel "query.project"
reloadEvery: 1m
```

- **What is sent.** A chain holding nothing — a missing parameter or `null` —
  leaves its member (or its list item) out; a literal is sent as written,
  `null` included; a map is sent even when every member was left out. The rows
  are pinned by `conformance/template-bindings.json`.
- **Typed by `input.model`.** `telo check` judges the template against the
  model as a value is judged against a declared type: a literal that does not
  fit or a missing member is `SCHEMA_VIOLATION`, an expression whose type or format
  does not fit its member is `CEL_TYPE_ERROR` (a computed string has no
  format). An expression that may hold nothing is
  admitted at a required member: whether the request is complete is the
  route's to say, and a body the route refuses is answered 400 with issues at
  `/body/…`, which the node's `failure` draws.
- **Addresses are typed by their grammar.** `url`'s `queryParams` stay typed by
  their own chains: a record is modelled by `input.model`, an address is not.
- **`POST`.** An intermediary that does not forward `QUERY` (some CDNs,
  gateways and firewalls) answers with a status the node's `failure` draws. The
  fix is `input.method: POST` with the route declared `POST`; the request is
  otherwise the same.
- **Dates.** A query parameter declared `{ type: string, format: date }` holds
  only an RFC 3339 full-date — `?to=oops` reads as absent — and a chain over it
  fits a body member declared `format: date`.

## Roots

- `data` — the answer, typed from `model`, in a node's `content`.
- `error` — a `Ui.RequestError` (`{ status?, code?, message? }`) in a node's
  `failure`; `status` is absent when nothing answered.
- `query` — the query's declared parameters, in the node's lists (and every
  view placed there) and at every site of the query itself — `url` and
  `input.body` among them; closed and empty with none declared, open in a
  library whose importer supplies the query.
- `form` — the form `form` names: its settled, valid record, typed from its
  `model`, in `url` and `input.body` and in the trees of every node drawing the
  query. Withheld where the query names no form. See
  [following a form](#following-a-form).
- `params` — the placing page's [path variables](page.md#params), in the node's
  lists and at every site of the query itself, typed from each page placing the
  query.

Each is read only by what is named — a condition's `at`, a `value` or `list`
node, a parameter. A `when` in a tree is evaluated once, when the tree is
created, and reads none of them.

## Following a form

`form` names a [`Ui.Form`](form.md) placed anywhere on the page — beside the
query view, in another cell, under a tab or in a view of its own — and binds the
`form` root: the form's record once it has settled and is valid against its
`model`. A read that follows its inputs needs no press: the live preview of a
period and a few display options is a form and a query view.

```yaml
kind: Ui.Query
form: !ref previewForm
model: !ref PreviewAnswer
url: /api/preview
input:
  model: !ref PreviewRequest
  body: { period: !cel "form.period", columns: !cel "form.columns" }
```

- **Typed.** `form.perod` is `CEL_UNKNOWN_FIELD`. `form` where the query names
  none is `CEL_UNKNOWN_IDENTIFIER` ("'form' is not available here: the query
  names no form in `form`"), also inside a query view nested in one whose query
  names a form — a view's trees bind `form` from their own query only. A `form`
  that is not a `Ui.Form` is `REFERENCE_KIND_MISMATCH`.
- **In the trees, the record the answer was read for.** In `content`, `form` is
  the record the drawn `data` was read for, one snapshot per answer, never a
  newer settled record: a form placed there — an edit form saving with
  `form.group` — sends what the drawn `data` belongs to, until the query reads
  again (`conformance/form-placement.json`). `url` and `input.body` read the
  live record.
- **Sent.** Until the form first holds a valid record, a query whose `url` or
  `input.body` reads `form` is not sent at all and its nodes draw nothing, not
  even their `loading` tree. A body member whose chain over `query` or `params`
  holds nothing is only left out; one over `form` holds nothing only until the
  form is valid. Afterwards the query reads again whenever the request its
  `url` and `input.body` resolve to changes, so an invalid entry keeps the last
  valid answer drawn while the fields show their findings.
- **Where the form is not drawn.** A query whose form is not on the page being
  drawn reads nothing and its nodes draw nothing.

The settle rule, one record per page and the rest are the form's: see
[a query that follows a form](form.md#a-query-that-follows-a-form).

## One query, one read

Every node drawing the same query — in the page, in the layout's header, in any
document the mount serves — draws from **one read**, keyed by the declaration's
identity (the `id`) and its resolved request: one request, one state. The nodes
load, succeed and fail together, each drawing that state with its own trees,
since a header wants a small placeholder where the body wants a large one. An
inline query inside a view placed twice is one declaration, so one read per
resolved request. Two queries that happen to resolve to the same request stay
two, so a change to one never silently changes the other.

- **Hold.** A read's state is held while at least one mounted node — shown, or
  hidden by `visible` or in a tab that is not chosen — resolves to its key.
- **Read.** It reads only while a holding node is shown, and once more when one
  is shown after all were hidden, whatever was announced meanwhile.
- **Drop.** It is dropped, its request in flight aborted, when the last such
  node unmounts or moves to another key: at most one state per held key,
  however often a body changes.
- A node whose request changes keeps drawing its last answer until the new key
  answers; `loading` is drawn only before a node's first answer.
- `failure` reads `data`: the answer `content` still stands drawn over, or null where
  none does — before a first answer, for a changed request, and once the viewer may no
  longer see it (401, 403, 404, 410). A read of it needs a guard:
  `data == null ? 0 : data.total`; without one it is `CEL_NULLABLE_ACCESS`. What
  `content` writes as well takes `visible: !cel "data == null"` in `failure`, so it is
  never drawn twice, as the title of a [chart](chart.md) (`conformance/form-placement.json`).

To draw nothing until a parameter is chosen, hide the node with `visible`.

## When it reads

- When it is first drawn, and again whenever its request changes — its
  resolved address, or its resolved body.
- When it is shown after being hidden, by `visible`, in a
  [tab](nodes.md#tabs) that was not chosen or in
  [folded content](nodes.md#collapsible-content): once, the last answer drawn
  until the new one is in.
- `focus` — when the window regains focus, and when the page is restored from
  the browser's back/forward cache.
- `reloadEvery` — every interval while a node drawing it is shown. A tick is
  skipped while a read is in flight and is not run while the document is
  hidden; the document visible again reads once if an interval has passed. It is a literal: a value below `5s` is refused by
  `telo check` (`SCHEMA_VIOLATION`) and when the query is created
  (`ERR_RESOURCE_SCHEMA_VALIDATION_FAILED`).
- `unauthorized` — when a request made by anything drawn inside any of its
  nodes' `content`, `loading` or `failure` answers 401: a listing's page, a form's save, a call, a
  custom component's `fetch`, at any depth, across composite placements. Its own
  read never counts, so a refused read cannot loop; a 401 or 403 to its own
  read draws `failure`.
- When an operation it shares a path with changes it — the path-keyed
  invalidation listings use, matching a `QUERY` or `POST` read by its path as a
  `GET`. A query never announces a path itself.

A node in a [grid](nodes.md#grid) cell far from the viewport is not hidden: it
sends nothing there, and reads as it comes near only if one of these was due.

### When reading again fails

Whatever asked for it, a failed read of the same request keeps `content` on show,
draws `failure` beneath it and says when what stands was read: `Last read 14:05`,
with the date where that was not today. The next trigger tries again.

`content` is taken out of sight where showing it would be wrong:

- the answer was a 401, 403, 404 or 410 — the viewer may no longer see it, or it
  is gone. A later failure of another kind does not bring it back; an answer does;
- the request had changed, so the last answer was to another question.

At most one read is in flight; any number of triggers during it cause exactly
one more read after it, and an answer to a request the query no longer makes is
never drawn.

## What a renderer receives

A `query` node carries a `Ui.QuerySpec`:
`{ id, schema, method, url, input, query, form, reloadOn }`, every member present
(plus `reloadEvery` when set) —

- `id` the declaration's identity, qualified by its module so two modules'
  queries never share one: a named query's `<module>/<name>`
  (`Shop/account`), an inline one's `<module>/<holder>/<path>` — the holder's
  name and the place it is written (`Shop/web/pages/0/children/1/query`) — the
  same in every document a mount serves.
- `method` `GET`, `QUERY` or `POST`; `GET` exactly when there is no `input`.
- `url` the address wire, `{ path: { value }, pathParams, queryParams }` with
  each path variable and query parameter a delegated value
  (`{ expression, chain? }` or `{ value }`).
- `input` `null`, or `{ body }` — the template as bindings: an
  `{ expression, chain? }` or a `{ value }`, or a `{ map }` / `{ list }` of them
  for a structure holding an expression, one `{ value }` for a structure holding none.
- `form` the id of the form named, `null` when none.
- `query` the declared parameters (`{ }` when none), `reloadOn` a list (`[]`
  when none) — plus `reloadEvery`, an integer number of milliseconds of at least
  `5000`, omitted when it is not written.

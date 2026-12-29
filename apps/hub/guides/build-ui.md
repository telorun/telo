# Building a user interface

`ui` is the vocabulary;
`ui-react` a renderer serving it as data to a prebuilt React app.

Rules:

- **No frontend code, and no `JS.Script`.** A screen is declared kinds; a
  component of your own is a library's browser entry.
- **Exact schemas and `imports:` lines**: the hub's `get_kinds`.
- **The API comes first.** A screen calls routes, not a database.

## When a screen is the answer

Use `ui` when a person browses, filters, edits or runs an operation.

The **application** imports `ui`, `ui-react` and `http-server`, mounts the
renderer and owns the router. A **library** for a domain's interface imports
`ui` alone and exports elements (kinds `extends: Ui.Element`, writing
`invoke:`) and, for a feature of several pages, a `Ui.Router` kind, never a
renderer.

## The application

`UiReact.App` is a mount, in `Http.Server.mounts` after the API mounts it
calls:

```yaml
kind: Telo.Application
metadata: { name: Tasks, version: 1.0.0 }
lang: en
imports:
  # the hub's lines
  Http: oci://ghcr.io/telorun/http-server@<version>#<pin>
  Ui: oci://ghcr.io/telorun/ui@<version>#<pin>
  UiReact: oci://ghcr.io/telorun/ui-react@<version>#<pin>
ports:
  http: { env: PORT, protocol: http, default: 8080 }
targets: [!ref server]
---
kind: UiReact.App
metadata: { name: admin }
title: Tasks
theme: !ref UiReact.defaultTheme
router:
  kind: Ui.PageRouter
  layout:
    kind: Ui.PageLayout
    header: [{ kind: Ui.Navbar, title: Tasks, navigation: { items: [{ kind: Ui.NavigationPage, page: !ref openWork }] } }]
  pages:
    - kind: Ui.Page
      metadata: { name: openWork } # named: the navbar links it
      path: /
      title: Open work
      children:
        - { kind: Ui.Text, text: Open work, style: title }
        - !ref taskTable
---
kind: Http.Server
metadata: { name: server }
listen:
  port: !cel "ports.http"
mounts:
  - { path: /admin/api/tasks, mount: !ref tasksApi }
  - { path: /admin, mount: !ref admin }
```

List a `Telo.OpenUrl` after the server in `targets:`, its `url` `!cel
"resources.site != null ? resources.site.url : resources.server.status.localUrl"`,
`site` an optional `Telo.PublicUrl` need (`parameters: { port: http }`).

- `title` (the document title), `theme` (`!ref UiReact.defaultTheme`, or
  another) and `router` are required. A page is served exactly when a router
  the app reaches holds it; a link never publishes one.
- A `Ui.PageRouter` writes `pages`, `mounts` or both. `pages` are `Ui.Page`s
  `{ path, title?, query?, width?, children }`, inline or by `!ref`, each path
  relative to the router and unique. A page's `title` draws no heading: put `{
  kind: Ui.Text, text, style: title }` (the one `h1`) first. A page something
  links (navigation, address, `Ui.OpenPage`) gets a `metadata.name` and `!ref`;
  one nothing links takes none. A link to a page no router holds is
  `UI_PAGE_UNROUTED`.
- `mounts: [{ path, router }]` place another router under a literal prefix, to
  any depth; `/` adds nothing. `layout` is the `Ui.PageLayout` drawn around
  everything in the router (omitted: no chrome): `{ width?, header?, aside?,
  footer? }`, nested inside the layouts of the routers mounting it. Pages
  sharing chrome stand in one router; a bare sign-in page sits in the root
  router (no layout) beside a mount at `/` of the router with the chrome.
  `notFound` names a page, drawn at any unknown path. Layout regions withhold
  `params`/`query`.
- A `Ui.Pane` (chrome answering one node) stands in a region. `Ui.Navbar { title?, start?, end?,
  navigation, placement? }` is the header row (`placement`: `Ui.HeaderNavigation` default, `Ui.OverlayNavigation`,
  `Ui.TabBarNavigation`). `Ui.NavigationColumn { navigation, state? }` in an
  aside is a column, a rail when folded.
- A path segment may be a variable: `/reviews/{id}` (a literal wins); the
  page's nodes read `params.id`, and `telo check` refuses a missing one. A
  navigation `page` entry cannot name such a page: reach it with a `to`.
- `navigation: { items }` (required, never derived) names pages by `!ref`:
  `Ui.NavigationPage { page, text? }`, `Ui.NavigationLink { text, to }`,
  `Ui.NavigationGroup { text, items }`, `Ui.NavigationMenu { text, router }`
  (another router's `navigation`), each with `when?` and `icon?`
  (`UiLucide.Icon` or `Ui.FileIcon`); an entry of your own extends
  `Ui.NavigationEntry`.
- Optional: `translations: { catalogs }` of `Telo.TextTranslations` serve texts
  in the negotiated `request.lang` (`Http.Server.preferredLanguages`); list `ui`'s `Ui.polishTranslations`, … to translate the
  renderer's English texts and a `Ui.Translations` (`messages:
  { save: Submit }`) to reword. Also `tokens`, `stylesheets` (`!module-path
  ./ui.css`), `compactBelow`, and `defaults` (see below). A page is `full`
  width unless it writes `width: contained` or the app's
  `defaults.elements.page.width` says.

### Nodes

Page `children` are elements, inline or `!ref`; other modules' kinds too:

| Kind | Fields |
| --- | --- |
| `Ui.Box`, `Ui.Stack`, `Ui.Columns` | `children`, `press?` |
| `Ui.Grid` | `cells: [{ content, columns?, compactColumns? }]` |
| `Ui.Collapsible` | `text`, `children`, `open?` (folded: unread) |
| `Ui.Text`, `Ui.Badge` | `text` |
| `Ui.Link` | `text`, `to`, `button` (`Ui.TextButton` / `Ui.IconButton` draws a button) |
| `Ui.Menu` | `text`, `items: [{ text, to, style?, when?, visible? }]` |
| `Ui.Tabs` | `tabs: [{ text, children, when? }]`, `address?` (keeps the tab in the address) |
| `Ui.Image`, `Ui.Svg` | `src` / `markup`, `alt` (required, may be empty) |
| `Ui.Value` | `value` (`!cel`), `text?`, `to?` — one value, presented as its schema says |
| `Ui.Time` | `value` (`!cel` date string), `relative?`, `timeZone?`, `to?` |
| `Ui.List` | `rows` (`!cel`), `columns: [{ header?, content, visible?, style? }]` (`content` any element over `row`), `heading?`, `rowStyle?` |
| `Ui.Markdown` | `value` (a `!cel` string), `annotations?` |
| `Ui.Button` | `action`, `button?` |
| `Ui.Bar` | `start?`, `center?`, `end?` — element lists |
| `Ui.CommandButton` | `command` (a root's command: `!path "chat.stop"`), `text`, `button?` |
| `Ui.QueryView` | `query` (a `Ui.Query`), `content` (over `data`), `loading?`, `failure?` |

They take `style` (not `Ui.Tabs`; one or a list of `title`,
`heading`, `subheading`, `muted`, `strong`, `accent`, `danger`, `warning`, `success`),
`when` (a boolean: is the node delivered, decided on the server),
`visible` (a boolean `!cel` deciding in the browser whether it is drawn) and `fill: true` (reach the page's bottom; the innermost
filling node scrolls; not on menu items). Others take none: wrap
in `{ kind: Ui.Placement, element: !ref x, style: muted }`. An element
reads every root bound where it is placed (`data`, `row`) undeclared, so a
library exports a kind, never an instance, where it reads one.

**Markdown.** `Ui.Markdown` draws GFM, never raw HTML. `annotations: { rows,
line, count?, action }` puts `action` over each `row` at its 1-based `line`;
`count` a badge.

**Texts** are in the module's `lang:`. A text over data names its
values (`text: { text: "{$n} tasks", values: { n: !cel "data.open" } }`;
plurals `{ plural: n, cases: { one, other } }`).

**Addresses.** A page `path`, an `href`, an `image`'s `src`, a `basePath` and a
request target are app-relative (`/` then anything but `/` or `\`), resolved
under the mount; an `href` may also start `https://`, `http://` or `mailto:`.
An `href` or request target is a string or `{ path, pathParams, queryParams }`:
`path` a template whose `{name}` placeholders are whole segments
(`/tasks/{id}`), filled from `pathParams`; an `href`'s `path` may be a `!ref` to
a `Ui.Page`, or a `Ui.Router` (its `/`). `telo check` refuses an unbound or unused one.

**Where a press goes.** `to` holds a destination: `{ kind: Ui.Navigate, href }`
moves to an address; `{ kind: Ui.OpenPage, page: !ref <page>, pathParams?,
queryParams?, surface? }` opens a routed page over this one in any
`Ui.Surface` (`Ui.Dialog` when omitted; `address: { name: post }` keeps it as
`_telo.open.post`). `to` sits on `Ui.Link`, menu items, `Ui.Value`, `Ui.Time`, table columns, relations,
`Ui.CollectionOptions`, `Ui.NavigationLink` and `onSuccess`. A region —
`Ui.Box`, `Ui.Stack`, `Ui.Columns`, a listing's records, `CrudUi.Admin`'s rows — takes
`press: { to, label }`, `label` a required text (`{ text: "Open {$title}",
values: { title: !cel "row.title" } }`). A destination reads only roots bound where written.

**Per request.** In a page's `children` and a layout's regions (never a
composite's), `when` and leaf values (`text`, `src`, `alt`, `markup`, `style`;
not `to`) may be `!cel` over `request.headers` (lower-case) and `request.ip`.

## Shapes first

Every listing, form, filter bar and action is drawn from a `Telo.JsonSchema`
shape. Give routes and screen the same shapes: a rename is a check error.
A property's `title` is its label; `type`, `format` and `enum` decide its entry.

```yaml
kind: Telo.JsonSchema
metadata: { name: NewTask }
schema:
  type: object
  required: [text]
  additionalProperties: false
  properties: { text: { type: string, title: Task, minLength: 1 }, status: { title: Status, enum: [open, blocked, done] }, dueOn: { type: string, title: Due, format: date } }
```

`Task` is `NewTask` plus a required `id`.

## Collections and listings

What a list accepts is declared, never inferred. A `DataModel.Collection`
(module `data-model`) holds the record `model`, its `key` (default `id`),
`label` (the property naming a record), `query: { filters, sort, facets?, search? }`
(`filters` and `sort` required, `[]` for none) and `relations`. A filter is `{ property, operator }`, operator one of
`eq`, `contains`, `gt`, `gte`, `lt`, `lte`, `in`, `absent` (null or missing;
only on an optional property). A facet is a property the endpoint counts the
present values of. `search: { properties }` (string properties, at
least one) lets `search=<text>` match any, ignoring case. A relation says a property holds another collection's key (`relations: { authorId: { collection: !ref authors } }`); the target
must accept `in` on its key.

A `Ui.CollectionSource` is what a screen works on: `collection`, `basePath`
(path, template or endpoint) and `relations: { <property>:
{ endpoint, label?, hint?, to?, search?, pageSize? } }`, which show a relation
in columns, filter choices and pickers; screens name it. A `Ui.CollectionEndpoint` (`collection`, `basePath`) is only that, so relations and `Ui.CollectionOptions` name it and a self or mutual
relation starts; a source may read one (`basePath: !ref`). `label`, `hint`, `to` read
`row`, the related record; `label` left out is the target's, `search` left out sends `search=<text>` where it has `query.search`.

A `Ui.Listing` draws records: `source`, `model` (row shape), `filters`
(equalities), `query`, `pageSize`, `paging`, `rowStyle`, `create` / `edit` (presses), `delete`, `rowActions`, `empty`, `layout` (a `Ui.ListingLayout`; default `Ui.TableLayout`, a column per
model property but the key), `compact` (the layout below `compactBelow`),
`sort: { by?: { property, direction }, choosable }` (`false` fixes the order),
`show: { count }`, `rowActionsDisplay` and `press` (what pressing a record
does; left out, what `edit` does).

- Layouts: `Ui.TableLayout` (`columns`), `Ui.ListLayout`, `Ui.CardLayout`
  (`content`, `size`), `Ui.BoardLayout` (`groups`), `Ui.CalendarLayout` and
  `Ui.TimelineLayout` (`span: { start, end? }`), `Ui.TreeLayout` (`parent`),
  each with `content`, `move`.
- A table's `columns`: property names (read-only) or `Ui.TableColumn` kinds, `Ui.ValueColumn` (`value`, `to?`), `Ui.ComponentColumn` (`cell`), `Ui.FieldColumn` (`field`: a property or a field kind, no `value`). Other layouts take `fields: [...]`. Inline fields send a merge `PATCH` via `schemas.update` (object and key–value fields from a popover); files are refused.
- `groups: { property, values: all | present }` reads one list per value;
  `telo check` refuses a layout the collection cannot serve (unknown property or filter).
- `move` is a `Ui.Move` over `row` and `to`: dragging runs it.
- A `value`, a style rule's `by` or a `props` entry is a `!cel` over `row`; a
  data-dependent style is `{ by, cases, default? }`.
- A column sorts when its value is `row.<property>` and `query.sort` lists it.

**The collection contract** — what `basePath` must answer:

- `GET <basePath>?limit=&cursor=&sort=` plus `<property>=` and
  `<property>.contains|gt|gte|lt|lte|in=` (`in` repeated per value) and
  `<property>.absent=true|false`, answering `{ rows, total, next }`. `?facet=<property>` plus filters answers
  `{ values: [{ value, count }], next }`.
- `POST <basePath>` creates; `GET`, `PATCH` (merge patch; `null` clears) and
  `DELETE <basePath>/<key>` read, edit and delete one record; an `ETag` is
  sent back as `If-Match`, a 412 keeps the input.
- Errors are `application/problem+json`; a 400's `data.issues` are `{ pointer,
  keyword, params }`, at `/body/<property>` marks that field.
- Query keys `limit`, `cursor`, `sort`, `facet`, `search`, `_telo…` are reserved.

Over one SQL table `Crud.Api` speaks it; over any SELECT, a handler `Crud.Reader` does: `connection`, `collection`,
`select: !sql` (columns aliased to the model's properties) and the route's
`inputs` (`filters`, `sort`, `facet`, `limit`, `cursor`, `scope: { worker: !cel
"request.params.name" }` — equalities the route fixes; a client filter on one is a 400).

## Filter bars — `Ui.Filters`

A filter bar contains listings that obey it.

```yaml
kind: Ui.Filters
metadata: { name: taskFilters }
source: !ref tasksSource
fields:
  - { property: text, operator: contains, pinned: true }
  - { property: status, operator: in, control: options, default: [open, blocked] }
  - { property: ownerId, operator: eq, values: present }
  - { property: dueOn, operator: gte }
presets: [{ label: Blocked, values: [{ property: status, operator: in, value: [blocked] }] }]
policy: { placement: { kind: Ui.CollapsiblePlacement, show: chosen, summary: chips }, state: { key: tasks, address: true, store: { kind: Ui.LocalStore } } }
content: !ref taskList
```

- `fields` left out is one control per collection filter; `"*"` is the unlisted
  ones. A listed field is a
  `{ property, operator }` pair the collection declares, plus optional
  `pinned` (matters only where the bar folds), `control` (`auto`, `select`,
  `options`, `toggle`, `slider`, `tags`, `none`) and `default` (one value, a
  list under `in`, `true` under `absent`).
- A field over a related property offers the related records, labelled by the
  source's relation. `values: all` (default) offers every one; `present`
  only those occurring under the bar's other filters, with counts, and needs
  the property under the collection's `facets`. `options` overrides the source.
- A date filter's `default` or preset may be relative, `{ unit: day, offset: -1 }`.
- `policy` holds `apply`, `placement`, `state`, combining freely; `show`,
  `controls`, `summary` sit on the placement drawing controls, a `compact`
  placement inheriting omitted ones.
- **Placements and stores are kinds**: `Ui.AbovePlacement` (default),
  `Ui.AsidePlacement`, `Ui.CollapsiblePlacement`, `Ui.OverlayPlacement`,
  `Ui.SearchBoxPlacement`; `Ui.LocalStore`, `Ui.SessionStore`. `state` keeps
  values in the address (`address: true`), a store, or both.
- `search: { pinned?, default? }` adds a text search (sent as `search`, drawn
  first). Left out, there is one when the
  collection declares `query.search` and `fields` is omitted or holds `"*"`.
- `Ui.SearchBoxPlacement` (`placeholder?`) is one box, filters as chips; it
  takes no `show`, `controls`, `summary` or `compact`.

**Date ranges.** `Ui.DateRangePresets` is a catalogue a bar and a form share:
`items: [{ name, label, from?, to? }]`, `default?`, `initialPins?`, `weekStart?`,
`state?`. A bound is a day or `{ period: minute | hour | day | week | month | quarter | halfYear | year, offset? }`
(`from` the period's first day, `to` its last; omitted is open).

`Ui.DateRangeFilter` sends `gte`/`lte` over a `date` and `gte`/`lt` over a
`date-time`: the collection declares both pairs, and no plain `gte` / `lte` of
that property joins it. A bar
preset sets it with `{ property, value: thisMonth }`. A form's `Ui.DateRangeField`
takes `presets`, `default`, `maximumLength: { unit, count }`, `weekNumbers`, as does
`Ui.DateRangeFilter`.

## Charts and dashboards

`Ui.Chart` draws a page's rows (`title`, `model`, `rows`, `chart`) as any
`Visualization.Chart`; `to` opens the pressed row's page; a scale's `domain: {
min: !cel "query.from", max: !cel "query.to" }` keeps the asked period.

For dashboards, use `DashboardUi.DashboardPages`, or
`DashboardUi.View` on your own page, over a `Dashboards.Catalog` served by
`DashboardUi.Api`. Never hand-build one.

## Forms and where they open — `Ui.Form` and surfaces

A `Ui.Form` names a `model` (write shape) and `record: { source, key? }`,
the source it writes to and, to edit, a chain to the stored
record's key; `fields` left out is one field per enterable property. An entry is `"*"`
(the rest), a property name (control from the model) or a **field kind**: `Ui.InputField` (`control: select | options |
toggle | slider | tags`), `Ui.ChoiceField` / `Ui.PickerField` over an option
source, `Ui.DateRangeField`, `Ui.ParsedTextField` (a `valueModel` as text via
`parse` / `format`), `Ui.ObjectField` / `Ui.RepeaterField` (a record, or a list or map of records), `Ui.KeyValueField` (a key–value map). `telo check` refuses a misfit control. A value type is entered as its JSON (a duration as `5m`).

```yaml
fields: [title, { kind: Ui.PickerField, property: ownerId, options: !ref people, group: who }, { kind: Ui.DateRangeField, property: period }]
groups: [{ name: who, label: People }]
---
kind: Ui.CollectionOptions
metadata: { name: people }
model: !ref Person
value: !path "row.id"
label: !cel "row.name"
endpoint: !ref peopleEndpoint
filters: { team: !cel "values.team" }
search: { property: name, operator: contains }
```

`value` is a property the collection filters with `in`; `filters` may read
`values`. A relation property gets a picker unless you write the field.
`groups` keep fields together; `state: { key }` keeps values, shared by entries
sharing the key.

A record's screens are **pages** of the router. The edit page reads the record
in a `Ui.QueryView` and holds the form; `create` / `edit` open them:

```yaml
kind: Ui.Page # in the router's pages
metadata: { name: taskPage }
path: /tasks/{id}
children:
  - kind: Ui.QueryView
    query: { kind: Ui.Query, model: !ref Task, url: { path: "/api/tasks/{id}", pathParams: { id: !cel "params.id" } } }
    content:
      - { kind: Ui.Form, model: !ref NewTask, record: { source: !ref tasksSource, key: !cel "data.id" }, initialValues: !cel "data" }
---
kind: Ui.Listing
metadata: { name: taskTable }
source: !ref tasksSource
model: !ref Task
create: { to: { kind: Ui.OpenPage, page: !ref newTaskPage, queryParams: { status: !cel "values.status" } } }
edit: { to: { kind: Ui.OpenPage, page: !ref taskPage, pathParams: { id: !cel "row.id" }, surface: { kind: Ui.Panel, address: { name: task } } } }
```

- The create page holds the same form with `record: { source }` (no
  `key`: it `POST`s), `afterSubmit: again` and `initialValues: !cel "query"`;
  its `query: { title: { type: string }, … }` declares every property the
  model requires. `create` binds `values` (what a board column proposes, `{}`
  from the listing's button) for `queryParams`.
- `key` is held to the collection's key type and makes the form `PATCH` the
  changed properties; the form is held to the collection's `schemas.update` /
  `schemas.create` (`UI_WRITE_*`) and owns `afterSubmit` (`close`, `keep`,
  `again`) and `unsaved` (`confirm`, `discard`).
- `surface` is a **kind**: `Ui.Dialog` (default), `Ui.Drawer`, `Ui.Popover`,
  `Ui.InlineSurface`, `Ui.Panel`; `address: { name }` reopens it after a
  reload, `compact` is the overlay below `compactBelow`.
- **`ui` owns every default.** Leave a key out; never restate a default.

**Page filters**: a `Ui.Form` with `parameters: { region: region, period:
{ from: from, to: to } }` and no `record` keeps its values in the address; read
them as `form` in a `Ui.Query`, not as `query`. `Ui.EndpointOptions` offers what
a route answers (`{ choices, next }`).

## Writes — `Ui.Mutation` and its calls

`Ui.Mutation` is a write and draws nothing: `inputModel`, `outputModel?`,
`method` (`POST` default, `PUT`, `PATCH`, `DELETE`), `url` (an address over
`input`), `invalidates?`. It is reached by URL only — no `!ref`
to a handler. Give route and mutation the **same two `Telo.JsonSchema` shapes** (`inputModel`, `outputModel`).

The route answers the **mutation contract**: a 2xx with a JSON object valid
against `outputModel` (read only when a `result` tree, effect or `invalidates`
does), a problem for any failure. An `Http.Api` route's `request.schema.body`
takes the JSON Schema inline (a `!ref` there fails at boot): keep it equal to
`inputModel`.

- `url` reads `input`: `/api/tasks/{id}` with `pathParams: { id: !cel
  "input.id" }`. An input read as exactly `input.<property>` travels in the
  url, not the body. `DELETE` sends no body and must consume every input property.
- After a 2xx the url and `invalidates` targets are announced; every reader of
  exactly that path (`Ui.Query`, `Ui.Listing`, `Ui.Chat`) reads again. A
  segment may be `*` (one) or `**` (any).

A **call** runs one where placed: `Ui.MutationCall` is `{ mutation,
inputs, label, confirm?, prompt?, enabled?, onSuccess?, onFailure?, result?, failure? }` —
`rowActions` on a listing or `list`, `annotations.action`, and the `action` of a
`Ui.Button` (`inputs: {}` for a mutation taking nothing). A layout's `Ui.Move`
takes no `label` or `result`.

```yaml
rowActions:
  - mutation: !ref reject
    inputs: { id: !cel "row.id", note: !cel "prompt.note" }
    label: Reject
    prompt: { kind: Ui.Prompt, model: !ref RejectNote }
    onSuccess: [{ kind: Ui.Navigate, href: /tasks }]
```

- `inputs` binds every required input with matching types, over `row`,
  `params`, `query`, `data`, `prompt`; `inputModel` reads it as `input`.
- `confirm` asks first; `prompt` is a `Ui.Prompt { model, fields?, groups? }`, a
  dialog whose entries `inputs` reads as `prompt.<name>`. `enabled` is a rule `{ condition, message }` or a list of them: pressable while
  every condition holds, else the first failing `message` is its tooltip.
- `result:` is a node tree over `result` (typed from `outputModel`) and `input`,
  drawn where the call ran; `failure:` over `error` (`status`, `code`,
  `message`) and `input`, left out it shows code and message.
- `onSuccess` lists effects (`Ui.Navigate`, `Ui.OpenPage`, `Ui.Toast`
  `{ text, call? }` reporting an event, `Ui.Close`) over `result` and `input`; `onFailure` over `error` and `input`.

### Forms that write, and reads that follow them

A `Ui.Form` is a record editor (`record`), a mutation form or free-standing.
`onSubmit: { mutation, inputs, label?, confirm?, enabled?, result?, failure? }`
runs a write (`inputs` read `values` and the placement roots, `form` too); the form's
`onSuccess` effects follow `afterSubmit`, over `values` and `result`; its
`onFailure` over `values`, `error` on failure. `autosave:
{ mutation, inputs, debounce? }` saves as values settle and must replace (`PUT`;
a `POST` is refused); `clearAnswerOn` clears answers. `record` excludes both.

A `Ui.FileField` takes one file over a byte-stream property
(`x-telo-type: { name: Telo.Stream, of: Telo.Bytes }`) or several over an array
of them; `display: dropzone` (default `button`), `mediaTypes`, `maxBytes`, and a
drop anywhere on the window reaches it. The write is sent as
`multipart/form-data`, one part per file; decode the route's byte-stream body
with `Multipart.Decoder`. A file is never kept or autosaved, and sits only at the
input's top level.

A `Ui.Query` or `Ui.Listing` with `form: !ref f` reads the settled valid form as
`form` (`body: { period: !cel "form.period" }`).

## Reads and conditions — `Ui.Query`

Data a screen needs when it opens is a `Ui.Query` (`model`, `url` an address
over `query` and `params`, optional `query`, `reloadOn`, `reloadEvery`), drawn
by a `Ui.QueryView`. A sign-in gate is an inline query plus conditions:

```yaml
- kind: Ui.QueryView
  query:
    kind: Ui.Query
    model: !ref Auth
    query:
      signin: { type: string, enum: [denied, expired] }
    url: { path: /api/auth, queryParams: { reason: !cel "query.signin" } }
  content:
    - { kind: Ui.Value, value: !cel "data.email", visible: !cel "data.authorized" }
    - { kind: Ui.Text, text: Sign in., visible: !cel "!data.authorized" }
```

- A named query several nodes place (`query: !ref session`) is one request;
  each node draws its own trees.
- `input: { method?, model, body }` sends `body`, a map or list of `!cel` leaves
  over `query` / `params` or literals typed by `input.model` (a null drops its member), as `QUERY` (route `method: QUERY`) or `POST`.
- `visible` on the node (over `query`) holds back drawing and reading.
- `reloadEvery: 30s` (at least
  `5s`; also on `Ui.Listing`) reads on a timer, `reloadOn: [focus]` on focus,
  `[unauthorized]` on a 401 in the node's trees.
- A condition is CEL over the roots in scope, run in the browser and
  checked before the app runs: pure functions pass; hashes, `now()`, `uuidv4()`, `secrets`, `resources` and
  `request` are refused. A null or missing member is nothing; any other failure
  draws a quiet "Unavailable".
- Roots: `data` (a query's `content`), `error` (its `failure`, where `data` may be null), `query`,
  `params`, `values` (form or action fields), `row` (a `Ui.List` column), plus
  `clock` and `locale`: today is `dateIn(clock.now, locale.timeZone)`,
  never `now()`. A column whose value is not a plain chain needs a `header`.
- A field's `visible` reads `values`: a hidden field is not sent, but a required
  property still blocks submitting.
- Identity is the server's: decide delivery with `request.principal` in `when`,
  and read who is signed in through a query (`data.signedIn`).

## A chat — `Ui.Chat`, beside a list of conversations

One composite, no conversation list. A `Ui.ConversationSource` pairs a
`Conversation.Conversation` (`ai-chat`'s) with its `basePath`; `Ui.Chat` names
it plus `placeholder`, `starters`, `show`, `composer`, `buttons` and `header` (nodes over
`conversation` and `chat`'s commands `exportTranscript`, `copyTranscript`,
`stop`, `newConversation`; default a `Ui.Bar` holding export, `[]` none).

- `conversation: { parameter: conversation }` follows that query parameter
  (omitted: in memory); `invalidates: [/api/chat/conversations]` re-reads it on
  each send and turn end.
- An agent's `background` tools need no field: cards show state,
  running ones are listed with Stop, ends are answered.
- Mount `{ kind: Chat.Api, conversation: !ref … }` at the same `basePath`; import `ai-chat` as `Chat`.
- The list is a `Ui.SplitView`: `aside.actions` an entry `{ text, to, button }` (New
  conversation), `aside.content` a `Ui.Listing` over a `Ui.CollectionSource` for
  `Conversation.conversations` (`basePath: /api/chat/conversations`, `model:
  !ref Conversation.ConversationSummary`), `delete: true`, rows linking with
  `queryParams: { conversation: !cel "row.id" }`, rename / archive as `PATCH`
  row actions; the chat is `content`, `fill: true`.

## An admin screen over one table — `crud` and `crud-ui`

`crud` and `crud-ui` give both halves over one SQL table.

- `Crud.Collection` is a `DataModel.Collection` (with `relations` and
  `query.facets`) over a `table`, an `Sql.Table` whose primary key is `id`,
  holding `model` and `schemas: { list, create, update }`, all required: `model`
  and `list` declare a required `id`; `create` and `update` leave it out. A
  relation contradicting the table's foreign key is refused before the app runs.
- `Crud.Api` mounts list / read / create / patch / replace / delete over
  `collection:`.
- `CrudUi.CollectionSource` is a `Ui.CollectionSource` over a `Crud.Collection`
  (`collection`, `basePath`, `relations`).
- `CrudUi.Admin` is the whole screen (filter bar, sortable paged listing,
  create and edit presses, confirmed delete) from `source` and optional
  `filters` (`fields`, `search`, `presets`, `policy`),
  `create` and `edit` (presses to your pages; no form is generated), `press`,
  `paging`, `layout` and `compact`.

```yaml
kind: Crud.Collection
metadata: { name: tasks }
table: !ref tasksTable
model: !ref Task
schemas: { list: !ref Task, create: !ref NewTask, update: !ref NewTask }
query: { filters: [{ property: text, operator: contains }, { property: status, operator: in }], sort: [{ property: dueOn }] }
---
kind: CrudUi.CollectionSource
metadata: { name: tasksSource }
collection: !ref tasks
basePath: /api/tasks
---
kind: Crud.Api
metadata: { name: tasksApi }
connection: !ref db
singular: task
plural: tasks
collection: !ref tasks
```

Place it as a page child: `{ kind: CrudUi.Admin, source: !ref tasksSource }`.

**Hand-build instead** (a `Ui.Filters` holding a `Ui.Listing` over the `list`
shape, plus the pages) for columns, row styles or row actions.

## Themes, styling and custom components

Change the look in this order; stop at the first that works.

1. **The element's own key**: `size` (`xs sm md lg xl`; on a button display,
   `badge`, `menu`, `tabs`, `list`, `markdown`, `Ui.Form`, `Ui.Prompt`,
   `Ui.Filters`, `Ui.Listing`, `Ui.Chat`, a navigation pane), `width`, `side`,
   `frame`. A composite's `size` covers what it draws itself, not its nodes.
2. **`defaults`** on the App, the same key for every element of a kind:
   `defaults: { size: sm }` is a compact screen, `defaults: { elements: {
   dialog: { size: lg } } }` bigger dialogs. Top-level `size` is the control
   step; `elements` holds one entry per element (`button`, `listing`, `dialog`,
   `page`, …). Checked before boot, kept across themes. Never size one
   kind of element by token or CSS.
3. **`tokens`**: what a step, colour or corner measures for the brand
   (`control-height.md`, `color.accent`, `radius.md`, `font-size.*`,
   `width.page`, …). `width.sm|md|lg`: what a `size` of a surface or aside measures.
4. **A stylesheet**, only for what no key or token expresses, against
   parts and tokens, never literal lengths or colours.

- **Theme and brand are two keys.** `theme:` is one `UiReact.Theme`: `!ref UiReact.defaultTheme`, another module's
  theme, or `{ kind: UiReact.Theme, stylesheets: [!module-path ./look.css] }`.
  `tokens:` is the brand over it: a `Ui.DesignTokens`, or a list of `{ tokens, when? }`.
- **Control sets.** A theme's `controls` lists `UiReact.Controls` sets, each
  declared by the library shipping its browser entry; no two implement one
  control. Layer controls (selects, menus,
  dialogs, …) are replaced only as one unit. `ui-react-radix` exports `theme`.
- **Stylesheets.** Everything drawn carries `data-telo-part`; a stylesheet passes `CheckTheme`.
- **Custom components.** A library publishes a React component of a browser
  entry (`abi: ui_react-1`) as a `Ui.ComponentExport` (`entry`, `export`, a
  `props` shape), placed by `Ui.Component`
  (`component: !ref <Alias>.<export>`, `props` over the roots bound there, as `row`
  in a cell). A prop declared
  `$ref: telo://Ui/RequestTarget` takes `{ path, pathParams }`, received
  resolved. The entry leaves only `react`, `react/jsx-runtime`, `react-dom` and
  `@telorun/ui-react` `external`; its `useHost()` has `location`, `navigate`,
  `href`, `fetch`, `draw(nodes)`, `notifyChanged`, `onChanged`, `toast`,
  `holdUnsaved(discard?)` (leaving asks; its result ends it).
- **Your own listing layout**: a `ui_react_layouts-2` component drawn by
  `Ui.ComponentLayout`.

## A desktop app

A second `Telo.Application` runs the deployable one with `App.Instance`, needs `Telo.DesktopHost` and opens a `Desktop.Window` per screen.

## Testing a screen

Run the app with `App.Instance` in a `Telo.Sequence`'s `with:` and request:

- `<mount>/_telo/ui/app` is the application document;
  `<mount>/_telo/ui/layout?id=<id>` (an id from a page's `layouts`) a layout's `header`, `aside`, `footer`;
  `<mount>/_telo/ui/page?path=<page path>` one page's document, its `children`
  the resolved nodes (`listing`, `form`, `filters`, …, or `error` with a `code`).
- Assert node kinds, a listing's layout and `rowActions`; call the routes as the
  page would, a 400 too. Supply `ports: { http: 0 }`; a step reads
  `resources.<instance>.status.ports.http`.

## Before you finish

- `telo check` is clean.

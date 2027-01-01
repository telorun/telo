# CrudUi.Admin

An admin screen over a CRUD collection from one declaration: a filter bar, a
sortable paged listing, create and edit buttons that open pages you declare, and,
where `delete` asks for it, a confirmed delete on every record.

| Field | | |
| --- | --- | --- |
| `source` | required | a `CrudUi.CollectionSource`: the [`Crud.Collection`](https://hub.telo.run/module/oci/ghcr.io/telorun/crud/), the `basePath` its [`Crud.Api`](https://hub.telo.run/module/oci/ghcr.io/telorun/crud/) is served at, and the `relations` showing each related record |
| `filters` | optional | the filter bar's [`fields`, `search`, `presets` and `policy`](https://hub.telo.run/module/oci/ghcr.io/telorun/ui/), each as on `Ui.Filters` |
| `create` | optional | the create button — a [press](https://hub.telo.run/module/oci/ghcr.io/telorun/ui/): `to`, usually an opened page of a new record, and `label` (defaults to `create`); over `values`, the property values a layout's create gesture proposes |
| `edit` | optional | the edit button of each record — a press: `to`, usually an opened page of that record over `row`, and `label` (defaults to `edit`) |
| `delete` | optional | whether each record offers a [confirmed delete](#delete): `true`, or `{ onSuccess?, onFailure? }`; omitted, none |
| `size` | optional | the control step (`xs` to `xl`) of the listing and its filter bar, a `Ui.Size`; omitted, the application's |
| `paging` | optional | how further pages are reached: `pages`, `more` or `scroll` ([the listing](https://hub.telo.run/module/oci/ghcr.io/telorun/ui/)) |
| `layout` | optional | how the records are drawn — a [listing layout](https://hub.telo.run/module/oci/ghcr.io/telorun/ui/): a table, a list, cards, a board, a calendar, a timeline, a tree or a component |
| `compact` | optional | the layout drawn below the application's breakpoint |
| `press` | optional | what pressing a record does — a [press](https://hub.telo.run/module/oci/ghcr.io/telorun/ui/): `to`, where it goes, and `label`, its name, both over `row` |

## The source

`CrudUi.CollectionSource` is a `Ui.CollectionSource` whose collection is a
`Crud.Collection`, so the admin reads each operation's shape from it: the list
shape for the listing and the record shape for the filter bar; the create and
update shapes are the ones your pages' forms are checked against. It is accepted wherever a `Ui.CollectionSource`
is, so the same source serves a hand-written listing, filter bar or form.

A `basePath` may also be a path template over the page's variables, or a
collection endpoint declared once; a page variable it reads must be declared by
the page placing the admin, or `telo check` reports it.

Give `basePath` the path the `Crud.Api` is served at under the application's
mount. With the application at `/admin`, `basePath: /api/tasks` reads
`/admin/api/tasks`.

```yaml
kind: Crud.Api
metadata: { name: tasksApi }
connection: !ref db
singular: task
plural: tasks
collection: !ref tasks
---
kind: CrudUi.CollectionSource
metadata: { name: tasksSource }
collection: !ref tasks
basePath: /api/tasks
---
kind: UiReact.App
metadata: { name: admin }
title: Tasks
theme: !ref UiReact.defaultTheme
router:
  kind: Ui.PageRouter
  pages:
    - kind: Ui.Page
      path: /
      title: Tasks
      children:
        - { kind: Ui.Text, text: Tasks, style: title }
        - { kind: CrudUi.Admin, source: !ref tasksSource }
---
kind: Http.Server
metadata: { name: server }
listen:
  port: !cel "ports.http"
mounts:
  - { path: /admin/api/tasks, mount: !ref tasksApi }
  - { path: /admin, mount: !ref admin }
```

## Filters

With no `filters.fields`, the bar draws one control per filter the collection
accepts. To draw one of them differently and keep the rest derived, list it
beside `"*"`, which stands for every filter no other entry covers:

```yaml
kind: CrudUi.Admin
metadata: { name: taskScreen }
source: !ref tasksSource
filters:
  fields:
    - { kind: Ui.DateRangeFilter, property: dueOn }
    - "*"
```

The date range covers the `gte` and `lte` filters of `dueOn`, so they are not
drawn a second time, and a filter added to the collection later still appears.
A list without `"*"` draws only what it names.

## Related records

A property the collection relates to another collection (`posts.authorId` →
authors) is shown through the source's `relations`, and nothing else is
restated:

```yaml
kind: CrudUi.CollectionSource
metadata: { name: postsSource }
collection: !ref posts
basePath: /api/posts
relations:
  authorId:
    endpoint: { kind: Ui.CollectionEndpoint, collection: !ref authors, basePath: /api/authors }
    label: !cel "row.name"
    search: { property: name, operator: contains }
---
kind: CrudUi.Admin
metadata: { name: postsAdmin }
source: !ref postsSource
```

The listing's author column shows the author's name, the filter bar's author
filter offers authors by name, both read from the endpoint. Every other screen
over `postsSource` shows the same. Whether the filter offers every author
or only those present with their counts is the bar's `values` setting, which
needs an eject.

An application written with `relations` on the admin loads: `telo migrate` moves
them onto an inline `source` holding the admin's collection and address.

## Presentation

The optional keys say how the screen behaves and how the records are drawn,
not what they are:

```yaml
kind: CrudUi.Admin
metadata: { name: taskScreen }
source: !ref tasksSource
filters:
  policy:
    placement: { kind: Ui.AbovePlacement, show: chosen, summary: chips }
    state: { key: tasks, address: true, store: { kind: Ui.LocalStore } }
create:
  to: { kind: Ui.OpenPage, page: !ref newTaskPage, surface: { kind: Ui.Drawer, side: end } }
edit:
  to:
    kind: Ui.OpenPage
    page: !ref taskPage
    pathParams: { id: !cel "row.id" }
    surface: { kind: Ui.Panel, address: { name: task } }
delete: true
paging: more
layout:
  kind: Ui.TableLayout
  columns:
    - text
    - { kind: Ui.ValueColumn, header: Due, value: !cel "row.dueOn" }
compact:
  kind: Ui.CardLayout
  size: sm
  content: { kind: Ui.Value, value: !cel "row.text" }
```

- `filters` is handed to the bar key by key, as written: `fields`, `search`,
  `presets` and `policy`. `show`, `controls` and `summary` are written on
  `policy.placement`. See [Filters](#filters).
- An application written with `filters.placement`, `filters.apply` or
  `filters.state` loads: `telo migrate` moves them under `filters.policy`.
- `create` and `edit` are presses handed to the listing whole: the create
  button and each record's edit button open the pages they name, in the surface
  they name. See [Create and edit pages](#create-and-edit-pages).
- `size` is handed to the listing and to the filter bar as written, so both draw at the same step; omitted, the application's `defaults` decide.
- `delete` is handed to the listing as written; see [Delete](#delete).
- `paging`, `layout` and `compact` are handed to the listing as written. A
  layout's `row` is one record of the collection's list shape, so a column or a
  card reads only what the list returns.
- A layout's [inline fields](https://hub.telo.run/module/oci/ghcr.io/telorun/ui/) —
  a table column `{ kind: Ui.FieldColumn, field: <property> }`, or `fields` on
  any other layout that takes them — are forwarded with it and judged against
  the collection's `schemas.update`. An entry editing a property that shape
  does not declare, or through a control its property cannot be entered with,
  is reported by `telo check` at the entry — in the admin for a layout written
  there, in the layout for one it references — naming the listing that calls
  it, and refused again when the listing is first read
  (`ERR_UI_WRITE_SHAPE_MISMATCH`). The admin declares nothing for them.
- A board's `move` names an operation the application declares itself — a
  `Ui.Mutation` over a route of its own — since the collection's API serves no
  move route.

A surface, a placement, a store, a layout and a destination are resources of
the `ui` module, chosen by `kind:` and written inline or as a `!ref`; import
`ui` to name one.

**The defaults are the `ui` side's.** `CrudUi.Admin` declares none and passes
each key on as written (`paging` restating only the listing's three values, so
an editor offers them), so a key left out means exactly what leaving it out of
a `Ui.Listing` or a `Ui.Filters` means — a table with one column per list
property but the key, paged with a pager,
and a bar above the listing that shows every filter and keeps its state in
memory. Without `create` the listing draws no create button, without `edit`
no edit button, and without `delete` no delete. A misspelled key, a value outside a set, a resource of the wrong kind
and a layout the collection cannot read — a board grouped by a property it does
not filter by equality — are reported by `telo check` at the `CrudUi.Admin`
that wrote them.

`CrudUi.Admin` is a composite of the `ui` module's vocabulary, so it is placed
like any other and drawn by whichever renderer the application mounts. This
module depends on no renderer.

## Create and edit pages

`CrudUi.Admin` generates no forms: a composite cannot add routes to an
application. A record's create and edit screens are `Ui.Page`s you declare,
each holding a `Ui.Form` whose `record` names the collection; `create` and
`edit` are the presses that open them. The form's `record.source` is the
same source, `record.key` makes it send
`PATCH <basePath>/<key>` instead of `POST <basePath>`, and the form is checked
against the collection's `schemas.create` / `schemas.update`:

```yaml
kind: Ui.Page
metadata: { name: newTaskPage }
path: /tasks/new
title: New task
query: { text: { type: string } }
children:
  - { kind: Ui.Text, text: New task, style: title }
  - kind: Ui.Form
    model: !ref Task
    record: { source: !ref tasksSource }
    initialValues: !cel "query"
    afterSubmit: again
---
kind: Ui.Page
metadata: { name: taskPage }
path: /tasks/{id}
title: Task
children:
  - { kind: Ui.Text, text: Task, style: title }
  - kind: Ui.QueryView
    query:
      kind: Ui.Query
      model: !ref TaskRecord
      url: { path: "/api/tasks/{id}", pathParams: { id: !cel "params.id" } }
    content:
      - kind: Ui.Form
        model: !ref Task
        record: { source: !ref tasksSource, key: !cel "data.id" }
        initialValues: !cel "data"
---
kind: CrudUi.Admin
metadata: { name: taskScreen }
source: !ref tasksSource
create:
  to:
    kind: Ui.OpenPage
    page: !ref newTaskPage
    queryParams: { text: !cel "values.text" }
edit:
  to: { kind: Ui.OpenPage, page: !ref taskPage, pathParams: { id: !cel "row.id" } }
```

The application's router holds both pages, in its `pages` or by reference. `create` is over `values`, the
property values a layout's create gesture proposes — a board column's create
proposes that column's value — typed as the list shape with every member
optional, `{}` from the listing's own button; `edit` is over `row`, one record
of the list shape. A destination or label naming a property the list does not
return is reported by `telo check` at the admin. The same pages open from
anywhere that goes somewhere, and are full pages at their own addresses.

## Delete

`delete: true` puts a delete on every record. It asks first and sends
`DELETE <basePath>/<id>`. Written as `{ onSuccess?, onFailure? }`, it also runs
those effects once the delete answers, over `row`, one record of the list shape,
`query` and `params`; `onFailure` reads `error` too.

```yaml
kind: CrudUi.Admin
metadata: { name: taskScreen }
source: !ref tasksSource
delete:
  onSuccess:
    - kind: Ui.Toast
      text: { text: "Deleted {$text}", values: { text: !cel "row.text" } }
```

It is handed to the listing as written
([delete](https://hub.telo.run/module/oci/ghcr.io/telorun/ui/)). Omitted, the
screen offers none, as an omitted `create` or `edit` offers none.

## Opening a record

Without `press`, pressing a record does what `edit` says. `press` says what
pressing it does instead — here, the task's own page opened over the list in a
dialog — and the record's edit button stays:

```yaml
kind: CrudUi.Admin
metadata: { name: taskScreen }
source: !ref tasksSource
edit:
  to: { kind: Ui.OpenPage, page: !ref taskPage, pathParams: { id: !cel "row.id" } }
press:
  to: { kind: Ui.OpenPage, page: !ref taskPage, pathParams: { id: !cel "row.id" } }
  label: { text: "Open {$text}", values: { text: !cel "row.text" } }
```

`press` is handed to the listing whole. Its `row` is one record of the
collection's list shape, as a layout's is. `label` is the press's accessible
name; include the text the record shows.

## What it does

- The listing's columns come from the collection's `list` shape, one per
  property, so a property added to it appears with no edit here. `id`
  identifies a record and is not shown.
- The filter bar shows one control per entry of the collection's
  `query.filters`, in that order and with that operator, drawn from the
  collection's `model`, preceded by a search over the properties its
  `query.search` lists, when it declares one. A column sorts where `query.sort` lists its property.
  So the screen offers exactly the queries the API accepts.
- Create, from your create page's form, sends `POST <basePath>`.
- Edit, from your edit page's form, which a `Ui.QueryView` filled from
  `GET <basePath>/<id>`, sends `PATCH <basePath>/<id>`: the merge patch of the
  properties the person changed, an emptied field as `null`. A column of
  `update` the form does not show is left as it is. The `ETag` the read carried goes back as
  `If-Match`, so when someone else saved the record first the save answers
  `412`, the form keeps what was typed and reads the record again, and
  pressing save again sends it against the current record.
- Delete, offered with `delete`, asks first and sends `DELETE <basePath>/<id>`, carrying as `If-Match`
  the `ETag` of the record's latest read or write while a node reading it is
  shown (otherwise without a precondition), and reloads; a
  record changed since that read answers `412`, the dialog says so and the
  listing reads again.

The list route's query and answers are in
[the list route](https://hub.telo.run/module/oci/ghcr.io/telorun/crud/).

## What it expands into

`CrudUi.Admin` holds nothing that cannot be written by hand. For the
declaration under [Presentation](#presentation), over a collection whose
`model` is `TaskRecord` and whose `list` is `TaskRow`, it is exactly:

```yaml
kind: Ui.Listing
metadata: { name: taskListing }
source: !ref tasksSource
model: !ref TaskRow
paging: more
create:
  to: { kind: Ui.OpenPage, page: !ref newTaskPage, surface: { kind: Ui.Drawer, side: end } }
edit:
  to:
    kind: Ui.OpenPage
    page: !ref taskPage
    pathParams: { id: !cel "row.id" }
    surface: { kind: Ui.Panel, address: { name: task } }
delete: true
layout:
  kind: Ui.TableLayout
  columns:
    - text
    - { kind: Ui.ValueColumn, header: Due, value: !cel "row.dueOn" }
compact:
  kind: Ui.CardLayout
  size: sm
  content: { kind: Ui.Value, value: !cel "row.text" }
---
kind: Ui.Filters
metadata: { name: taskFilters }
source: !ref tasksSource
policy:
  placement: { kind: Ui.AbovePlacement, show: chosen, summary: chips }
  state: { key: tasks, address: true, store: { kind: Ui.LocalStore } }
content: !ref taskListing
```

placed as `!ref taskFilters`. The source is handed to both as written; the listing holds `create` and `edit` as written; the bar holds what `filters`
writes; both hold `size` when it is written; the listing holds `delete`, `paging`, `layout`, `compact` and `press` when they
are written. The pages are yours either way. The two produce the same page, node for node — every member is on the
wire either way, a default where nothing was written. The listing's `model` is
the `list` shape and the bar reads the collection's `model`, so the bar can
filter by a property no column shows.

## Ejecting

What the bar draws and how it behaves, where the pages open and how the records
are drawn need no eject — those are the keys above. When the screen needs
something `CrudUi.Admin` has no field for — a row style, a page size, fixed
filters, row actions, an empty state — replace it with the listing above and
edit that. Import `ui` under an alias
(`Ui`) to write the kinds, and change the page's node from the `CrudUi.Admin` to
`!ref taskFilters`. Nothing else moves: the routes,
the collection, the source and the renderer are the same.

## Renaming a property

The generated screen follows the collection's shapes, so a rename needs no edit
here. A place the application names the old property itself — a column of a
layout written at the admin (`row.text`), a hand-written column, a filter field
— is reported by `telo check`, each once.

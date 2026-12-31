# Listing layouts

A listing's `layout` (and its `compact`) names how its records are drawn: a
kind under the abstract `Ui.ListingLayout`. A layout declares only its own
drawing and read keys — a key foreign to it is `SCHEMA_VIOLATION` — while
everything else — what is read, paging, the viewer's sort, labels of related
records, create and edit, row actions, delete — is [the listing's](listing.md), so it is
declared once whatever the layout.

```yaml
kind: Ui.Listing
metadata: { name: tasks }
source: !ref tasksSource
model: !ref Task
layout:
  kind: Ui.BoardLayout
  groups: { property: status }
compact: { kind: Ui.CardLayout }
```

| Kind | Keys | Reads |
| --- | --- | --- |
| [`Ui.TableLayout`](#uitablelayout) | `columns` | pages |
| [`Ui.ListLayout`](#uilistlayout) | `content`, `fields` | pages |
| [`Ui.CardLayout`](#uicardlayout) | `content`, `size`, `fields` | pages |
| [`Ui.BoardLayout`](#uiboardlayout) | `groups` (required), `content`, `move`, `fields` | one per group |
| [`Ui.CalendarLayout`](#uicalendarlayout) | `span` (required), `period`, `content`, `move`, `fields` | per shown period |
| [`Ui.TimelineLayout`](#uitimelinelayout) | `span` (required), `groups`, `scale`, `content`, `move`, `fields` | per shown period, per lane |
| [`Ui.TreeLayout`](#uitreelayout) | `parent` (required), `content`, `move`, `fields` | roots, then children on expand |
| [`Ui.ComponentLayout`](#uicomponentlayout) | `component` (required), `props`, `groups`, `span`, `parent`, `move` | as its keys say |

- Every layout draws the listing's [record press](listing.md#pressing-a-record)
  across the whole record — a list item, a card, a board card, a calendar or
  timeline event, a tree item — except `Ui.TableLayout`, which draws it across
  [the row's first cell](#uitablelayout).
- A **gallery** is `Ui.CardLayout` with a `Ui.Image` in its `content`; a
  **feed** is `Ui.ListLayout`; **master/detail** is any layout with an `edit`
  press opening its page in a [`Ui.Panel`](surfaces.md), the record opening beside the list.
- **A map and a chart are not built-ins.** A map needs a geographic value type
  and a `within` operator; until then a module ships one through
  `Ui.ComponentLayout` over paged reads. A chart shows totals, not records, so
  it is no listing layout.

## `Ui.ListingLayout`

An abstract `Telo.Component`, the seam a field kind uses: the listing calls its
layout with `{ model, collection, relations }` — its row model; its
collection's record shape, key, accepted query, the bodies its writes accept
(`schemas: { create?, update? }`), identity and the target of each
relation it declares; and the related records it labels — and the layout
answers `{ problems, spec?, assets }` (`Ui.ListingLayoutAnswer`): `spec` exactly
when `problems` is empty, plus the files a browser loads for it. The listing
raises `ERR_<code>` for the first problem. Statically, a layout's fit to the
listing using it is a referrer rule on that listing, so `telo check` reports
what the call refuses — and a layout kind from another module is checked with
no change to `ui`.

Both `layout` and `compact` bind `row` (typed from the listing's `model`),
`query` and the page's [`params`](page.md#params) for the layout's delegated values; a layout kind types its own bindings from
them with `x-telo-context-from-referrer`. A layout kind carries no `compact` of
its own, so a compact layout cannot be nested.

The listing's `layout` and `compact` slots declare what they pass
(`x-telo-ref.passes`: `model`, `collection` and `relations`, read from the
listing's `model` and its source), so a layout's referrer rules over
`resolveInputs: [/model, /collection]` judge it against each listing that calls
it, and a layout's own `inputType` types them.

## Shared keys

- **`content`** — one [node](nodes.md) tree drawn per record, over `row`,
  `query` and `params`; the same key on every layout drawing records with it. Omitted, a
  stack of the record's values, one value per model property but the
  collection's key, in declaration order. A `Ui.Value` over `row.<property>`
  where the source presents that property's relation shows the related
  record's label.
- **`groups`** — a `Ui.Grouping`, `{ property, values }`: one read per value of
  `property`, each adding `<property>=<value>`. `values` is `all` (the default)
  — the property's `enum`, `null` aside, or a boolean's two, else the related
  records of the relation the source presents for it, paged from its
  endpoint — or `present`, the values the facet request answers under the
  listing's and the bar's filters, each with its count. A group's count is its
  read's `total`; the facet request is needed only for `present`.
- **`span`** — a `Ui.Span`, `{ start, end? }`: the `date` or `date-time`
  properties a record starts and ends at, both of one format. Each read adds
  the shown period's bounds — without `end`, `<start>.gte` and `<start>.lte`
  (the records starting in it); with `end`, the overlap pair `<start>.lte` and
  `<end>.gte` (the records overlapping it).
- **`parent`** — the property holding the key of a record's parent, a relation
  of the collection to itself. The roots are read with `<parent>.absent=true`,
  an expanded record's children with `<parent>=<key>`.
- **`move`** — a [`Ui.Move`](mutation.md#uimove) over `row`, the record
  as read, and `to`, the record as the gesture leaves it (typed from `row`).
- **`fields`** — a list of [inline fields](#editing-in-place), a
  [`Ui.InlineEdit`](#editing-in-place) each, on every layout drawing records
  with a node tree.

`groups.property`, `span.start` / `end` and `parent` are property names, as a
collection's `query.filters[].property` is, because they are sent on the wire.

## Moving a record

Dragging a card to another column, rescheduling an event, moving a bar and
reparenting a tree item are one gesture: the layout's `move`. The gesture fills
`to` — the record with the column's value, the new dates, the new parent — and
runs the mutation with the inputs written over `row` and `to`:

```yaml
layout:
  kind: Ui.BoardLayout
  groups: { property: status }
  move:
    mutation: !ref setTaskStatus
    inputs:
      id: !cel "row.id"
      status: !cel "to.status"
    failure: { kind: Ui.Text, text: Not moved. }
```

- It is never a replace through the edit page's form, which would lose one of two
  concurrent moves.
- A `Ui.Move` is a call without a button: it has no `label` — the "Move to" menu
  names the target — and no `result`, since the success is the record in its new
  place; a `label` or `result` there is `SCHEMA_VIOLATION`. `confirm`, `prompt`,
  `enabled` and `onSuccess` work as on a [call](mutation.md#calls), and its
  `failure` is drawn on the record.
- `inputs` is checked as a call site of the mutation, as a row action's is:
  `CONTRACT_INPUTS_MISMATCH`, `CEL_UNKNOWN_FIELD`, `CEL_TYPE_ERROR` and
  `ACCESSOR_NOT_PLAIN_CHAIN` at `telo check`, and
  `ERR_UI_MUTATION_CALL_INPUTS_INVALID` when the listing is first read.
- A 2xx answer is a change to the collection: every listing over its source's
  `basePath` [reloads](listing.md#reloading).
- Every move has a keyboard path: each record's "Move to" menu (the renderer's
  `moveTo` text), drawn with `Menu`, offering the places the gesture could
  drop it. Drag and drop is composition; there is no control of its own.
- Order within a column is the listing's sort. There is no manual rank.

## Editing in place

A property is edited where it is shown, with no visit to the record's edit
page: a table column `{ kind: Ui.FieldColumn, field: blocked }` is a checkbox in every row, and a
layout whose record is a node tree takes `fields: [blocked, assigneeEmail]`.
An entry is a `Ui.InlineEdit`:

- a **property name**, which is exactly `{ kind: Ui.InputField, property: <name> }`
  — edited with the control the property's schema calls for, or with a picker
  of the related records where the listing's source presents the property's
  relation, as on a [form](form.md);
- a **field kind**: any [`Ui.Field`](field-kinds.md), such as a select over an
  option source, a picker of related records or a field of another module.

```yaml
layout:
  kind: Ui.CardLayout
  content: { kind: Ui.Value, value: !cel "row.title" }
  fields:
    - blocked
    - { kind: Ui.PickerField, property: assigneeEmail, options: !ref teamOptions }
```

An inline field writes through the collection's `schemas.update`, so a field
kind is called with that shape as its `model` — its label, control and fit come
from what the write accepts — and a property the update shape omits, types
differently or types as a file (a merge patch cannot carry one) is refused.
Every other field kind is drawn inline: one whose spec a single control draws
sits in the cell, and an object, union or key-value field is a button showing the
property's value as [every value is drawn as text](listing.md#nested-values-in-a-cell)
(`Street: Main 1, City: Oslo`; its accessible name is the field's label then
that text, and an empty value shows the label alone) that opens the field in a
popover, drawn as a form draws it. The control is typed, and its value held, by
the update shape's property, not the listing's `model`, which stays the shape of
the record `visible` reads. The popover
sends when it closes holding a changed value its model accepts, a value the model
refuses keeps it open with the issues drawn, and Escape closes it sending
nothing. The write is the nested merge patch of the property, a removed member or
map entry as `null` (`{ "address": { "city": "Bergen" } }`,
`{ "labels": { "b": null } }`). Two inline fields editing one
property are not a conflict: each writes it and both show the record's value. A field's `visible` reads the record as `values`, typed
by the listing's `model` (`values.nope` is `CEL_UNKNOWN_FIELD`); where it does
not hold, a table cell draws the value as text and a record's inline fields
leave the field out. Inline controls never sit inside a record's `content`
tree: `content` is drawn in trees no listing owns, where an edit would have no
collection to write to, so a layout draws its `fields` beside the record's row
actions instead. `Ui.ComponentLayout` takes none.

A layout of another module draws inline fields by taking `fields` as
`Ui.InlineEdit` — `items: { $ref: "telo://Ui/InlineEdit" }`, naming the listing's
row as `values` for their `visible` — and stating the four rules below once,
each a rule over `resolveInputs: [/model, /collection]` (the first three, with
no `referrer:`) or a resource rule (the last), with `in: /fields`. Its
`inputType` must declare `collection.schemas.update`, which the field slot
reads.

## `Ui.TableLayout`

Records as a data grid.

| Field | | |
| --- | --- | --- |
| `columns` | derived | the columns, left to right; omitted, one per model property but the collection's key, in declaration order |

A column is a property name or a kind under `Ui.TableColumn`, which takes the
`header` and `style` every column has. A property name is exactly
`{ kind: Ui.ValueColumn, value: !cel "row.<name>" }`. A key another column kind
declares is `SCHEMA_VIOLATION` (`value` on a field column, `field` on a value
column):

```yaml
columns:
  - title                        # a property name: a read-only value column
  - kind: Ui.ValueColumn
    header: Task                 # optional
    value: !cel "row.text"       # an expression over the record, or a fixed value; without a `header` a plain chain takes its member's title, anything else is blank and not sortable
    to:                          # optional: the cell links to a destination
      kind: Ui.Navigate
      href: { path: "/tasks/{id}", pathParams: { id: !cel "row.id" }, queryParams: { project: !cel "query.project" } }
    style:                       # optional style rule for the cell
      by: !cel "row.priority"
      cases: { "1": danger }
  - kind: Ui.ComponentColumn
    header: State
    cell:                        # a Ui.Component drawn in the cell
      kind: Ui.Component
      component: !ref Badges.statusPill
      props: { done: !cel "row.isDone", project: !cel "query.project" }
  - { kind: Ui.FieldColumn, header: Blocked?, field: blocked }  # a property edited in place: a checkbox
  - kind: Ui.FieldColumn
    field: { kind: Ui.InputField, property: priority, control: slider, visible: !cel "values.status != 'done'" }
```

The table calls each column kind with the `{ model, collection, relations }`
it was called with, and the column answers its spec or why it cannot. A column
kind of another module extends `Ui.TableColumn`, answers one of the three
column specs and is placed in `columns` with no change to `ui`.

`row` is typed from the listing's `model`, so a property the model does not
declare is `CEL_UNKNOWN_FIELD` at `telo check`, and a property name in
`columns` it does not declare is `UI_LAYOUT_PROPERTY_UNKNOWN`. A value, a
`to`, a style rule and a cell component's `props` may read the `query` the
listing declares and the page's [`params`](page.md#params) too. A value column's `to`
is a [destination](presses.md) drawing the value as the text of a link. A field
column has no `value`: its header, sort and read-only text all come from the
property it edits, so it cannot show one property and edit another. The text
drawn where its `visible` does not hold is the option's label for an
option-source field, and otherwise what a value column presents for
`row.<property>`. An object, a map or a list is drawn as a
[summary of its parts](listing.md#nested-values-in-a-cell), and a
`Ui.ValueColumn` over `row.<property>.<member>` shows one member in full.

Whether written or derived, a value column takes everything else from the
property its value names:

- **Header** — the property's `title`, else its name, unless `header` is given.
- **Sorting** — a column is sortable exactly when its value is `row.<property>`
  and the collection's `query.sort` lists that property.
- **Related record** — a column whose value is `row.<property>`, where the
  source presents that property's relation, shows the related record's
  label, linked where the relation gives `to`.
- **Presentation** — from the property's `type` and `format`: a boolean as Yes
  or No, a `format: date` string as a date, and so on. A `format: uri` or
  `uri-reference` string is a link, where its value is an address
  [a `Ui.Navigate`'s `href` may hold](nodes.md#addresses); a value that is not is
  shown as plain text. A link to a page of the application moves within it;
  any other opens beside it.

So a hand-written `{ kind: Ui.ValueColumn, value: !cel "row.dueOn" }`, the
name `dueOn` and the derived column for `dueOn` are the same column.

**The first column carries the record press.** Where the listing has a
[`press`](listing.md#pressing-a-record), a table draws it across each row's
first cell rather than the whole row, so the record is named by the column the
author put first and every other cell's text stays selectable; the row keeps
`data-selected`. Put the column naming the record first.

### Members behind a reference

A column over a nested member (`row.owner.site`) takes its header and its
presentation from that member however the model reaches it. Every node on the
way, and the member itself, is read as the shape it names: a named shape
(`!ref File`), a pointer into the model's own definitions
(`$ref: "#/$defs/File"`, resolved in the shape it is written in), or a shape
reached through another, as deep as the references go. A keyword written
beside a reference — a `title` on the member — wins over the same keyword of
the shape it names. A union or an `allOf` on the way is not read, and the
column then shows the member's name and plain text.

A reference on the way to a column's member that names nothing, or leads back
to itself, is `ERR_REF_UNRESOLVED` when the listing is first read, naming the
layout and the place in `model`. `telo check` does not report it.

## `Ui.ListLayout`

Records one under another, each drawn with `content` — a feed.

A record is one line: its content takes the room and the record's actions (buttons, or the menu button) sit at its end, centred on the content. Its own link is not underlined until hovered, and the row is filled on hover and while it is the current one.

| Field | | |
| --- | --- | --- |
| `content` | derived | the node drawn per record |
| `fields` | none | the [inline fields](#editing-in-place) drawn beside the record's actions |
| `frame` | `framed` | the application's [defaults](defaults.md) decide when omitted. `framed` draws the list as a bordered, rounded panel on the surface background; `flush` draws no border, radius or background, the records separated by dividers alone, for a list that sits against an edge — a sidebar's |

## `Ui.CardLayout`

Records as a grid of cards, each drawn with `content`. A gallery is a card
layout whose content holds a `Ui.Image`. A renderer styles each record as the
`card-item` part; `card` is the [`Ui.Card`](nodes.md#cards) element, a section
of a screen. A listing that is a direct child of a `Ui.Card` draws no frame
around its table or list, the card's being the one panel.

| Field | | |
| --- | --- | --- |
| `content` | derived | the node drawn per record |
| `fields` | none | the [inline fields](#editing-in-place) drawn beside the card's actions |
| `size` | `md` | how wide a card is: `sm`, `md` or `lg`, its tracks a proportion of the [`width.<step>` token](design-tokens.md#the-width-scale); the application's [defaults](defaults.md) decide when omitted |

## `Ui.BoardLayout`

A kanban board: a column per group, each read and paged on its own — a column
always loads more, whatever the listing's `paging` says, since a pager means
nothing there.

| Field | | |
| --- | --- | --- |
| `groups` | required | the [grouping](#shared-keys) records are drawn in columns by |
| `content` | derived | the node drawn per card |
| `move` | none | the operation moving a card to another column |
| `fields` | none | the [inline fields](#editing-in-place) drawn beside the card's actions |

## `Ui.CalendarLayout`

Records on the days of a month, a week or a day. A shown period reads all of
its pages.

| Field | | |
| --- | --- | --- |
| `span` | required | the [date properties](#shared-keys) a record starts and ends at |
| `period` | `month` | the period shown first: `month`, `week` or `day`; the viewer moves between periods and changes it |
| `content` | derived | the node drawn per event |
| `move` | none | the operation rescheduling an event, keeping its length |
| `fields` | none | the [inline fields](#editing-in-place) drawn beside the event's actions |

## `Ui.TimelineLayout`

Records as bars along time, optionally in a lane per group. A shown period
reads all of its pages, per lane.

| Field | | |
| --- | --- | --- |
| `span` | required | the [date properties](#shared-keys) a bar starts and ends at |
| `groups` | none | the [grouping](#shared-keys) records are laid in lanes by |
| `scale` | `month` | the time a column spans: `day`, `week`, `month` or `quarter`; the viewer changes it |
| `content` | derived | the node drawn per bar |
| `move` | none | the operation moving a bar, keeping its length |
| `fields` | none | the [inline fields](#editing-in-place) drawn beside the bar's actions |

## `Ui.TreeLayout`

Records as a hierarchy: the roots, then each record's children when it is
expanded. A level always loads more, whatever the listing's `paging` says.

| Field | | |
| --- | --- | --- |
| `parent` | required | the [property](#shared-keys) holding a record's parent's key |
| `content` | derived | the node drawn per record |
| `move` | none | the operation reparenting a record |
| `fields` | none | the [inline fields](#editing-in-place) drawn beside the record's actions |

```yaml
layout:
  kind: Ui.TreeLayout
  parent: managerId          # employees.managerId → employees
  content: { kind: Ui.Value, value: !cel "row.name" }
```

## `Ui.ComponentLayout`

Records drawn by a browser component of your own — a map, a seat plan — over
the reads its keys declare. The renderer still owns fetching, paging, filters,
reloads, label lookups, create and edit, row actions, delete and running a move; the
component receives the records and reports what the viewer asks for.

| Field | | |
| --- | --- | --- |
| `component` | required | a [`Ui.ComponentExport`](component-export.md) whose entry is written against the renderer's layout component contract |
| `props` | `{}` | what the component receives, by name: a fixed value or an expression over `query` and `params`, given once, or one over `row`, given per record; held to the export's `props`, and one declared an [address](component-export.md#an-address-as-a-property) is given resolved, once or per record alike |
| `groups`, `span`, `parent` | none | the [read plan](#shared-keys) |
| `move` | none | the operation a move the component reports runs |

A renderer refuses at start an export whose entry declares another ABI than the
layout contract it hosts (`ERR_UI_COMPONENT_ABI_UNSUPPORTED`), as it does for a
`Ui.Component`.

A layout of another module is a kind extending `Ui.ComponentLayout` with
`base:` — its own keys mapped onto the component, its plan and its props — and
is accepted at `layout` with no change to `ui`. A `base:` child inherits no
rule, so it declares the referrer rules its keys need on its own schema; the
listing still raises `ui`'s twin of each when it is first read.

## Refused

Each a referrer rule on the listing using the layout (`REFERRER_RULE_VIOLATED`,
in `data.rule`), resolving the collection through
`/source/collection`; the listing raises its `ERR_` twin from the
layout's `problems` when it is first read.

| Rule | Layouts | When |
| --- | --- | --- |
| `UI_LAYOUT_PROPERTY_UNKNOWN` | every layout with the key | `groups.property`, `span.start`, `span.end` or `parent` names a property the listing's `model` does not declare |
| `UI_LAYOUT_GROUP_UNSUPPORTED` | board, timeline, component | the grouped property does not hold one plain value |
| `UI_LAYOUT_GROUP_NOT_FILTERABLE` | board, timeline, component | the collection does not accept `{ property, operator: eq }` for it |
| `UI_LAYOUT_GROUPS_NOT_FACETED` | board, timeline, component | `values: present` on a property the collection does not list under `query.facets` |
| `UI_LAYOUT_GROUPS_NOT_ENUMERABLE` | board, timeline, component | `values: all` on a property with no `enum`, not a boolean, and with no relation the source presents |
| `UI_LAYOUT_SPAN_NOT_DATE` | calendar, timeline, component | `start` / `end` is not a string of `format: date` or `date-time`, or the two differ in format |
| `UI_LAYOUT_SPAN_NOT_FILTERABLE` | calendar, timeline, component | without `end`, the collection lacks `{start, gte}` or `{start, lte}`; with `end`, it lacks `{start, lte}` or `{end, gte}` |
| `UI_LAYOUT_PARENT_NOT_SELF_RELATION` | tree, component | `parent` has no relation whose target is the listing's own collection |
| `UI_LAYOUT_PARENT_NOT_FILTERABLE` | tree, component | the collection lacks `{parent, eq}` or `{parent, absent}` |

The inline fields of a layout state four rules, each on every layout kind that
takes them and on `Ui.FieldColumn`. The first three are referrer rules over what
the listing passes (`resolveInputs: [/model, /collection]`), judged wherever a
listing calls the layout, and the table passes its call on to each column; the
last is a resource rule. Each is `in:` the layout's `fields` (a column judges
its own `field`), so a finding sits at its entry — `layout.columns[1]` or
`compact.fields[0]` for a layout written inline, the entry in the layout's own
document for a named layout, the message naming the listing, and the listing's
slot for a layout a dependency wrote. Each is raised again, as `ERR_<code>`,
when the listing is first read. No rule checks that two entries edit different
properties: each writes its property and both show the record's value.

| Rule | Layouts | When |
| --- | --- | --- |
| `UI_WRITE_UNDECLARED` | every layout with `fields`, `Ui.FieldColumn` | the collection declares no `schemas.update` |
| `UI_LAYOUT_PROPERTY_UNKNOWN` | the same, and `Ui.TableLayout` for a property name in `columns` | the property is not one the listing's `model` declares; reported alone |
| `UI_WRITE_SHAPE_MISMATCH` | the same, but the table's property names | the `model` declares the property and the update shape omits it, declares another type, or declares a file or a list of files, which a merge patch cannot carry |
| `UI_FIELD_GROUP_UNKNOWN` | the same, but the table's property names | a field names a `group`, which a layout never declares |

A field kind's own refusals (`UI_FIELD_CONTROL_UNSUPPORTED`, a field of another
module's own code) are reported at the entry too, judged against the update
shape.

A layout written inline at a kind that forwards it to the listing its body
generates is judged against that listing's collection, at the place the
consumer wrote it.

## The layout spec

What a layout answers is a `Ui.ListingLayoutSpec`: a closed, renderer-neutral
union tagged on `type` — `table`, `list`, `cards`, `board`, `calendar`,
`timeline`, `tree` and `component` — every branch carrying `reads`, the
listing's read plan, three optional dimensions composing as a product:

| `reads` member | What is read |
| --- | --- |
| `groups: { property, values, enum?, relation?, labels }` | one read per group value, each adding `<property>=<value>`: under `present` the facet answer's values; under `all` the listed `enum`, or the related records of `relation`, paged from its source |
| `span: { start, end?, format }` | each read adds the shown period's bounds, written as a `date` or a `date-time` |
| `parent` | roots with `<parent>.absent=true`, an expanded record's children with `<parent>=<key>` |

A renderer executes the plan, so code never chooses a query. Every read is
paged by the listing's `pageSize` and carries its `filters`, the filter bar's
filters and the viewer's sort; a table, a list and cards read pages alone, with
`reads: {}`. The exact requests a plan sends — a board column, a period with and
without `end`, tree roots and children, the next page, a reload — are pinned by
[`conformance/listing-reads.json`](../conformance/README.md).

| Branch | Members beside `type` and `reads` |
| --- | --- |
| `table` | `columns`, each tagged on `type`: `value` (`header, value, to?, labels, sort?, relation?, present?, style?` — `relation` naming the key of the listing's `relations` its value is labelled through), `component` (`header, cell, labels, style?`) or `field` (`header, value, labels, sort?, relation?, present?, style?, field` — the field spec beside the `value` chain, `labels`, `relation` and `present` of its property, which draw the read-only text) |
| `list` | `fields`, `content` |
| `cards` | `fields`, `content`, `size` |
| `board` | `fields`, `content`, `move?` |
| `calendar` | `fields`, `period`, `content`, `move?` |
| `timeline` | `fields`, `scale`, `content`, `move?` |
| `tree` | `fields`, `content`, `move?` |
| `component` | `module`, `export`, `abi?`, `external`, `stylesheets`, `props`, `move?` |

`fields` is always present on the six layouts that take it, `[]` when none is
written; each entry is the [field spec](field-kinds.md) a form's field carries, any but a `file` (with
its `property`, its `label`, the `control` or options it draws and its `visible`
condition). A renderer sends `{ <property>: <value> }` to the record's address,
the listing's `basePath` and key. `move` is a [move spec](mutation.md#what-a-renderer-receives) — a call without
`label` and `result`. `ui`
fills every default, so a renderer reads none of its own.

# Nodes

A page is a tree of nodes. A node is an [element](elements.md) — a resource
written where it stands, or named with `!ref` — so a listing, a form, a
navigation bar and a kind of another module are placed exactly as these are. The
kinds of this page draw one thing each:

| Kind | Fields | Is |
| --- | --- | --- |
| `Ui.Box` | `children`, `press?` | a group |
| `Ui.Stack` | `children`, `press?` | its children one under another |
| `Ui.Columns` | `children`, `press?` | its children side by side |
| `Ui.Card` | `children`, `press?` | [a padded, framed section](#cards) |
| `Ui.Grid` | `cells` | [cells on twelve columns](#grid), each as wide as it says |
| `Ui.Text` | `text` | a run of text |
| `Ui.Badge` | `text`, `size?` | a short label |
| `Ui.Link` | `text`, `to`, `button?` | a link to a [destination](presses.md), inline or drawn as a button |
| `Ui.Menu` | `text`, `items`, `size?` | a [button opening a list of links](#menus) |
| `Ui.Tabs` | `tabs`, `address?`, `size?` | [content under tabs](#tabs), one tab at a time |
| `Ui.Collapsible` | `text`, `children`, `open?` | [content under a title](#collapsible-content) that folds it |
| `Ui.Image` | `src`, `alt` | an image |
| `Ui.Svg` | `markup`, `alt` | SVG markup, drawn as an image |
| `Ui.Value` | `value`, `text?`, `to?` | one value of a data scope, presented as its schema says; an object, a map or a list as [a summary of its parts](listing.md#nested-values-in-a-cell), never as JSON |
| `Ui.Time` | `value`, `relative?`, `timeZone?`, `to?` | a [date or a date-time](#times), relative to now or absolute |
| `Ui.List` | `rows`, `columns`, `heading?`, `rowStyle?`, `rowActions?` | the [rows of a list](#values-and-lists) one answer holds, a node per cell |
| `Ui.Markdown` | `value`, `annotations?` | [Markdown text](#markdown), with a control on each item the server names |
| `Ui.Button` | `action`, `button?` | a [button running a mutation](#buttons): the [call](mutation.md#uimutationcall) held under `action`, its inputs bound from the data in scope |
| `Ui.Bar` | `start?`, `center?`, `end?` | a [bar](#bars): nodes at its start, its centre and its end |
| `Ui.CommandButton` | `command`, `text`, `button?` | a button running a [command](#commands) of the place it is written in |
| `Ui.QueryView` | `query`, `content`, `loading?`, `failure?` | [one query's answer](#query-views): a `!ref` to a [`Ui.Query`](query.md), or one inline |

Each of them also takes:

- `style` — one name from the style list, or a list of them; every one but
  `Ui.Tabs` and `Ui.Collapsible`, whose look is their theme's.
- `when` — a boolean, `true` when left out: whether the node is **delivered**.
  It is evaluated on the server — per request on a page's own nodes (where it
  may read `request`), once at creation inside a composite — and a node whose
  `when` is false is left out of its parent: it is not sent and holds no state.
- `visible` — a [condition](conditions.md): whether a delivered node is
  **drawn**. It is read in the browser over the roots the place it is written
  binds, and content it hides keeps its state and starts no request. Both keys
  may be present.
- `fill` — `true` stretches the node to the bottom of the room it is in; see
  [filling the room](#filling-the-room).

Any other element takes none of the four, and is wrapped in a
[`Ui.Placement`](elements.md#placing-an-element-uiplacement) where it needs one.

A node was written as data with a `type` before (`{ type: text, … }`), an
element placed through a `composite` or `pane` node. That spelling is rewritten
when a manifest is loaded, with the warning `UI_NODE_IS_KIND`, and by `telo
migrate`.

## Pressed regions

`press` on a `Ui.Box`, `Ui.Stack`, `Ui.Card` or `Ui.Columns` makes the whole region one press
target: a [`Ui.Press`](presses.md#presses) — `to`, the destination, and
`label`, the press's name. The region's own links and buttons stay targets of
their own. A pressed badge, image or SVG is a `Ui.Box` with `press`
around it, and a pressed text is a `Ui.Link`; `press` on any other node is a
`SCHEMA_VIOLATION`. A pressed grid is a `Ui.Box` with `press` around it.

```yaml
- kind: Ui.Box
  press:
    to: { kind: Ui.OpenPage, page: !ref helpPage, queryParams: { topic: getting-started } }
    label: Getting started
  children:
    - { kind: Ui.Badge, text: New }
    - { kind: Ui.Text, style: heading, text: Getting started }
```

## Cards

`Ui.Card` draws a section of a screen: its `children` one under another with
padding, a border, the surface background and a small shadow. It has no `title`
or `footer` key — a heading is a `Ui.Text`, a header row a `Ui.Bar`. A
`Ui.Listing` or a `Ui.List` that is a direct child of a card draws no frame of
its own, so there is no frame inside a frame. `press`, `style`, `when`,
`visible` and `fill` mean what they mean on `Ui.Stack`. A group with no padding
or frame is a `Ui.Box`.

```yaml
- kind: Ui.Columns
  children:
    - kind: Ui.Card
      children:
        - { kind: Ui.Text, text: Revenue, style: muted }
        - { kind: Ui.Text, text: "€48,200", style: stat }
    - kind: Ui.Card
      press: { to: { kind: Ui.Navigate, href: /customers }, label: Customers }
      children:
        - { kind: Ui.Text, text: Active customers, style: muted }
        - { kind: Ui.Text, text: "132", style: stat }
```

## Grid

A `Ui.Grid` lays its `cells` out on twelve columns. Each cell is a
`Ui.GridCell`:

| Field | | |
| --- | --- | --- |
| `content` | required | the element the cell holds, a grid included |
| `columns` | 1–12, default 12 | how many of the twelve columns it takes |
| `compactColumns` | 1–12, default 12 | how many it takes on a narrow page (below the renderer's breakpoint), whatever `columns` says |

```yaml
- kind: Ui.Grid
  cells:
    - { columns: 4, compactColumns: 6, content: !ref openCount }
    - { columns: 4, compactColumns: 6, content: !ref overdueCount }
    - { columns: 4, content: !ref doneThisWeek }
    - { columns: 8, content: !ref throughputChart }
    - { columns: 4, content: !ref recentActivity }
    - { content: !ref taskTable }
```

- **Order.** Cells fill a row in list order and wrap to a new one when the next
  does not fit; a row whose spans do not reach twelve leaves its remainder empty.
  There is no position or order key, so the order written is the order drawn,
  read and reached by keyboard. It is layout, not a data grid.
- **Narrow pages.** By default every cell takes the whole row there. Two tiles
  stay side by side with `compactColumns: 6` on both.
- **Height.** A row is as tall as its tallest cell. A cell is not a node: it
  takes no `style`, `when`, `visible` or `fill`; those go on its content, or on a
  [`Ui.Placement`](elements.md#placing-an-element-uiplacement) around content
  that takes none, such as a listing or a composite.
- **Left out.** A cell whose content is not delivered is not sent; one whose
  content is hidden by `visible` takes no column while hidden. Either way the
  cells after it move up. A grid with no cell delivered is left out whole.
- **Reading.** What a cell holds — a query, a listing, a fragment — sends its
  reads while the cell is in view or within one screen of it. A cell further away
  sends none, and what it holds is not hidden: as it comes near, each reader in it
  reads once if it was never read, if its request changed, or if anything it reads
  again for — an announced change, a `reloadEvery` interval, a query's `reloadOn` —
  came meanwhile, and otherwise not at all.
- **Spacing** is the theme's and no key sets it.

A renderer receives `{ type: grid, cells: [{ columns, compactColumns, content }] }`,
both spans written on every cell.

## Bars

A `Ui.Bar` lays out a row in three regions — `start`, `center` and `end`, each a
list of nodes — the shape of an application bar, a card's header or a listing's
toolbar. The regions are logical, so a right-to-left page mirrors them, and
`center` stays centred however wide the sides are. Below the renderer's
breakpoint the regions wrap. A renderer receives all three, `[]` for one not
written.

```yaml
- kind: Ui.Bar
  start: [{ kind: Ui.Text, text: Orders, style: heading }]
  end: [{ kind: Ui.Link, text: New order, to: { kind: Ui.Navigate, href: /orders/new }, button: { kind: Ui.TextButton } }]
```

## Commands

A `Ui.CommandButton` is a button that runs a command the place it is written in
offers. `command` is a `!path`
([accessor field](https://telo.run/docs/extend/accessor-fields)) naming one: a path to a `Ui.Command` member of a root that place binds — a
[chat's header](chat.md#the-header) binds `chat`, whose members are
`exportTranscript`, `copyTranscript`, `stop` and `newConversation`. `text` is
the button's text (its accessible name and tooltip when drawn as a glyph alone),
and `button` a [`Ui.ButtonDisplay`](chat.md#buttons-as-icons), `Ui.TextButton`
when omitted; an `Ui.IconButton` with no `icon` draws the look's glyph for that
command.

```yaml
- kind: Ui.CommandButton
  command: !cel "chat.exportTranscript"
  text: Export
  button: { kind: Ui.IconButton, icon: { kind: UiLucide.Icon, name: download } }
```

A `Ui.Command` is `{ offered, enabled }`: a command that is not offered is not
drawn, one that cannot run now is drawn disabled, and a condition may read
either (`visible: !cel "chat.stop.enabled"`). A root
read where the place binds none is `CEL_UNKNOWN_IDENTIFIER`, a command it does
not offer `CEL_UNKNOWN_FIELD`, and a chain to something that is not a command
`CEL_TYPE_ERROR`; a fixed value, which no type check can refuse, is
`ERR_UI_COMMAND_UNRESOLVED` when the node is resolved.

## Filling the room

`fill: true` on a node stretches it to the bottom of the room it is in, the
author writing it only on the node meant to reach the bottom: `ui` marks every
node between it and the room's edge as filling too, after every `when` is
decided and every element placed (so `fill` on a `Ui.Placement` moves onto the
node its element answers, as `style` and `visible` do).

- **The room** is the page — the viewport under the application's header and
  above a tab bar — or a surface's body, and inside a listing a record. A page
  fills exactly when one of its delivered nodes fills: it then no longer scrolls
  as a whole, and its other nodes keep their natural height.
- **Sharing.** A filling node takes the height its container leaves after its
  other children; filling siblings share it equally.
- **Passing on.** A filling node holding a filling node passes the room on and
  never scrolls itself; its minimum is its content's.
- **The end of the chain** — a filling node holding none — scrolls inside
  itself, or where its renderer says (a chat's transcript, a split view's
  aside). Its minimum is its renderer's (a chat's `24rem`), else none.
- **Below the minimum** the room scrolls, never a node inside it.
- **A component.** A filling [`Ui.Component`](component.md) is given a box of the
  room's height; the component's own root decides whether it takes it.

A box drawn on its own — a surface's form, a listing's empty tree, a call's
answer, a row action, a menu's items, a split view's actions, a chat's header, a
grid's cell — is decided inside itself and fills nothing around it. So `fill` on
a cell's content stretches it to the height of its row and leaves the grid as it
is, while `fill` on the grid fills the page's room, its rows sharing the spare
height; it scrolls inside itself only when no cell's content fills. A card or board layout
gives one row's records one height; a list record is as tall as its content.

## Links drawn as buttons

A `Ui.Link` is inline text unless it names a `button`, a
[`Ui.ButtonDisplay`](chat.md#buttons-as-icons) — `{ kind: Ui.TextButton }` or
`{ kind: Ui.IconButton }`. It is then drawn as a button-shaped anchor, never a
`<button>`: it is still an `<a>` to its destination's address, so it opens in a
new tab and is announced as a link. The look of the button is the node's `style`: `accent`
is an emphasised button, no style a neutral one.

```yaml
- kind: Ui.Link
  text: New conversation
  style: accent
  to: { kind: Ui.Navigate, href: { path: !ref assistant } }
  button: { kind: Ui.IconButton, label: shown, icon: { kind: UiLucide.Icon, name: plus } }
```

An `Ui.IconButton` with no `icon` draws the look's `go` glyph (an arrow, mirrored
on a right-to-left page); with `label: hidden` the `text` is the accessible name
and a tooltip. `button` on a kind that takes none, and on a menu item, is a
`SCHEMA_VIOLATION`. A renderer receives `button` on every `link` node, `null`
for an inline link.

## Menus

A `Ui.Menu` is a button labelled `text` that opens its `items`, each a
`Ui.MenuItem` — `text`, `to`, and optionally `style`, `when` and `visible`:

```yaml
- kind: Ui.Menu
  text: Language
  items:
    - { text: English, to: { kind: Ui.Navigate, href: "/api/lang?set=en" }, style: strong }
    - { text: Polski, to: { kind: Ui.Navigate, href: "/api/lang?set=pl" } }
    - { text: Beta features, to: { kind: Ui.Navigate, href: /beta }, when: !cel "variables.beta" }
```

Choosing an item goes where its `to` says exactly as clicking that link would:
a page the application declares is a move within it, anything else an ordinary
load, under the same [address rule](#addresses), and a
[`Ui.OpenPage`](presses.md#uiopenpage) opens its page over the current one. An item is the current choice
when its address [leads to where the viewer is](#the-current-location) or its
`style` holds `strong`, and a renderer marks it so. Each item is
delivered by its own `when` and drawn by its own `visible`; a menu none of whose
items is delivered is left out, as a node whose `when` is false is. A menu
works anywhere a node does.

## Tabs

A `Ui.Tabs` draws its `tabs` as a row of tabs and the chosen one's
`children` under them. Each tab is a `text` and the nodes it holds, and is
delivered by its own `when`:

```yaml
- kind: Ui.Tabs
  address: { name: section }
  tabs:
    - text: Summary
      children:
        - !ref summaryView
    - text: Audit
      when: !cel "'x-role' in request.headers && request.headers['x-role'] == 'admin'"
      children:
        - !ref auditView
```

The first tab is chosen until another is. With `address: { name }` the chosen
tab is part of the page's address, as an [addressed surface](surfaces.md) is —
the query key `_telo.open.<name>` holds the tab's key, the slug of the text it
was written with (`Audit` → `audit`, a later tab of the same text `audit~2`;
see [entry keys](https://hub.telo.run/module/oci/ghcr.io/telorun/ui-react/)), so a tab gated off
by `when` moves no other's — so a reload or a shared link opens that tab
again, and the browser's back button returns to the tab before; without one
the choice lasts as long as the page is shown. A key naming no delivered tab
chooses the first. A `Ui.Tabs` none of whose
tabs is delivered is left out, as a node whose `when` is false is.

A tab is drawn the first time it is chosen, and starts no request before. From
then on its content stays mounted, out of sight while another tab is shown: a
form keeps what was typed, a listing its page and a component its state, and
unsaved input in it is still asked about when the page is left. Out of sight it
reads nothing; chosen again, it reads what it draws once more, the last answer
staying drawn until the new one is in, as anything
[hidden by `visible`](conditions.md#when-and-visible) does.

## Collapsible content

A `Ui.Collapsible` draws its `text` as a heading that folds the `children` under
it. `open` says whether it starts unfolded, `false` when left out:

```yaml
- kind: Ui.Collapsible
  text: Queues
  open: true
  children: [!ref queueCharts]
```

Folding decides what is read. Content that starts folded is drawn, and starts its
requests, when it is first opened. Folded again it keeps what it holds and reads
nothing until it is opened, when it catches up with one read. The choice lasts as
long as the page is drawn and is not in its address, since it does not change what
the page says; use [tabs](#tabs) with an address for that.

The title is a level-3 heading holding a button, pressed with Enter or Space, that
tells assistive technology whether the content is shown.

## Query views

A `Ui.QueryView` draws one
[`Ui.Query`](query.md)'s answer: `query` is a `!ref` to a query, or one declared
inline; each of its three trees — `content`, `loading` and `failure` — is a list of
nodes, laid out as a `Ui.Box` lays out its `children`. It is transparent to
`fill`.

- `content` is drawn once an answer is in, over `data` (typed from the query's
  `model`: `data.nmae` is `CEL_UNKNOWN_FIELD`).
- `loading` is drawn before the node's first answer; omitted, `ui` fills a muted
  "Loading…" text, and `loading: []` draws nothing. Where `content` holds a
  chart it stands in the chart's room, so nothing below moves when the rows come.
- `failure` is drawn over `error` (a `Ui.RequestError`) when the read does not
  succeed, and over `data`, the answer that stays drawn above it, null where none does
  ([one query, one read](query.md#one-query-one-read)); omitted, `ui` fills the error's
  code and message.
- Each list is also over `query` — the parameters the query declares under its
  own `query`, whether it is named or inline, closed and empty when it declares
  none (`query.signn` is `CEL_UNKNOWN_FIELD`, a parameter named `type` read as a
  parameter) — and `params`. A query a library's importer supplies is not known
  in the library, so `query` is open there. A `query` slot naming anything but
  a query is `REFERENCE_KIND_MISMATCH`.

A [`Ui.View`](view.md) placed as a child is typed from each query view placing
it, as a view placed anywhere is. Several views drawing one query share one read
(see [one query, one read](query.md#one-query-one-read)); to draw nothing until
a parameter is chosen, hide it with `visible`.

```yaml
- kind: Ui.QueryView
  query: !ref account
  loading: []
  content:
    - kind: Ui.Value
      value: !cel "data.email"
      style: muted
```

## Values and lists

A `Ui.Value` and a `Ui.List` name what they draw with [`!cel` expressions](conditions.md) the browser evaluates
over the roots in scope — `data` inside a [query view](#query-views)'s `content` and `failure`, `query` where
query parameters are declared, `params` — the page's [path
variables](page.md#params) — wherever a page's nodes are, `error` in a query view's or a call's `failure`,
`result`, `input` and `values` in a [call's answer](mutation.md#the-answer),
`row` in a list column and its row actions, and in a `Ui.Markdown`'s
[annotations](#markdown):

```yaml
- kind: Ui.Value
  value: !cel "data.email"
- kind: Ui.List
  heading: Files
  rows: !cel "data.files"
  columns:
    - content: { kind: Ui.Value, value: !cel "row.name" }
    - header: Open
      content: { kind: Ui.Value, value: !cel "row.url" }
      visible: !cel "data.signedIn"
    - content: { kind: Ui.Badge, text: { text: "{$size} bytes", values: { size: !cel "row.size" } } }
```

A value is presented as its schema says: a `format: uri` / `uri-reference`
string is a link, held to the address rule below, drawn as `text` when that is
given; a value with a `to` is drawn as a link to that
[destination](presses.md), the presented value as its text; a date and a time as a date; a boolean as yes or no. A `Ui.List` draws the
rows of one answer and is bounded by it — it never pages; a set that grows
without limit is a [`Ui.Listing`](listing.md) over the collection contract. A column
is a `Ui.ListColumn`:

| Key | |
| --- | --- |
| `content` | required: the node each cell draws, over `row` and the roots the list is drawn under — a value, a time, a badge, a link, a button, or an element of any module |
| `header` | the text above the column |
| `visible` | whether the column is drawn, over the roots the list is drawn under, never `row` |
| `style` | a [style rule](#style-rules) over `row`, on each cell |

A `header` is never required. Left out, it is the title the model gives the
value the column's content draws: the `title` (or name) of the last member a
chain reads, or for a bare `row` over a list of scalars the title of the shape
it reads whole. Content that draws no such value — an expression, a fixed
value, a badge — leaves it blank (the renderer draws it as an accessibly blank
header). `row` is typed as an element of what `rows` names, so `row.nmae` is
refused by `telo check`. Content delivering nothing leaves its column out.

A list's `rowStyle` and a column's `style` are [style rules](#style-rules) over
`row`, as a listing's are: the first styles each row, the second each cell of
its column.

A list's `rowActions` offers a mutation on every row, each entry a
[`Ui.MutationCall`](mutation.md#uimutationcall) whose `inputs` and `enabled` read `row`
and the roots the list is drawn under; a pressed one draws its own `result` tree
in place of its button, which lasts as long as the answer the list is drawn
from. `rowActionsDisplay` (`auto`, the default, `inline` or `menu`) says how
they are drawn, as a [listing's](listing.md#how-the-actions-are-drawn) are —
buttons, or one menu button — here with the row actions alone, a list having no
edit or delete.

## Times

A `Ui.Time` draws a date or a date-time. `value` is an
expression yielding a string of
`format: date` or `date-time` (a plain chain to a property declaring one; a computed string has no format and is `CEL_TYPE_ERROR`); `relative: true` draws it relative to now in the
viewer's language ("3 hours ago"), the exact time as its tooltip and as the
element's machine-readable time, and `relative: false`, the default, draws the
absolute date or time in the viewer's language and time zone. With `to` it is
a link to that [destination](presses.md):

```yaml
- { kind: Ui.Time, value: !cel "data.plan.latestRevision.createdAt", relative: true }
```

A time is drawn in the zone the application document delivers — the
[viewer's zone](https://hub.telo.run/module/oci/ghcr.io/telorun/ui-react/), the
server's negotiated one, never the browser's own guess — unless it names its
own with `timeZone`: a literal (`Europe/Lisbon`) or a chain to a property
declaring `format: time-zone`. A chain to a string without that format is
`CEL_TYPE_ERROR`, and a literal that names no zone `SCHEMA_VIOLATION`.

```yaml
- { kind: Ui.Time, value: !cel "data.flight.departs", timeZone: !cel "data.flight.originZone" }
```

A chain to a string with no such format is `CEL_TYPE_ERROR` (`'data.plan.title'
is a string with no format; the field takes a string of format date or
date-time`), and so is any other type. A tree `telo check` did not judge — a
query view in an imported library — is refused when it is first read
(`ERR_UI_TIME_VALUE_NOT_DATE`). A value that turns out not to be a date at run
time is drawn as plain text. `relative` belongs to `Ui.Time` alone: on a
`Ui.Value` it is `SCHEMA_VIOLATION`.

`size` — a [`Ui.Size`](sizes.md) — belongs to the nodes that draw a control: `Ui.Badge`, `Ui.Menu`, `Ui.Tabs`, `Ui.List` and `Ui.Markdown`. On any other node it is `SCHEMA_VIOLATION`. A member the application decides (`size`, a list's or listing's `rowActionsDisplay`, a time's `relative`) is `null` in what `ui` delivers and filled from the application's [defaults](defaults.md) before the page is served.

## Markdown

A `Ui.Markdown` draws Markdown text — CommonMark with tables and task lists,
raw HTML drawn as text, links and images held to the [address
rule](#addresses). `value` is an
expression yielding a string (anything else is `CEL_TYPE_ERROR`), or a fixed text.

`annotations` puts a control on each item the server names in the text. Which
blocks are items, and their IDs, are the server's grammar: the kind parses
none.

| Member | |
| --- | --- |
| `rows` | required: an expression yielding a list, each element being `row` |
| `line` | required: an expression over `row` yielding the 1-based source line starting the item, an integer |
| `count` | an expression over `row` yielding an integer, shown on the control as a badge |
| `action` | required: a [`Ui.MutationCall`](mutation.md#uimutationcall) whose `inputs` and `enabled` read `row` beside the roots in scope; the control is labelled with the call's `label` |

```yaml
- kind: Ui.Markdown
  value: !cel "data.plan.latestRevision.body"
  annotations:
    rows: !cel "data.plan.latestRevision.items"
    line: !cel "row.line"
    count: !cel "row.count"
    action:
      mutation: !ref comment
      inputs: { id: !cel "params.id", revision: !cel "data.plan.latestRevision.seq", item: !cel "row.id", text: !cel "prompt.text" }
      label: Comment
      prompt:
        kind: Ui.Prompt
        model: !ref CommentText
```

`row` is typed as an element of what `rows` names, so `row.lnie` is
`CEL_UNKNOWN_FIELD` (`not defined (available: id, line, count)`). The control is
drawn on the block containing `line` — a list item for an item's line, a
heading for a heading's — two annotations on one block drawing two controls in
order, and an annotation whose line is past the text is drawn after it, so
none is lost. A pressed control draws its call's answer as a row action does.

## Buttons

A `Ui.Button` runs a [call](mutation.md#uimutationcall) of a [`Ui.Mutation`](mutation.md),
held under `action`, with its inputs bound from the data in scope — the page's
`params` and `query`, and the roots of the tree it sits in, `data` inside a
query view's `content`. Beside `action` it has `button`, a
[`Ui.ButtonDisplay`](#links-drawn-as-buttons) (a text button when left out). The
call's `label` is the button's accessible name:

```yaml
- kind: Ui.Button
  action:
    mutation: !ref decide
    inputs:
      id: !cel "params.id"
      decision: approve
      revision: !cel "data.plan.latestRevision.seq"
      author: !cel "prompt.author"
    label: Approve
    prompt: !ref authorPrompt
    onSuccess:
      - { kind: Ui.Navigate, href: /plans }
```

A bare button — a mutation that takes nothing — is `inputs: {}`. `inputs` is
judged against the mutation's `inputModel` as a row action's is: a key the
mutation does not take, a member the data does not declare, a required input left
unbound or a value of the wrong type is refused by `telo check`; inputs that
make no record of the input model are refused again when the button is first read
(`ERR_UI_MUTATION_CALL_INPUTS_INVALID`). A `prompt` opens a dialog asking for its
entries, read as `prompt` — see [asking first](mutation.md#asking-first). A
pressed button draws the call's `result` in place of itself and its `failure`
beside it, or in the open dialog; it takes no press while one is pending.

## Texts

Every text a node shows — a text's, a badge's, a link's `text`, a menu's
`text` and each of its items', an `alt`, a
value's `text`, a list's `heading` and a column's `header` — is a
`Ui.BoundText`: a [`Text`](https://telo.run/docs/extend/text-records) written in
the module's `lang:`, or `{ text, values }` where the text names values the
page reads:

```yaml
- kind: Ui.Text
  style: heading
  text:
    text: { plural: n, cases: { one: "{$n} unpaid invoice", other: "{$n} unpaid invoices" } }
    values: { n: !cel "data.unpaid" }
```

Each value is an expression over
the roots in scope, read in the browser, so the words are composed in the page
and translated as one text — never assembled by the backend. A placeholder the
values do not bind, and one written in a plain text, are refused by `telo
check`. See [Texts and translation](texts.md).

Each kind is closed: a key it does not take is an error naming the key
(`SCHEMA_VIOLATION`), and an unknown kind one naming the kind (`UNDEFINED_KIND`).

Spacing is not a field — no gap, alignment, width or image size. How nodes are
spaced is the renderer's styling contract. A button runs an operation only as a
[`Ui.Button`](#buttons), a [form's `onSubmit`](form.md#onsubmit) or what a
listing offers on its records; a menu's button only opens its links.

## Addresses

- An **address** is where a link leads: a literal string, or
  `{ path, pathParams, queryParams }`. It is the `href` of a
  [`Ui.Navigate`](presses.md#uinavigate), the destination going to it, at any
  [`to`](presses.md#the-to-key); a [`Ui.OpenPage`](presses.md#uiopenpage) takes
  an address's `pathParams` and `queryParams` for its page. `image.src` stays
  literal. A request is addressed the same way, as a `Ui.RequestTarget` (a
  query's [`url`](query.md)).

  | Member | |
  | --- | --- |
  | `path` | a literal app-relative path, or starting with `https://`, `http://` or `mailto:`, with `{name}` for a whole segment — after the host, for an absolute address; a path into data holding a whole address (`!cel "row.url"`), used as it is; or a `!ref` to a `Ui.Page`, which is the address the application serves it at, or to a [`Ui.Router`](router.md), which is its page at `/` |
  | `pathParams` | the value of each `{name}`: a path into a root in scope, or a fixed value, a string or an integer; a path whose value may be null is accepted, and null leaves the address unresolved |
  | `queryParams` | the parameters appended, in the order written: a path into a root in scope, or a fixed value — a string, an integer, a number, a boolean, or a list of them, which repeats its key; the value may be null, and null is left out |

  ```yaml
  - kind: Ui.Link
    text: Item
    to:
      kind: Ui.Navigate
      href:
        path: "/items/{id}"
        pathParams: { id: !cel "query.id" }
        queryParams: { tab: details }
  - { kind: Ui.Link, text: Home, to: { kind: Ui.Navigate, href: { path: !ref home } } }
  - { kind: Ui.Link, text: Docs, to: { kind: Ui.Navigate, href: /docs } }
  ```

  A bare string is a literal path with no `{` or `}`. Quote a template in flow
  style: `{` starts a mapping in YAML. The address binds no root: the place its
  `to` is written does — a page's `query` and `params`, a query view's `data`, a list's and a
  listing's `row`, a relation's related `row` — so `row.nmae` is refused by
  `telo check` like any other read, and so is a root the place does not bind. Every `{name}` has exactly one entry in
  `pathParams` and every entry names a `{name}` (`PATH_PARAMETER_UNBOUND`,
  `PATH_PARAMETER_UNUSED`, with a `!ref` checked against the page's own `path`,
  its [variables](page.md#path-variables) included);
  a path read from data is never expanded, so it takes no `pathParams`.
  [Path templates](https://telo.run/extend/path-templates) has the rules.

  An address is **not evaluated per request**: a destination reading
  `request` is `CEL_UNKNOWN_IDENTIFIER`. A link that differs by request is two `Ui.Link`s
  with a `when` each.

  A renderer expands it one way, pinned by `conformance/addresses.json`:
  each segment value is percent-encoded so only unreserved characters
  (`A-Z a-z 0-9 - . _ ~`) stay — `a/b` is `a%2Fb`, `..` is `%2E%2E` — and an
  empty, absent or null value leaves the address unresolved
  (`ERR_UI_ADDRESS_UNRESOLVED`, `data.parameter` naming it; a link is then drawn
  as text). Query parameters follow in declaration order, form-urlencoded, a
  null value and an empty list left out; they come after a data path's own
  query and before its fragment. The result is held to the address rule below.
- **A `*` or `**` segment is refused** in every address and request target
  (`SCHEMA_VIOLATION`, by `telo check` and again at creation): a whole segment
  that is `*` or `**` belongs to an [`invalidates`](mutation.md#invalidation)
  entry alone, which takes a `Ui.InvalidationTarget` — a request target whose
  literal path may hold them.
- What a renderer receives is `{ path, pathParams, queryParams }` with every
  member present, each a binding: a literal string is
  `{ path: { value }, pathParams: {}, queryParams: {} }`, a page or router
  reference `{ declaration, name, of }`, which the application replaces with
  `{ value: <the address it serves it at> }` when it delivers the document, so a
  served document holds none. `@telorun/ui` exports `addressSpec` to build one,
  `addressedLinks` to replace the references and `expandAddress` to resolve one.
- `image.src` is an app-relative path or starts with `https://` or `http://`.
  `alt` is required and may be empty for a decorative image.
- An app-relative path is `/` followed by anything other than `/` or `\`,
  with no control character (a tab, a line break) anywhere in it.

  | Written | |
  | --- | --- |
  | `/`, `/done`, `/a//b` | app-relative |
  | `//host/x`, `/\host/x` | refused: a browser reads it as another host |
  | `/` followed by a tab, then `/x` | refused: a browser drops the tab and reads `//x` |

  It is one exported shape, `Ui.AppRelativeReference`, named by every field
  holding an address — a page's `path`, an address's and a request target's
  `path`, a mutation's `url` and `invalidates`, and a collection
  source's or endpoint's `basePath` and its template's `path` —
  so a kind of another module holding one references it too. A literal one is
  refused by `telo check`; a computed `src` that breaks it is replaced by an
  `error` node for that request, and an address read from data that breaks it is
  drawn as text.
- An app-relative path is the application's own: a renderer mounted under a
  prefix resolves every one under that prefix — a destination's address, an
  `image`'s `src`, a collection source's or endpoint's `basePath` and a mutation's
  `url` alike.
- `svg.markup` is never inserted into the page. A renderer draws it as an
  image, so nothing in it can run or reach the document.

## The current location

A renderer marks the link that leads to where the viewer is, with no key to
write: every link to an address under the application's mount that it draws —
a `link` node (a button-shaped one too), a `menu` item, a `value`'s or a
`time`'s `to`, a table column's `to`, a related record's label, a value the model calls a
`uri` — is `aria-current="page"` while its path equals the current path
exactly (the fragment ignored) and its query equals the current query. The
renderer's own parameters (`_telo*`) are set aside from both; key order is free,
each key's values are compared in order, and an absent key is absent. So on `/`
a link to `/` is current and a link to `/?conversation=abc` is not, and on
`/?conversation=abc` only the second is. A parameter the application did not
write — a page number the links do not carry — unmarks a link. An `https:`,
`http:` or `mailto:` address is never current.

A record of a `list` node, a table or a listing's layout whose spec draws such
a current link is the *selected* record: a renderer marks it, and the layout
contract's `selected` is true. A related record's label and a row action's
answer never select it, and a component layout, which draws its own links, is
never handed `selected: true`. A [navigation](navigation.md#entries--uinavigationitem) `link`
entry follows the same rule, and a `page` entry stays current by its path alone.
The marking follows the address as it changes, a navigation or a write that
replaces the query included, with no reload.

## Styles

A closed list. A style says what a node means; the theme decides how that
looks.

| Style | Meaning |
| --- | --- |
| `title` | the page's title (the level-1 heading element on `text`); every page writes its own, since no heading is drawn for its `title`, and a page [opened in a surface](surfaces.md#one-title) is titled by it |
| `heading` | a section heading (a level-2 heading element on `text`) |
| `subheading` | a heading below it (level 3) |
| `muted` | secondary |
| `strong` | emphasised |
| `accent` | in the accent colour |
| `danger` | an error or a destructive thing |
| `warning` | needs attention |
| `success` | went well |
| `stat` | one large figure, such as a KPI; on a `Ui.Text`, a `Ui.Value` or a `Ui.Time` alone |

The names every `style` takes are those above but `stat`, which `Ui.Text`,
`Ui.Value` and `Ui.Time` take besides: their `style` is the shape
`Ui.TextStyle`. On a badge, a `Ui.Placement`, a row or column rule or anything
else it is `SCHEMA_VIOLATION`.

A figure is not a heading: a `stat` on a text is a paragraph (a heading name in
the same list still picks the element), takes no heading space and sets no
colour, so `muted`, `accent` or `success` combine with it. A muted text directly
before or after it is its label or its note.

```yaml
- kind: Ui.Card
  children:
    - { kind: Ui.Text, text: Revenue, style: muted }
    - { kind: Ui.Value, value: !cel "data.revenue", style: stat }
    - { kind: Ui.Text, text: Since 1 January, style: muted }
```

A theme token name is never a style value.

## Style rules

Where a style depends on data — a row, a cell — it is a rule, not a callback:

```yaml
rowStyle:
  by: !cel "row.status"
  cases:
    overdue: danger
    done: [muted, strong]
  default: strong
```

`by` is an expression over the row, or a fixed value. A case key is matched against the plain
text of the value — `true`, `false`, a number's digits, a string as it is. A
null value takes `default`; a value no case names takes `default` too.

## What a renderer receives

`Ui.SpecNode` is one closed document, a union on `type`: a kind of the table above
as the node of its name (`Ui.QueryView` as `query`, `Ui.CommandButton` as
`command`), after resolution — every `when` decided
and gone — a menu's items and a `tabs` node's tabs included, so a `menu` carries at least one item and `tabs` at least one tab — every `visible` carried as a [delegated value](conditions.md#what-a-renderer-receives),
every other element replaced by the node it answers (`listing`, `form`,
`filters`, `component`; left out when it answers none), and `error` for a
node that could not be produced. Every node carries `fill`, `true` exactly where it or a node in the
room it passes on was written filling. A `value` and a `time` node carry
`present` — how the schema it reads shows the value as text: a scalar's `type` and
`format`, an object's declared `members` (`property`, `title`, `labels`, `present`)
and what its other members are, a list's `items`, absent where no shape is known;
a `list` column is `{ header, content, visible?, style? }`, `content` the node its
cells draw over `row`; a `to` is a
[`Ui.DestinationSpec`](presses.md#what-a-renderer-receives), present on a
`value` and a `time` node exactly when written; a `box`, `stack`, `card` and
`columns` node carry `press`, a [`Ui.PressSpec`](presses.md#what-a-renderer-receives),
`null` when none is written; a `value` node carries `labels`, the label of
each value an enumeration offers (`[]` when none), and a `time` node
`relative`, `false` when not written, and `timeZone`, a binding present exactly when written. Every text is a text record, a
`{ text, values }` text is the record with its `values` beside it, and a text
`ui` fills itself is a keyed text `{ set: Ui.Translations, key }` — see
[what a renderer receives](texts.md#what-a-renderer-receives). An element placed with a `visible` of its own around a
node that has one is wrapped in a `box` carrying the placement's (and
no press), so both must hold. It carries no resource name. Row-bound values in it are **bindings**:
[delegated values](conditions.md#what-a-renderer-receives) a renderer evaluates
with the running telo's CEL engine, and `{ root, path }` for a field that names
a place.

**A node carries every presentation member, declared or not.** A `listing` node's
`create`, `edit` and `press` are each a [`Ui.PressSpec`](presses.md#what-a-renderer-receives)
or `null`, all three present: `create` and `edit` carry `label` filled — `ui`'s
text `create` or `edit` when none was written — and `press` is `edit`'s press
when only that is written. A `form` node carries `id`, `record` (`{ basePath, key, answer }`, or `null`
without a collection; `key` a binding or `null`), `initialValues` (a binding or
`null`), `unsaved` and `afterSubmit`, declared or defaulted, `onSubmit` and
`autosave` (each a call-shaped write or `null`) and `onSuccess`, `onFailure` and
`clearAnswerOn` (lists, `[]` when none) — see [what a form
receives](form.md#what-a-renderer-receives). The defaults are this module's, filled
before the node is provided, so two renderers cannot disagree about them and none
carries a table of its own.

A `listing` node always carries `query` (its declared parameters, empty when
none), `rowActions` (an empty list when the listing declares none),
`rowActionsDisplay`, `size`, `sort` (`{ sortable, initial }`), `show` (`{ count }`), the last two members left `null` for the application to fill,
`relations`, `empty`, its `layout`, `create`, `edit` and `press` (its record
press); a `list` node always carries
`rowActionsDisplay` and carries `rowActions` when it declares them, and
`rowStyle` and a column's `style` — each `{ by, cases, default? }`, `by` a
binding — when declared. A call is `{ mutation, inputs, label, confirm?, prompt, onSuccess, onFailure,
result?, failure, enabled? }`: `mutation` the write's [spec](mutation.md#what-a-renderer-receives),
`inputs` maps each input property to a binding, `confirm` is present exactly when
the call asks a question, `prompt` is `{ schema, fields, groups }` or `null`,
`onSuccess` and `onFailure` lists of effect specs (`[]` when none), `result` present when
written, `failure` the tree with the default filled in, and `enabled` exactly
when declared; a layout's move is the same without `label` and `result`. A
`button` node is `{ action, button, style?, visible?, fill }` (`button` a
`Ui.ButtonDisplaySpec`, `{ type: text }` when none is written). A `markdown` node
is `{ value, annotations?, style?, visible?, fill }`, `value` a binding and
`annotations` `{ rows, line, count?, action }` exactly when written, the first
three bindings and `action` a call.

A binding is a [delegated value](conditions.md#what-a-renderer-receives):
`{ expression, location?, chain? }`, `{ value }`, or a `{ map }` / `{ list }` of those.
A node reaches a renderer's controller with each `location`, and the controller
never serves one: a served document holds none (`@telorun/ui`'s `separateLocations`
takes them out, and lists where each expression is written, for the renderer to ask).
A value `ui` makes itself — a default column, the default failure tree, a toast's
`message` — is delivered without `location`, a property that is no identifier written as a
backtick member (``row.`first-name` ``). A `list` node carries `row`, and a `markdown`
node's `annotations` carries `row`, the schema one row is typed from, where the model
its rows come from is known, so the browser puts an `integer` property in its declared
representation; every other root is typed the same way by the node binding it (a
listing's `schema` for `row`, `values` and `form`, a form's `schema`, a query's model for
`data`, a call's input and answer shapes for `input` and `result`, a prompt's `schema`).
`error` is `Ui.RequestError`'s shape, which the renderer knows. Each of those schemas is
delivered self-contained: every reference is followed and inlined, a shape that leads
back to itself is kept finite as a local `$defs` entry (`#/$defs/S0`, numbered in the
order the shapes are met, so equal shapes are equal text), and a value type or an
untyped numeric `enum` says its plain `type` (`integer`), so `data.totals.count + 1`
over a named shape is integer arithmetic too. A `command` node's `command` is the one binding that
stays a `{ root, path }`.

There is no `action` node: a form and a button that ran one write are a `form`
node with an `onSubmit`.

A `query` node is
described in [what a query provides](query.md#what-a-renderer-receives).

A `filters` node likewise carries its whole policy: `placement` (a
[`Ui.FilterPlacementSpec`](filter-placement.md#what-a-renderer-receives), which
holds `show`, `controls` and `summary`), `apply`, `state` (`{ address, store, key? }`, `store` a
[`Ui.StateStoreSpec`](state-store.md#what-a-renderer-receives), `key` present
exactly when the bar declared `state`) and `presets` — an empty list when
there are none, a preset carrying `search` only when it sets one. `search`
(`{ pinned, default }`, `default` null when none is written) is present exactly
when [the bar has a search](filters.md#search). Each of its `fields` carries `pinned` and `control`, and
`default` only when one is declared. A default and a preset value are always a
list, whatever was written: one value is a list of one, a [value relative to
now](filters.md#values-relative-to-now) a list of one `{ unit, offset }`.

## Nodes a renderer receives

Of the nodes composites and panes answer, six have a kind of their own to
write and no element of the table above:

| `type` | Members | Is |
| --- | --- | --- |
| `chat` | `spec`, `basePath`, `header`, `placeholder`, `starters`, `show`, `buttons`, `composer`, `conversation`, `invalidates`, `style?`, `visible?` | the node [`Ui.Chat`](chat.md) provides, every member present |
| `split` | `aside` — every member of a [`Ui.Aside`](split-view.md#the-aside) present — `content`, `style?`, `visible?` | the node [`Ui.SplitView`](split-view.md) provides |
| `chart` | `chart`, `row`, `rows`, `overlays`, `weekStart`, `title?`, `description?`, `to?`, `parameters?`, `domains?`, `timeZone?`, `formats?`, `previous?`, `style?`, `visible?` | [a chart](#chart), as [`Ui.Chart`](chart.md) provides |
| `fragment` | `url`, `style?`, `visible?` | [nodes read from an address](#fragment) after the page |
| `navbar` | `title?`, `start`, `end`, `navigation`, `placement`, `visible?` | the node [`Ui.Navbar`](navigation.md#uinavbar) answers, every member but `title` present |
| `navigation-column` | `navigation`, `state`, `visible?` | the node [`Ui.NavigationColumn`](navigation.md#uinavigationcolumn) answers, `state` `null` when the open groups are kept in memory |

### `chart`

| Member | |
| --- | --- |
| `title`, `description` | texts over the roots around the node. The title is drawn above the chart in one row with its menu, as a `text` of style `subheading`, the description under it as one of style `muted`; the title is part of the accessible name of the picture, the table and the menu, and names the downloaded files. Both stand while there is nothing else to show |
| `chart` | the declaration of a `Visualization.Chart`: its `kind` under its module's own name, and its fields. A channel is a binding over `row`, a fixed value `{ "value": … }`; a text a text record, or `{ text, values }` with a binding for each placeholder; a reference the part it names |
| `row` | the JSON Schema of one row, an object schema that is whole in itself |
| `rows` | a binding over the roots around the node, yielding a list of rows |
| `previous` | a binding yielding the compared rows, as many as `rows` and in their order, `null` where a row has no counterpart. A list of another length, or none, compares nothing |
| `formats` | the `I18n.NumberFormat` of each property of a row that has one, its `suffix` a text record |
| `overlays` | `{ row, rows, marks, formats? }`, each drawn over the same axes |
| `domains` | a binding yielding the ends of the axes the declaration leaves open: `{ "<property>": { "min": …, "max": … } }`, by the property of a row the axis draws, `null` for an open end. A scale's own `domain` wins whole |
| `to` | a [destination](presses.md), its bindings over `row` and `previous` beside the roots around the node. Absent, nothing opens |
| `parameters` | the JSON Schema of each query parameter a selection may write, by name. A name without one is written as text |
| `timeZone` | a binding yielding a listed zone; the viewer's when absent |
| `weekStart` | `monday`, `saturday` or `sunday` |

A published drawing function is `{ module: { digest, name }, export, abi }`, and the outlines of a map `{ outlines: { digest, name }, key }`: files of the application, listed in the `assets` of whatever provided the node.

What is pressed opens `to` when it stands for exactly one of the chart's own `rows`: a bar, a point, a line of a table. Beside a `PointSelection` the press asks which of the two is meant.

A selection is judged against `parameters` before the address changes. An end of a brushed range is first moved to the nearest value its type holds: a whole number for `integer`, a midnight in the chart's zone for `format: date`. A value the parameter does not take is `ERR_UI_CHART_SELECTION_INVALID`, shown above the chart until the next selection; the address stays, and of a range neither end is written.

```json
{
  "type": "chart",
  "row": { "type": "object", "properties": { "region": { "type": "string", "title": "Region" }, "revenue": { "type": "number", "title": "Revenue" } } },
  "rows": { "expression": "data.regions", "chain": { "root": "data", "path": ["regions"] } },
  "chart": {
    "kind": "Visualization.Plot",
    "marks": [
      {
        "kind": "Visualization.BarMark",
        "x": { "expression": "row.revenue", "chain": { "root": "row", "path": ["revenue"] } },
        "y": { "expression": "row.region", "chain": { "root": "row", "path": ["region"] } }
      }
    ]
  },
  "domains": { "value": { "revenue": { "min": 0, "max": null } } },
  "to": {
    "type": "navigate",
    "href": {
      "path": { "value": "/regions/{region}" },
      "pathParams": { "region": { "expression": "row.region", "chain": { "root": "row", "path": ["region"] } } },
      "queryParams": {}
    }
  },
  "parameters": { "region": { "type": "string" } },
  "formats": { "revenue": { "unit": "EUR", "decimals": 0 } },
  "overlays": [],
  "weekStart": "monday",
  "fill": false
}
```

### `fragment`

Nodes the page does not hold when it is delivered: the renderer reads them from `url` and draws them where the fragment stands.

```json
{
  "type": "fragment",
  "url": {
    "path": { "value": "/api/layout" },
    "pathParams": {},
    "queryParams": { "region": { "expression": "query.region", "chain": { "root": "query", "path": ["region"] } } }
  },
  "fill": false
}
```

`url` is an address like a query's, under the application's own mount. One that leads elsewhere is refused before anything is sent, and so is a redirect to another origin. It is read with `GET` and answers

```json
{ "children": [{ "type": "text", "text": { "text": "Hello", "context": null, "lang": "en", "computed": false }, "fill": false }] }
```

**What the answer holds** is nodes of `Ui.SpecNode`, as a page's document would:

- A binding reads the roots around the fragment: the page's `query` and `params`, and where it stands in a `query` node that node's `query`, `data` and `error`. A `query` node of the answer brings its own, a form its values.
- A text is a text record, already in the viewer's language.
- `fill` and every other required member is written. Nothing completes an answer. A size is a step or `null`.
- A destination is written as an address, whose path may name a page instead: see below.
- A component, a drawing function and a file are drawn only when the application serves them, which it does for whatever it published when it started. An answer cannot bring a script of its own.
- A `fragment` in an answer is read in turn.

**What cannot be drawn is refused where it stands**, and the nodes beside it are drawn: an unknown `type` or a node without the members it needs is `ERR_UI_NODE_INVALID`, a component written against another contract `ERR_UI_COMPONENT_ABI_UNSUPPORTED`, one the application does not serve `ERR_UI_COMPONENT_LOAD_FAILED`. A file named by anything but its SHA-256 digest and its path below it, such as one holding `..`, is requested from nowhere: `ERR_UI_NODE_INVALID`, or `ERR_UI_COMPONENT_LOAD_FAILED` for the drawing function or the outlines of a chart.

**While it is read** the fragment is one of four things:

| | |
| --- | --- |
| loading | no answer yet, and a loading notice in its place |
| idle | the answer drawn |
| stale | the last answer still drawn while a changed address is read; or when reading the same address again failed, with the failure and when the answer was read beneath it |
| failed | no answer to draw, and the failure in its place |

A 401, 403, 404 or 410 leaves the failure alone: the viewer may no longer see the nodes, or they are gone, and they are not drawn again while the next address is read. So does the failure of a changed address, whose last answer was to another question.

**Each request says where the application stands**, in the header `Telo-Mount-Path: /admin`, left out at the root. A route answering nodes takes that path off the front of its own request path, at a `/`, before it writes an address; a path not beginning with it had it removed by a proxy, and is used as it is. The route answers `Vary: Telo-Mount-Path`. So an application served under a prefix needs no setting, and every address in an answer is written as if it stood at the root.

**A link names its page**, since only the application knows where a page is served:

```json
{ "path": { "page": "Shop.orderPage" }, "pathParams": { "orderId": { "expression": "row.id", "chain": { "root": "row", "path": ["id"] } } }, "queryParams": {} }
```

`page` is the name of the module declaring the page and the page's own; a router's name stands for its page at `/`. A name the application serves at no address, or gives two pages, is `ERR_UI_PAGE_UNROUTED` where the link stands.

A changed address reads again and cancels the read it replaces. A node equal to one drawn before stays as it is, with what it holds, wherever the new answer puts it. A changed `grid` is updated in place, and the cells whose content is still in it stay the same way.

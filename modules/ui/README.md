# UI

A vocabulary for user interfaces written as data. A page is a tree of nodes:
layout, text, links, images, and **composites** — a listing of a REST
collection's records, a form over a data model, a button that runs a mutation and
draws its answer, a filter bar, a custom component. This
module holds the vocabulary and the controllers that resolve it; it ships no
code for a browser. A renderer, such as [`ui-react`](https://hub.telo.run/module/oci/ghcr.io/telorun/ui-react/),
turns what it produces into a web application.

## Why use this

- **The interface is checked with the rest of the manifest.** A column reads a
  property of the row model through a typed expression, so renaming the property
  is an error at `telo check`, not a blank cell in production.
- **Derived by default.** A listing with no layout is a table showing the
  model's properties;
  a form with no fields edits every property a control can enter; a filter bar
  with no fields shows every filter the collection accepts. Adding a property
  changes nothing you have to edit.
- **A screen offers only what its API accepts.** A
  [collection](https://hub.telo.run/module/oci/ghcr.io/telorun/data-model/) declares the filters, sorts
  and facets its list takes, and listings and filter bars are drawn from that
  declaration, never from a guess about the row's types.
- **Related records by name.** Where a collection's property points at another
  collection's records, a listing shows the related record's label, a filter
  bar offers the related records — optionally only those present, with counts
  — and a form enters it with a picker, from one relation the source
  declares once; a collection's `label` names its records wherever it is
  pointed at, and its `query.search` makes the choices searchable.
  `Ui.CollectionPresentation` is replaced by the source; `telo migrate`
  rewrites it.
- **One collection, any layout.** A listing's records are drawn as a table, a
  list, cards, a kanban board, a calendar, a timeline or a tree — another one
  on narrow screens — with paging, sorting, labels, create and edit buttons and row actions
  declared once. A layout grouping, spanning or nesting by something the API
  cannot filter by is refused by `telo check`, and another module adds a layout
  without changing this one. A table column `{ kind: Ui.FieldColumn, field: blocked }` or a layout's
  `fields` edits a property where it is shown, judged before the app runs
  against what the collection's update shape accepts, whichever module's field
  kind draws it.
- **One read, drawn in several places, with a structured input.** A `Ui.Query`
  is a read declared once: the signed-in account in the layout's header and in
  the page body is one request and one answer, not two that can disagree. A
  query can send a record — a period with two dates and a few options — as a
  `QUERY` (or `POST`) body composed from the page's address, checked by
  `telo check` against the model the route declares, and it reads again when
  that body changes. A `Ui.QueryView` draws the answer.
- **Pages keyed by an ID.** A page's path may hold variables (`/plans/{id}`),
  read anywhere on the page as `params` — by its queries, its listings'
  sources and the views it places, a library's included — and a read of a
  variable the placing page lacks is refused by `telo check`. Queries and
  listings can also read again on a timer (`reloadEvery`), keeping what is
  loaded and drawn.
- **Any piece stands anywhere.** A text, a table, a form, a navigation bar and
  another module's component are [elements](docs/elements.md) placed the same
  way, each reading the data bound where it stands, so a list's cell can hold a
  badge, a link or a component of your own.
- **Mutations bound to what is on screen.** A `Ui.Button` runs a mutation with
  inputs taken from the page's variables and the data it reads, a `Ui.Prompt` asking
  the person for the rest — an input the mutation requires that is neither bound
  nor read from the prompt is refused by `telo check`. A `Ui.Markdown` draws text the page
  reads with such a control on each item the server names in it, and a `Ui.Time`
  draws a date relative to now ("3 hours ago") or in the viewer's own
  zone. Filter defaults and presets may be relative to now (a day ago, this
  week), counted in the delivered zone on the page's server clock.
- **Date ranges with shared presets.** A date range field in a form and a date
  range filter in a filter bar offer named periods
  — this week, last month, a half-year, a fixed pilot, all time — from one
  `Ui.DateRangePresets` list every control shares, resolved against the page's
  server clock in the delivered time zone, kept by name so "this week" is the
  current week on the next visit, with arrows stepping to the next period, a
  longest allowed range, week numbers, and pins and a default each viewer
  chooses. Over a `date-time` property the filter asks for whole days from
  midnight in the viewer's zone, half-open across a daylight-saving change, or for the
  last minutes or hours.
- **Pages are held by routers.** A page router lists its pages, mounts other
  routers under a prefix and draws one layout around everything in it, so a
  library's feature of several pages is one mount, and a link by reference
  follows a page to wherever it is mounted.
- **Chrome is a layout a router draws.** A page draws its own nodes; the
  header, the fold-out sidebar and the footer around it are the layouts of the
  routers holding it, nested outermost first, evaluated per request so a menu
  follows a sign-in or a role. Each piece of chrome is a pane — a navigation
  bar, a navigation column, or a pane kind of another module.
- **Navigation names pages, never paths.** A navigation pane's tree holds
  pages, links, nested groups and the menus of other routers, each with an optional icon — a menu bar with
  dropdowns, a column folding to a rail of icons in a sidebar, a menu button
  with a drawer or a bottom tab bar on a phone — and a page an entry names
  with no title, or with a variable in its path, is refused by `telo check`.
- **A record's form is a page, opened like any other.** A form says which
  collection and stored record it edits, what it starts from, what happens
  after it saves and whether leaving with unsaved input asks first; a listing's
  `create` and `edit` are presses opening those pages in a surface — a dialog,
  a drawer, a popover, in line or a panel beside the list — with an address to
  link to and a replacement for narrow screens, and a link to the same page
  opens it as a page of its own.
- **How a filter bar behaves is declared too.** A text search over the
  properties the collection declares, which filters are on show, where the
  controls sit, how each is entered, when a change applies, what it starts from
  and whether the choice survives a reload or travels in a link are keys of the
  bar, checked like the rest. A filter drawn its own way — a date range, or a
  filter kind of another module — is a kind judged against the collection with
  no change to `ui`.
- **What could not be drawn is refused when the manifest is checked.** A form
  or a prompt listing a property no control can enter
  (`UI_FIELD_UNSUPPORTED`), a field kind whose control or options do not fit
  its property — judged by the kind itself, from whichever module it comes —
  a form clearing its answer on a property its model does not have
  (`UI_FORM_CLEAR_UNKNOWN_PROPERTY`), kept state naming a property that is
  never kept (`UI_STATE_FIELD_NOT_KEPT`), an autosave over a `POST`
  (`UI_FORM_AUTOSAVE_NOT_IDEMPOTENT`) and one sending files
  (`UI_FORM_AUTOSAVE_FILE_UNSUPPORTED`) are reported by `telo check`, and
  refused again by the resource itself for a manifest that never passed it.
- **A form uploads files.** A file field picks one file or several — the model
  decides — with a button or a dropzone, takes files dropped anywhere on the
  page, and checks their media types and size in the browser; a mutation whose
  input holds a file is sent as multipart form data, one part per property. A
  file below the top of a record, or in a record editor's write, is refused
  before deploy.
- **A write is declared once and run from anywhere.** A `Ui.Mutation` is the
  request — the record it takes, the route, the reads it invalidates, whether
  its calls run in order — and draws nothing; a row, a button, a markdown
  annotation, a layout's move and a form each run it, asking first with a
  `Ui.Prompt` where the person must enter something.
- **An operation's answer is drawn as content.** A call draws a success as its
  `result` tree and anything else as its `failure` tree where it ran, then
  reads again the queries and listings the mutation invalidated and runs its
  `onSuccess` effects in order — to another page, opening one over the
  current page, closing the surface, or posting a toast — and, when it fails,
  its `onFailure` effects.
- **A preview follows its inputs; a draft saves itself.** A query or listing
  names a `Ui.Form` placed anywhere on the page and reads the form's settled,
  valid record as `form`; a form's `autosave` sends a replacing write as the
  values settle and a form with an `onSubmit` publishes it, checked against the
  mutations' input models before anything is sent.
- **What is drawn can depend on data, declared as data.** A node's `visible` is a
  boolean CEL expression the browser evaluates, checked against the roots and the
  functions the renderer supplies before the app runs, while `when` decides on the
  server what is delivered at all. A function the browser cannot run (`sha256`,
  `now()`) is refused by `telo check`.
- **Every word on screen can be translated.** Labels, headings, presets, a
  model's titles and enumeration labels are texts in the module's `lang:`, and
  `ui`'s own texts — "Save", a pager's range, each validation message — are
  declared by key and ship translated into 14 languages; a heading over data names its values
  (`{ text, values }`), so a plural is chosen in the page, and a placeholder
  nothing fills is refused by `telo check`.
- **Nothing is reachable only through a shortcut.** Whatever a higher-level
  kind produces can be written by hand in this vocabulary.
- **A backend module can describe its own interface** without depending on any
  renderer.

## Kinds

| Kind | Purpose |
| --- | --- |
| [`Ui.Page`](docs/page.md) | One page of an application: its address — variables included — its title and its nodes, delivered per request. |
| [`Ui.PageLayout`](docs/page-layout.md) | The chrome around a page: a header, a fold-out aside and a footer, delivered per request. |
| [`Ui.Router`](docs/router.md) / [`Ui.PageRouter`](docs/router.md#uipagerouter) | The pages an application serves: the abstract any holder of pages extends, and the kind that lists pages, mounts other routers under a prefix, draws a layout and offers a menu. |
| [`Ui.Navbar`](docs/navigation.md#uinavbar) | A navigation bar: a title and a navigation tree drawn by its placement, with nodes before and after it. |
| [`Ui.NavigationColumn`](docs/navigation.md#uinavigationcolumn) | A navigation tree as a column, folding to a rail of glyphs in an aside, its open groups kept between visits. |
| [`Ui.Pane`, `Ui.NavigationPane`](docs/pane.md) | The contracts every piece of chrome, and every one drawing a navigation tree, answers through. |
| [`Ui.HeaderNavigation`, `Ui.OverlayNavigation`, `Ui.TabBarNavigation`](docs/navigation.md#placements) | How a navigation bar draws its tree: a menu bar in the header with dropdowns and submenus, the whole tree behind a menu button, or a bottom tab bar. |
| [`Ui.NavigationPlacement`, `Ui.CompactNavigationPlacement`](docs/navigation.md#placements) | The contracts every navigation placement, and every one suiting a narrow screen, provides through. |
| [`Ui.FileIcon`](docs/icons.md#uifileicon) | An icon drawn from an image file of your own, in the colour of the text beside it. |
| [`Ui.Icon`](docs/icons.md#uiicon) | The contract every icon provides through: the one image file its glyph is drawn from. |
| [`Ui.View`](docs/view.md) | One node tree, placed wherever it is needed. |
| [`Ui.Query`](docs/query.md) | A declared read that draws nothing: the shape of an answer, its address, an optional structured request body (`QUERY` or `POST`) built from the page's parameters, and when it is read again. A [`Ui.QueryView`](docs/nodes.md#query-views) draws one query's answer — a sign-in gate, an account panel, a report — and nodes drawing the same query share one read. |
| [`Ui.Listing`](docs/listing.md) | A collection's records read page by page, sorted, labelled, opened, acted on and deleted, drawn by a layout. |
| [`Ui.TableLayout`](docs/listing-layouts.md#uitablelayout) | A listing drawn as a data grid. |
| [`Ui.TableColumn`, `Ui.ValueColumn`, `Ui.ComponentColumn`, `Ui.FieldColumn`](docs/listing-layouts.md#uitablelayout) | The contract every table column answers through, and the three columns of `ui`: a value, a component drawn per row, and a property edited in place. |
| [`Ui.ListLayout`, `Ui.CardLayout`](docs/listing-layouts.md#uilistlayout) | A listing drawn as a list or feed, or as cards or a gallery. |
| [`Ui.BoardLayout`](docs/listing-layouts.md#uiboardlayout) | A listing drawn as a kanban board, a column per value of a property, records moved between columns. |
| [`Ui.CalendarLayout`, `Ui.TimelineLayout`](docs/listing-layouts.md#uicalendarlayout) | A listing drawn on a calendar, or as bars along time in lanes, records rescheduled by a move. |
| [`Ui.TreeLayout`](docs/listing-layouts.md#uitreelayout) | A listing drawn as a hierarchy over a relation of the collection to itself. |
| [`Ui.ComponentLayout`](docs/listing-layouts.md#uicomponentlayout) | A listing drawn by a browser component of your own, over the reads it declares. |
| [`Ui.ListingLayout`](docs/listing-layouts.md#uilistinglayout) | The contract every listing layout answers through, judging its own fit to the listing using it. |
| [`Ui.CollectionSource`](docs/collection-source.md) | What a screen works on: a collection, the URL of its list endpoint and how the records its properties point at are shown. |
| [`Ui.CollectionEndpoint`](docs/collection-endpoint.md) | A collection at an address, literal, filled from the page's path variables or computed; what a relation or a picker reads. |
| [`Ui.ConversationSource`](docs/conversation-source.md) | A conversation endpoint as the browser reaches it: the declared conversation and the URL its routes are served under. |
| [`Ui.Chat`](docs/chat.md) | A full AI chat on a page: streamed replies, reasoning, tool calls and approvals, a subagent's steps inside its card, attachments and branches, background tasks with a Stop button, following a query parameter of the page so a listing of conversations beside it chooses the one shown, or opening the caller's latest, and sending what the page knows with each message. |
| [`Ui.SplitView`](docs/split-view.md) | A fold-out side panel beside the main content: an aside that folds away, remembers the choice, and opens in a drawer or dialog on a narrow screen. |
| [`Ui.Chart`](docs/chart.md) | An interactive chart of the rows a page reads, of any kind `visualization` declares: tooltip, legend toggles, zooming and selecting into the page address, keyboard reading, a table alternative, CSV and SVG downloads. |
| [`Ui.Form`](docs/form.md) | A form over a data model: a collection's record editor, a form running a mutation on submit or as its values settle, or a free-standing one whose values queries and listings follow — kept in the page's own address, where it says so. |
| [`Ui.Mutation`](docs/mutation.md) | A write declared once — the record it takes, the request, the reads it invalidates — and run from a row, a button, an annotation, a layout's move or a form. |
| [`Ui.Prompt`](docs/mutation.md#asking-first) | The dialog a call opens to ask for entries before its write runs, read by the call's inputs as `prompt`. |
| [`Ui.Effect`](docs/presses.md#effects) | The contract of what happens once a write answers; `Ui.Destination`, `Ui.Toast` and `Ui.Close` are effects. |
| [`Ui.Toast`, `Ui.Close`](docs/toasts.md) | A notification posted once a write answers — with a link and an Undo or Retry button, announced and translated — and the closing of the surface the write was pressed in. |
| [`Ui.InputField`, `Ui.ChoiceField`, `Ui.PickerField`, `Ui.DateRangeField`, `Ui.ParsedTextField`, `Ui.ObjectField`, `Ui.RepeaterField`, `Ui.UnionField`, `Ui.KeyValueField`, `Ui.FileField`](docs/field-kinds.md) | A form's or a prompt's fields: a named control, a choice or a picker over options read from an API, a date range with presets, a structured value edited as text through two routes of the application, an object property entered as a nested record over a model of its own, a list or a map of records entered as rows of nested fields that are added, removed and moved, a value of one of several record shapes entered by a chooser and the chosen shape's fields, a map entered as key–value rows, one file or several picked or dropped. |
| [`Ui.DateRangePresets`](docs/date-range-presets.md) | A shared list of named periods a date range offers, with the pins, the default and the week start, and where each viewer's own pins are kept. |
| [`Ui.Field`](docs/field-kinds.md#uifield) | The contract every field kind answers through, judging its own fit to the model it is placed in. |
| [`Ui.controlFits`, `Ui.fileCardinality`, `Ui.neverKept`](docs/field-kinds.md#uifield) | Functions a field kind of any module judges a property with: whether a control fits it, how many files it holds (`'one'`, `'many'` or `null`), and whether a record never keeps it. |
| [`Ui.CollectionOptions`](docs/field-kinds.md#option-sources) | A field's options, read, searched and labelled through the collection contract. |
| [`Ui.EndpointOptions`](docs/field-kinds.md#options-from-a-route) | A field's options, searched and paged by a route of your own. |
| [`Ui.OptionSource`](docs/field-kinds.md#option-sources) | The contract every source of options provides through. |
| [`Ui.Navigate`, `Ui.OpenPage`](docs/presses.md) | Where a link, a menu item, a column, a related record, an option, a navigation entry or a success effect goes: to an address, or to a page opened over the current one in a dialog or a drawer. |
| [`Ui.Destination`](docs/presses.md#destinations) | The contract every destination provides through, reading the values bound where it is written. |
| [`Ui.Dialog`, `Ui.Drawer`, `Ui.Popover`, `Ui.InlineSurface`, `Ui.Panel`](docs/surfaces.md) | Where an opened page appears: over the page, anchored to what was pressed, in line, or beside the nearest composite. |
| [`Ui.Surface`, `Ui.Overlay`, `Ui.ViewportOverlay`](docs/surfaces.md#the-abstracts) | The contracts every surface, every floating one, and every one placed against the viewport — what a narrow viewport uses — provides through. |
| [`Ui.Filters`](docs/filters.md) | A filter bar over the listings it contains. |
| [`Ui.Filter`, `Ui.DateRangeFilter`](docs/filter-kinds.md) | A filter of a bar drawn its own way, and the one `ui` ships: a range of days with shared presets. |
| [`Ui.AbovePlacement`, `Ui.AsidePlacement`, `Ui.CollapsiblePlacement`, `Ui.OverlayPlacement`, `Ui.SearchBoxPlacement`](docs/filter-placement.md) | Where a filter bar's controls sit: above its content, beside it, folded behind a toggle, in an overlay, or gathered into one search box. |
| [`Ui.FilterPlacement`, `Ui.FoldingFilterPlacement`](docs/filter-placement.md) | The contracts every placement, and every one that folds — what a narrow viewport uses — provides through. |
| [`Ui.LocalStore`, `Ui.SessionStore`](docs/state-store.md#stores) | Where a filter bar's or a form's values, a navigation column's open groups and an aside's fold are kept between visits. |
| [`Ui.StateStore`](docs/state-store.md#stores) | The contract every store provides through. |
| [`Ui.Component`](docs/component.md) | A custom browser component, its properties typed from the place it is drawn in, an address among them checked and received resolved. |
| [`Ui.ComponentExport`](docs/component-export.md) | Publishes a component a module ships. |
| [`Ui.DesignTokens`](docs/design-tokens.md) | The brand: colours, radii, spacing, shadows, type sizes, control heights, typefaces and a page's measure and inset by name, read by any renderer's theme. |
| [`Ui.Size`](docs/sizes.md) | The five steps, `xs` to `xl`, a control is drawn at, written as `size` on the elements that draw controls. |
| [`Ui.Defaults`](docs/defaults.md) | What an application sets for the presentation members an element leaves out: the application-wide control step and one entry per element. |
| [`Ui.Element`](docs/elements.md) | The contract of anything that can stand in a node tree, from this module or another. |
| [`Ui.Placement`](docs/elements.md#placing-an-element-uiplacement) | Places an element under a style, a condition or `fill` it does not take itself. |
| [`Ui.Card`](docs/nodes.md#cards) | A padded, framed section: a KPI tile, a panel, a form with its heading, pressed as a whole where it says so. |
| [`Ui.Box`, `Ui.Stack`, `Ui.Columns`, `Ui.Grid`, `Ui.Bar`, `Ui.Tabs`, `Ui.Collapsible`](docs/nodes.md) | Layout: a group, its children one under another or side by side, [cells of a twelve-column grid](docs/nodes.md#grid), a bar of three regions, content under tabs, [content under a title that folds it](docs/nodes.md#collapsible-content). |
| [`Ui.Text`, `Ui.Badge`, `Ui.Link`, `Ui.Menu`, `Ui.Image`, `Ui.Svg`, `Ui.Markdown`](docs/nodes.md) | Content written in the manifest or read as Markdown. |
| [`Ui.Value`, `Ui.Time`, `Ui.List`, `Ui.QueryView`](docs/nodes.md#values-and-lists) | Data on the page: one value, a date or a time, the rows of a list, and the answer of a query the others read. |
| [`Ui.Button`, `Ui.CommandButton`](docs/nodes.md#buttons) | A button running a mutation, and one running a command of the place it is in. |
| [`Ui.Composite`](docs/composite.md) | The contract of a piece of interface with its own configuration, resolved once. |
| [`Ui.Translations`](docs/texts.md#uis-own-texts) | A translation of `ui`'s own texts — loading, save, a pager's range, each validation message — into one language, by key; `ui` exports one per language it ships (`Ui.germanTranslations`, `Ui.polishTranslations`, …). |

A navigation tree, `Ui.Navigation` with its entries (`Ui.NavigationPage`, `Ui.NavigationLink`, `Ui.NavigationGroup`, `Ui.NavigationMenu`, or a `Ui.NavigationEntry` of another module), the
panes drawing one and the defaults `ui` fills are in [Navigation](docs/navigation.md);
the pane contract — where a pane is resolved, the files it lists, the
`request` it reads — in [Panes](docs/pane.md); the fold-out column a split view
and a layout share, `Ui.Aside`, in [Ui.SplitView](docs/split-view.md#the-aside);
the routers holding an application's pages and mounting one another,
`Ui.Router` and `Ui.PageRouter`, in [Router](docs/router.md), and the layout a
router draws around its pages in [Ui.PageLayout](docs/page-layout.md).
Which fields are texts, a text over data (`Ui.BoundText`), `ui`'s own texts and their translations, and what a renderer translates are in [Texts and translation](docs/texts.md).
The node vocabulary and the style list are in [Nodes](docs/nodes.md); where a
press goes, the roots a destination reads, and a pressed region or record —
`Ui.Press` — in [Presses and destinations](docs/presses.md);
`when`, `visible`, `Ui.Condition`, `Ui.Enablement`, `Ui.Renderer`, `Ui.QueryParameters` and the
form-validation profile `Ui.Match` are in [Conditions](docs/conditions.md). What a
collection source speaks is [the collection contract](https://hub.telo.run/module/oci/ghcr.io/telorun/data-model/),
what a query's speaks is [the record contract](docs/record-contract.md), and
what a mutation's speaks is [the mutation contract](docs/mutation-contract.md).
A renderer's controller addresses browser files through the module's code
entry, [`@telorun/ui`](docs/composite.md#for-a-renderers-controller-telorunui).

## Example

```yaml
kind: Telo.JsonSchema
metadata: { name: Todo }
schema:
  type: object
  required: [id, text]
  properties:
    id: { type: integer }
    text: { type: string, title: Task, minLength: 1 }
    isDone: { type: boolean, title: Done }
    dueOn: { type: string, title: Due, format: date }
---
# What a form sends: the record without its key.
kind: Telo.JsonSchema
metadata: { name: TodoInput }
schema:
  type: object
  required: [text]
  properties:
    text: { type: string, title: Task, minLength: 1 }
    isDone: { type: boolean, title: Done }
    dueOn: { type: string, title: Due, format: date }
---
kind: DataModel.Collection
metadata: { name: todoCollection }
model: !ref Todo
schemas: { create: !ref TodoInput, update: !ref TodoInput }
query:
  filters:
    - { property: text, operator: contains }
    - { property: isDone, operator: eq }
  sort:
    - { property: dueOn }
---
kind: Ui.CollectionSource
metadata: { name: todosSource }
collection: !ref todoCollection
basePath: /api/todos
---
kind: Ui.Listing
metadata: { name: todos }
model: !ref Todo
source: !ref todosSource
rowStyle:
  by: !cel "row.isDone"
  cases: { "true": muted }
create:
  to: { kind: Ui.OpenPage, page: !ref newTodoPage }
delete: true
---
# The page `create` opens: a dialog over the list, or a page of its own at /todos/new.
kind: Ui.Page
metadata: { name: newTodoPage }
path: /todos/new
title: New task
children:
  - { kind: Ui.Text, text: New task, style: title }
  - { kind: Ui.Form, model: !ref TodoInput, record: { source: !ref todosSource } }
```

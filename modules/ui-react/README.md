# UI React

Serves a [`Ui`](https://hub.telo.run/module/oci/ghcr.io/telorun/ui/) interface as a web application. `UiReact.App`
is a mount: put it on an `Http.Server` and the pages its router holds become a
working application — navigation, listings, forms, filters, buttons that
run an operation and draw its answer, swappable themes — drawn in the browser
by a React renderer this module ships prebuilt.

## Why use this

- **No frontend build.** Pages are data; one renderer interprets them. There
  is no generated code and nothing to compile per application.
- **Per-request pages.** A node's `when:` and its text may read the request's
  headers, so a role or a tenant decides what a page shows.
- **Pages keyed by ID.** A page path's `{name}` segment is a
  [variable](docs/app.md#routing) its nodes read as `params`, so `/plans/{id}`
  reads one plan; another ID draws the page afresh.
- **Pages grouped in routers.** The application serves one [router](docs/app.md#pages)
  of pages; a router mounts other routers under a prefix, so a library's feature
  of several pages is one mount, and a link by reference follows a page to
  wherever it is mounted.
- **Chrome you arrange.** The [layouts](docs/app.md#layouts) of the routers
  holding a page, nested outermost first, are a
  header, an aside and a footer around it — a navbar with a menu bar
  of dropdowns and submenus, a navigation column folding to a rail of icons
  that remembers its open groups, below the breakpoint a menu button opening a
  drawer or a bottom tab bar — written as data, naming pages by reference so a
  library's pages join it unchanged. A page in a router of its own can take a layout of its own or
  none, and every page a link, navigation entry or address names is checked to
  be one a router of the application holds, before it runs. An entry's [icon](docs/app.md#icons) is drawn in the colour of
  its text, so a theme colours it as it colours text.
- **Data on page load, shared, drawn by condition.** A `Ui.QueryView` draws a
  [`Ui.Query`](https://hub.telo.run/module/oci/ghcr.io/telorun/ui/) when it is
  drawn — a loading state first, a failure state for a refused read — and every
  node drawing the same query, in the page, the layout's header or anywhere
  else the mount serves, shares one request and one answer. A query with a
  body sends it by `QUERY` or `POST`, built from the page's query parameters
  and path variables, and is read again when the body changes, on window
  focus, on a timer (`reloadEvery`, keeping what is drawn) or when a request
  inside one of its nodes answers 401, so a sign-in gate is a query and a
  condition. A node's `visible`
  is decided in the browser over the answer, the page's query parameters or a
  form's values with the running telo's own CEL engine; hidden content, a tab
  once chosen included, keeps what it holds, requests nothing and reads again
  when it is shown, and a value that cannot be computed is
  drawn as a quiet [`value-error`](docs/app.md#outcomes), logged once.
- **Operations that answer in place.** A mutation is declared once and run from
  anywhere: a row, a [`button`](docs/app.md#buttons) bound to the page's data, a
  control on an item of [Markdown text](docs/markdown.md#annotations), a layout's
  move or a form. Each call draws its answer, or why it failed, where it ran; a
  prompt asks for entries and holds the record whole to the input model before
  sending. A success reads again the queries and listings it invalidated, then
  runs its effects in order — moving the page, or opening one — and a serial
  mutation's calls run one after another.
- **Times as people read them.** A [`time`](docs/app.md#times) draws "3 hours
  ago" with the exact time on hover, kept current while shown, or a date in
  the viewer's language and zone.
- **Swappable themes, separate brand.** An application picks its look with one
  reference — [`theme: !ref UiReact.defaultTheme`](docs/theme.md), or a theme
  another module publishes — and its brand with [`Ui.DesignTokens`](https://hub.telo.run/module/oci/ghcr.io/telorun/ui/)
  under `tokens:`, so changing one keeps the other. A theme may also draw its
  own selects, menus and dialogs, and is held to the renderer's contract by
  [`ui-react-conformance`](https://hub.telo.run/module/oci/ghcr.io/telorun/ui-react-conformance/) from its own tests.
- **Contained or full-width pages.** A page is drawn within the look's measure,
  centred, or across all the room beside the navigation — chosen for the whole
  application (`defaults.elements.page.width`, `full` without one) or per page (`width`), the measure and the inset
  design tokens (`width.page`, `space.page`); a layout's header content is inset
  against the application's width, lining up with a contained page drawn with no
  aside beside it, under every theme, or spans the bar (the layout's `width`).
- **Styling is a published contract.** Every element carries a stable part
  name; your stylesheet is applied last and always wins.
- **Controls behind a contract.** Every interactive leaf — text boxes, choices,
  lists, dialogs, menus, navigation, tabs, tooltips, toasts, glyphs — is drawn through
  one published
  [controls contract](docs/controls-abi.md), with its behaviour as data and an
  interpreter to check an implementation against it; the built-ins are its
  reference implementation.
- **Accessible controls.** Dialogs trap the focus and close on Escape, choice
  lists and checkboxes work from the keyboard, toasts are announced and
  reached with F8 without closing what is open, and icon buttons are named —
  in a light and a dark scheme that follow the viewer's system.
- **Forms open where the manifest says.** Every [surface](https://hub.telo.run/module/oci/ghcr.io/telorun/ui/)
  is drawn — dialog, drawer, popover, inline, panel, page — with an open form
  in the address, a replacement below a breakpoint, and a question before
  unsaved input is lost.
- **Fields that keep up with the viewer.** Every [field kind](https://hub.telo.run/module/oci/ghcr.io/telorun/ui/)
  is drawn — named controls, choices and pickers over options read, searched
  and labelled from an API, date ranges with shared presets, pins and a calendar,
  labelled groups — checked against the model as values are entered, and kept
  in the address or a store between visits.
- **Listings that keep their place.** A [`Ui.Listing`](https://hub.telo.run/module/oci/ghcr.io/telorun/ui/)
  is drawn as a table, a list, cards, a kanban board, a calendar, a timeline
  or a tree — read as its layout's read plan says, and paged by a pager, a
  "Load more" button or infinite scroll, drawing only the pages in view. A
  card dragged to another column, an event to another day or a record under
  another parent runs the layout's move, with a "Move to" menu as its keyboard
  path. A column or a record's `fields` can be [edited where they are shown](docs/app.md#inline-fields),
  each control sending a one-member `PATCH`. A write anywhere
  on the page reloads every listing of that collection without losing the
  viewer's place, an open form or what it holds, and a related record is shown
  by its label, looked up in batches. [How listings behave](docs/app.md#listings-and-filter-bars).
- **Filter bars as declared.** Every [placement](https://hub.telo.run/module/oci/ghcr.io/telorun/ui/)
  and every control is drawn — a bar above or beside the list, folded behind
  a toggle or in an overlay; chips, switches, sliders, tags, presets — and the
  chosen filters are kept [in the address or the browser's
  storage](docs/urls.md#filter-state) when the bar says so. A filter over a
  related record offers those records by name, and can offer only the values
  present under the other filters, each with its count.
- **Operations without a script.** A form with an `onSubmit` is a form and a
  button: the record is checked in the page against the mutation's input model,
  sent, and the lists the write declares are drawn from the answer — links
  included. A listing offers the same operations on each record, with a question
  first where one is declared.
- **Live preview and autosave.** A [query](docs/urls.md#queries) that names a
  form reads again as the form's settled, valid values change, wherever on the
  page the two are placed; a form with an `autosave` saves a draft as it is
  edited — one write at a time, newest values last, a retry button after a
  failure — and asks before it is left unsaved.
- **Files are uploaded from a form.** A file field takes one file or a list, by
  a picker button or a dropzone and by files dropped anywhere on the window;
  each file is checked in the page for its media type and size before it is
  taken, and the form is sent as `multipart/form-data` when its mutation says so.
- **Lists are entered, not just shown.** A list property is a group of options
  or typed tags, in every form.
- **Lists and maps of records are entered row by row.** A repeater field draws each
  record as a row of its own fields, with buttons to add, remove and move rows and,
  for a map, a key box that is checked and never empty or repeated; a member no
  field enters is sent back as it was read, and a refusal naming a row's field
  is drawn on it. In a record's cell it opens in a popover like any other nested field.
- **One of several shapes is chosen, then entered.** A union field draws a
  chooser and the chosen variant's fields; what was typed in each variant is kept
  while switching, only the chosen one is checked and sent, and a stored variant
  the form does not offer is shown read-only and saved unchanged.
- **Served in the viewer's language.** Every text — page titles, labels, a
  model's titles and enumeration labels, the renderer's own texts — is
  translated on the server through the application's `translations:` block, in
  the language the HTTP server negotiated for the request, the browser choosing
  plural forms and formatting numbers; one copy of each document is kept per
  served language, with `Content-Language` and `Vary` set.
- **Markdown, drawn safely.** A [`markdown` node](docs/markdown.md) draws
  CommonMark with tables, task lists, strikethrough and autolinks as
  elements — raw HTML is text, a link or image failing the address rule is
  plain text — with highlighted code blocks and a copy button, from a chunk
  fetched only when a page draws one; the items a server names in it carry
  [controls](docs/markdown.md#annotations) on the blocks they start on.
- **On other sites too.** A page is [framed or opened from a corner
  button](docs/embedding.md) by the sites `frameAncestors` lists, told who is
  signed in by the host page, and gives everyone else a visitor identity that
  lasts across visits.
- **A chat, drawn from what the endpoint offers.** A [`chat` node](docs/chat.md)
  is a full client of the conversation contract — streamed replies, reasoning,
  tool calls, subagents' steps, approvals, attachments, branches, background tasks and the turns the
  server starts for them — whose upload control exists only
  when the node's spec offers it, and which follows a query parameter of the page,
  so a listing of conversations beside it chooses the one shown.
- **A fold-out side panel that never unmounts.** A `split` node draws an aside
  beside its content, folding away on request, kept between visits, and moving
  into a drawer or dialog below the breakpoint with its state — a listing on
  page 2 stays on page 2 — and starting no request while it is out of sight.
- **An open seam.** A module ships its own React components, and they get
  navigation, requests and refresh from the host — and its own listing layouts
  (a map, a seat plan), given the records the renderer reads under the
  [layout contract](docs/layouts-abi.md).

## Kinds

| Kind | Purpose |
| --- | --- |
| [`UiReact.App`](docs/app.md) | An application served from one router of pages, mounted on an HTTP server. |
| [`UiReact.Theme`](docs/theme.md) | A look: stylesheets, token defaults and, optionally, control sets drawn in place of the built-ins. |
| [`UiReact.Controls`](docs/theme.md#control-sets) | A set of controls a module ships, written against the [controls contract](docs/controls-abi.md). |

| Instance | Purpose |
| --- | --- |
| [`UiReact.defaultTheme`](docs/theme.md#the-default-theme) | The built-in look: every part styled, light and dark. |

Also: [showing it on another site](docs/embedding.md), [what it serves](docs/urls.md), [Markdown](docs/markdown.md), [the chat](docs/chat.md), [charts](docs/chart.md),
[the styling contract](docs/styling.md),
[the controls contract](docs/controls-abi.md) every text box, choice, list,
overlay and glyph is drawn under, [the component ABI](docs/component-abi.md),
and [the layout contract](docs/layouts-abi.md) a module's listing layout is
written against.

## Example

```yaml
kind: Telo.Application
metadata: { name: TodoAdmin, version: 1.0.0 }
lang: en
imports:
  Http: oci://ghcr.io/telorun/http-server
  DataModel: oci://ghcr.io/telorun/data-model
  Ui: oci://ghcr.io/telorun/ui
  UiReact: oci://ghcr.io/telorun/ui-react
ports:
  http: { env: PORT, protocol: http, default: 8080 }
targets: [!ref server]
---
kind: Telo.JsonSchema
metadata: { name: Todo }
schema:
  type: object
  required: [id, text]
  properties:
    id: { type: integer }
    text: { type: string, title: Task, minLength: 1 }
    isDone: { type: boolean, title: Done }
---
kind: Telo.JsonSchema
metadata: { name: TodoInput }
schema:
  type: object
  required: [text]
  properties:
    text: { type: string, title: Task, minLength: 1 }
    isDone: { type: boolean, title: Done }
---
# What the collection's list accepts: the listing sorts only by what it lists.
kind: Ui.CollectionSource
metadata: { name: todos }
basePath: /api/todos
collection:
  kind: DataModel.Collection
  model: !ref Todo
  key: id
  schemas: { create: !ref TodoInput }
  query: { filters: [], sort: [{ property: text }] }
---
# A record's create screen is a page, opened over the list or reached by its own address.
kind: Ui.Page
metadata: { name: newTodo }
path: /todos/new
title: New todo
children:
  - { kind: Ui.Text, text: New todo, style: title }
  - { kind: Ui.Form, model: !ref TodoInput, record: { source: !ref todos } }
---
kind: UiReact.App
metadata: { name: admin }
title: Todo Admin
theme: !ref UiReact.defaultTheme
tokens: { kind: Ui.DesignTokens, color.accent: "#1d4ed8" }
router:
  kind: Ui.PageRouter
  layout:
    kind: Ui.PageLayout
    header:
      - { kind: Ui.Bar, start: [{ kind: Ui.Text, text: Todo Admin, style: title }] }
  pages:
    - !ref newTodo
    - kind: Ui.Page
      path: /
      title: Todos
      children:
        - { kind: Ui.Text, text: Todos, style: title }
        - kind: Ui.Listing
          source: !ref todos
          model: !ref Todo
          create:
            to: { kind: Ui.OpenPage, page: !ref newTodo }
          delete: true
---
kind: Http.Server
metadata: { name: server }
listen:
  port: !cel "ports.http"
mounts:
  - path: /api/todos
    mount: !ref todosApi     # anything speaking the collection contract
  - path: /
    mount: !ref admin
```

The renderer's own texts — button labels, the pager, validation messages — are
[`ui`'s own texts](https://hub.telo.run/module/oci/ghcr.io/telorun/ui/): English with nothing
written, and translated by listing one of `ui`'s shipped translations
(`Ui.polishTranslations`, …) in the application's `translations:` block; see
[Languages](docs/app.md#languages).

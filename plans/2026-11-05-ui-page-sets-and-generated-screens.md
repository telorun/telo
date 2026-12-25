---
status: draft
priority: medium
depends-on: [2026-12-24-ui-router.md]
refinement: not-started
packages: [modules/ui, modules/crud-ui, examples/ui-gallery, apps/hub, docs]
---

# Screens generated from collections

## Problem

`CrudUi.Admin` turns one SQL-backed collection into one composite: filter bar, listing and delete. The author still writes the page holding it, the pages creating and editing a record, and the menu entry. An admin over eight tables is eight list pages, sixteen form pages, eight composites and eight menu entries. For a collection not served by `crud`, every listing, bar and form is written by hand too.

Home Assistant builds its default dashboard from its registries with a `strategy:`, so the screens exist the moment the data does. Telo has the parts (collections, sources, listings, templated definitions that repeat over a map) and, with `Ui.Router`, a way for a library to deliver pages. What is missing is the kind that generates them.

## Constraints

None.

## Surface

**Added**

- `Ui.CollectionPages` — a router generated from collections: a list page each, with create and edit pages where asked for.
- `Ui.CollectionPages.collections` — the collections, a map whose keys name them.
- `CrudUi.CollectionPages` — the same over `crud` collections, reading the record shapes from the collection.
- `CrudUi.CollectionPages.collections` — as above, each entry naming a `CrudUi.CollectionSource`.

**Changed**

None.

**Removed**

None.

## Vocabulary

None.

## Impact

- **Performance:** None. The pages are expanded once, at creation.
- **Complexity:** two templated kinds with no controller, whose bodies follow every change to the listings, forms and filter bars they generate.

## Solution

**`Ui.CollectionPages`** is a templated kind in `ui` extending `Ui.Router`, so an application mounts it like any router. `collections` is a map with at least one entry:

| Key | | |
| --- | --- | --- |
| `source` | required | the `Ui.CollectionSource` the list page lists and the forms write to; its `relations` show each related record |
| `model` | required | the row shape |
| `title`, `path` | required | the list page's title, and its path relative to where the router is mounted |
| `icon` | | the menu entry's `Ui.Icon` |
| `create`, `update` | | the create and edit forms' models; `create` present adds a create page at `/new` beneath the entry's path, `update` an edit page at `/{key}` beneath it, and the listing's `create` / `edit` press opening it |
| `surface` | | the `Ui.Surface` both presses open their page in; a `Ui.Dialog` when omitted |
| `filters` | | a `Ui.FilterPolicy`; present, the listing sits in a filter bar of one control per collection filter |
| `layout`, `compact`, `paging` | | forwarded to the listing |

- **The body** is three repeats over `collections` — the list pages, and the create and edit pages of the entries asking for them — and one `Ui.PageRouter` listing them, which `invoke:` names.
- **An edit page** reads the record at `<basePath>/{key}` in a `query` node and holds a `Ui.Form` with `record: { source, key }` and `initialValues` over it. **A create page** holds a `Ui.Form` with `record: { source }`.
- **Optional parts are absent, not defaulted.** A page and its press exist only for an entry holding `create` / `update`, and the filter bar only for one holding `filters`. A key left out reaches the listing or bar as absent, so `ui` still owns every default.
- **Links among the generated pages** are references, so they follow the router wherever it is mounted.
- **The menu** is the router's `navigation`: one entry per collection's list page, with its title and icon, in the map's written order. The application's `type: menu` entry naming the router supplies the label.
- **No page at `/` is needed** for a menu entry, and the bare mount address then answers not found. A link to the router itself needs one entry with the path `/`; without it the link is `ERR_UI_PAGE_UNROUTED` when it is served.
- **A literal path segment beats a variable**, so a record whose key is `new`, or is another entry's path beneath an entry at `/`, cannot be opened by a generated page.

**`CrudUi.CollectionPages`** is a templated kind in `crud-ui` extending `Ui.Router`. Its entries name a `CrudUi.CollectionSource` plus `title`, `path`, `icon`, `surface`, `filters`, `layout`, `compact` and `paging`. It fills `model`, `create` and `update` from the collection's `schemas` and wraps a `Ui.CollectionPages`.

**Relations between entries.** A generated page cannot be named from outside its body. A relation leading to another entry's record does so by address: a `Ui.Navigate` to that entry's edit page, written with the prefix the application mounted the router at. Opening it in a surface instead is the point where that entry's pages are written by hand.

**Generated pages are an expansion, not an editor surface.** As for `CrudUi.Admin`, a visual editor shows the generating resource and its entries. Ejecting replaces it with a `Ui.PageRouter` holding the pages, listings, bars and forms it expands into, which read like hand-written `ui`. `CrudUi.Admin` stays the composite for one collection on a page the author writes. The docs document that path.

**Documentation and release**

- New `collection-pages.md` pages in `ui` and `crud-ui`, linked from the router, listing and admin pages.
- An admin area in `examples/ui-gallery` built from `CrudUi.CollectionPages`, with tests.
- The hub UI guide's admin section rewritten around it, the authoring primer, and `modules/CLAUDE.md`.
- A ledger entry under Standard library: "A whole admin from a list of tables".
- `Added` fragments for `ui` and `crud-ui`, and floors measured by `telo release floor`.

**Verify**

- The example below serves `/`, `/admin/tasks`, `/admin/tasks/new`, `/admin/tasks/{key}`, `/admin/people`, `/admin/people/new` and `/admin/people/{key}`. The navbar shows Home and an Admin group holding Tasks and People.
- Each list page lists and filters. Its create and edit presses open their page in the entry's surface, and each also loads as a page of its own.
- A task whose key is `people` opens. A link to the router itself is `ERR_UI_PAGE_UNROUTED` at delivery, and opens the list page of an entry given the path `/`.
- Mounting the router at `/back-office` instead moves every generated page, press and menu entry with no other edit.
- Two entries with one `path` stop the start with `ERR_UI_PAGE_PATH_DUPLICATE`, as any two pages inside a feature kind do.
- An entry with no `filters` produces no filter bar, and one with no `create` no create page and no create button (`Assert.Equals` on the application and page documents). `paging: more` reaches the generated listing.
- Adding an entry changes no other page's identity or address, and the menu follows the map's written order.
- A relation whose press is a `Ui.Navigate` to another entry's record moves to that record's generated edit page.
- With `surface: { kind: Ui.Drawer, side: end, address: { name: task } }`, an edit page opened from the list is kept in the address under `_telo.open.task`, and saving there sends a `PATCH` and closes the drawer.
- The ejected form of the example serves the same documents as the generated one.

## Decisions

- **Generation yields a router, not a whole application.** Expanding into a `UiReact.App` would tie it to one renderer and could not stand beside hand-written pages.
- **`Ui.CollectionPages` lives in `ui`, the crud variant in `crud-ui`.** The first reads only `ui` and `data-model` kinds; the second needs `crud`'s schemas, which `ui` never imports.
- **Entries are a map**, keyed by name: a key is the page's stable identity, so reordering or inserting a collection renames no other page.
- **Paths are relative to the mount.** The application chooses the prefix once, where it mounts the router.
- **No `group` key.** The menu entry naming the router already writes the label.
- **No per-property keys** (columns outside a layout, field lists, presets): those are the point where an author ejects, as with `CrudUi.Admin`.

## Complete example after the change

```yaml
kind: CrudUi.CollectionPages
metadata: { name: admin }
collections:
  tasks:
    source: !ref tasksSource
    title: Tasks
    path: /tasks
    filters: { placement: { kind: Ui.CollapsiblePlacement, show: chosen, summary: chips } }
    surface: { kind: Ui.Drawer, side: end, address: { name: task } }
  people: { source: !ref peopleSource, title: People, path: /people }
---
kind: UiReact.App
metadata: { name: app }
title: Back office
theme: !ref UiReact.defaultTheme
router:
  kind: Ui.PageRouter
  layout:
    kind: Ui.PageLayout
    header:
      - type: pane
        ref:
          kind: Ui.Navbar
          title: Back office
          navigation:
            items:
              - { type: page, page: !ref home }
              - { type: menu, text: Admin, router: !ref admin }
  pages:
    - kind: Ui.Page
      metadata: { name: home }
      path: /
      title: Home
      children: [{ type: text, text: Welcome back, style: title }]
  mounts:
    - { path: /admin, router: !ref admin }
```

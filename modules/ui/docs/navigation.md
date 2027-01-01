# Navigation

Site navigation is a [pane](pane.md): a piece of chrome holding a tree of
entries, placed in a [page layout](page-layout.md)'s region, a page's
children or a composite. The tree is separate from routing: the application
serves its [pages](page.md) from [routers](router.md), and the tree names them by reference — never by
path — so a path changes in one place, the editor offers a page picker, and a
library's pages are put in the tree like the application's own. Nothing is
derived from the routes: a navigation pane draws exactly the tree it holds.

```yaml
kind: Ui.PageLayout
metadata: { name: chrome }
header:
  - kind: Ui.Navbar
    title: Acme
    navigation:
      items:
        - { kind: Ui.NavigationPage, page: !ref home, icon: !ref homeIcon }
        - kind: Ui.NavigationGroup
          text: Reports
          items:
            - { kind: Ui.NavigationPage, page: !ref monthly }
            - { kind: Ui.NavigationPage, page: !ref Audit.log, text: Audit trail }
        - kind: Ui.NavigationLink
          text: Status
          to: { kind: Ui.Navigate, href: https://status.example.com }
          when: !cel "'x-role' in request.headers && request.headers['x-role'] == 'staff'"
    placement: { kind: Ui.HeaderNavigation }
    end:
      - { kind: Ui.Link, text: Sign in, to: { kind: Ui.Navigate, href: { path: !ref signIn } } }
```

A header with only a title and links needs no navigation pane: it is a
[`Ui.Bar`](nodes.md#bars).

## `Ui.Navigation`

The tree, `{ items }`:

| Field | | |
| --- | --- | --- |
| `items` | required | the entries, in order — `Ui.NavigationItem` each |

It declares no CEL context of its own: the holder of the tree binds what an
entry's `when` reads. A navigation pane or a router binds `request`.

### Entries — `Ui.NavigationEntry`

An entry is a kind under the abstract `Ui.NavigationEntry`, written in place
or named by `!ref`, wherever the tree takes a `Ui.NavigationItem`. Entries are
not [elements](elements.md): they answer data that a header, a column or a tab
bar draws, never a node.

| Kind | Keys | |
| --- | --- | --- |
| `Ui.NavigationPage` | `page`, `text?`, `icon?`, `when?` | a page, with no [variable](page.md#path-variables) in its path; `text` defaults to the page's title, and is required for a page with none |
| `Ui.NavigationLink` | `text`, `to`, `icon?`, `when?` | a [destination](presses.md): a `Ui.Navigate` to any [address](nodes.md#addresses), or a `Ui.OpenPage` opening a page over the current one; a navigation binds no root, so each value it reads is fixed |
| `Ui.NavigationGroup` | `text`, `items`, `icon?`, `when?` | entries nested to any depth |
| `Ui.NavigationMenu` | `text`, `router`, `icon?`, `when?` | the `navigation` of another [router](router.md#menus), drawn as a group; its label only opens the menu, and the router needs no page at `/` |

An entry reads the roots bound where it is placed, as an element does: a name
an expression of an entry reads that nothing there binds is read from the
holder of the tree, so a group's entries read what the group reads.

`Ui.NavigationPage` names its page and never holds it (a `use: schema` reference): the
pane reads the page's path and title off its declaration, so a page may place
a navigation naming itself, and two pages may name each other. The
application checks that every page named anywhere it reaches is held by one of
its routers; see `ui-react`'s application.

`icon` is a [`Ui.Icon`](icons.md), declared in place or named by `!ref` —
`Ui.FileIcon`, or an icon set's kind such as `UiLucide.Icon`. It is drawn
before the entry's text, as a tab's glyph in a tab bar, and alone where the
entry is drawn as a glyph — a navigation column's rail — in the colour of the
entry's text. Its file is in the `assets` of the pane's every answer.

A `Ui.NavigationLink` is current, and drawn so (`aria-current="page"`), when its
destination's address leads to where the viewer is under the [rule for
links](nodes.md#the-current-location): the same path and the same query, the
renderer's `_telo*` parameters set aside. An entry whose destination is a `Ui.OpenPage` is
drawn as a link to the page's address like any other; pressing it opens the
page over the current one instead of moving to it. A `Ui.NavigationPage` is current by its path
alone, whatever the query.

`when` is evaluated over `request` (`request.headers`, `request.ip`) each
time the pane is invoked: per request in a page's children or a layout
region. Inside a composite a pane is resolved once, with no request, and the
composite withholds `request`, so an entry reading it there is refused. An entry whose `when`
is false is not delivered, and a group none of whose entries is delivered is
left out with it.

Each entry is keyed by what its author wrote: the slug of its source text —
the untranslated text, or its page's title — under its group's key and `/`,
a sibling repeating a key taking `~2`, `~3` in declaration order (`Reports`
→ `reports`, its `Archive` group → `reports/archive`). A stored or addressed
state names an entry by that key, never by its position, so an entry gated
off by `when` or added elsewhere moves no other entry's key. The rule is
spelled out in [`ui-react`'s URLs](https://hub.telo.run/module/oci/ghcr.io/telorun/ui-react/).

## Navigation panes

`Ui.NavigationPane` is the abstract every navigation pane extends: a
[`Ui.Pane`](pane.md) holding a required `navigation`. `Ui.Navbar`,
`Ui.NavigationColumn` and a navigation pane of another module extending it
hold the tree the same way, and the two rules a tree is held to belong to the
entries:

- **A page an entry names has a title, or the entry has a text.** Otherwise
  the entry has no label: `RESOURCE_RULE_VIOLATED` with `data.rule:
  UI_NAVIGATION_PAGE_UNTITLED` at `telo check`, reported at that entry however
  deep, and `ERR_UI_NAVIGATION_PAGE_UNTITLED` when the pane is created.
- **A page an entry names has no variable in its path.** An entry has nothing
  to fill `/plans/{id}` with: `UI_NAVIGATION_PAGE_HAS_PARAMETERS` at `telo
  check`, `ERR_UI_NAVIGATION_PAGE_HAS_PARAMETERS` when the pane is created.
  Reach the page with a `Ui.NavigationLink` whose `pathParams` fill it.

Both are rules of `Ui.NavigationPage`, so every holder of a tree is checked
with no rule of its own, a navigation pane extending `Ui.NavigationPane` with
`base:` included.

### `Ui.Navbar`

A title and a navigation drawn by its placement — a menu bar in the header, a
menu button or a tab bar — with nodes before and after it.

| Field | | |
| --- | --- | --- |
| `title` | optional | a `Text`, drawn at the bar's start: the application's name, never a page's title, which a page writes as a node ([one title](surfaces.md#one-title)) |
| `start` | optional | nodes before the title, such as a logo |
| `end` | optional | nodes after the navigation, such as a sign-in link or a language switch |
| `navigation` | required | the tree |
| `size` | optional | the control step of everything the bar draws, a [`Ui.Size`](sizes.md); omitted, the application's [defaults](defaults.md) decide |
| `placement` | optional | how the tree is drawn — a [`Ui.NavigationPlacement`](#placements) |

`start` and `end` read `request` like the tree, and bind no page variables and
no query parameters: one bar is drawn on pages with different ones.

### `Ui.NavigationColumn`

The tree drawn as a column whose groups open in place beneath their buttons,
several at once. In a [`Ui.Aside`](split-view.md#the-aside) it folds with the
aside into a rail of glyphs — an entry with no icon drawn as its first letter —
each group floating its entries beside it; placed anywhere else it draws as a
plain column.

| Field | | |
| --- | --- | --- |
| `navigation` | required | the tree |
| `size` | optional | the control step of everything the column draws, a [`Ui.Size`](sizes.md); omitted, the application's [defaults](defaults.md) decide |
| `state` | optional | `{ key, store }`: keeps the open groups between visits under `key` in a [`Ui.StateStore`](state-store.md#stores); columns naming one key share them. Left out, they are kept in memory only |

The groups open in a rail's flyouts are never kept.

## Placements

How a `Ui.Navbar` draws its tree:

| Kind | Draws | Keys |
| --- | --- | --- |
| `Ui.HeaderNavigation` | the tree in the header: groups as dropdowns, nested groups as submenus, what does not fit under More | `compact` — a `Ui.CompactNavigationPlacement` |
| `Ui.OverlayNavigation` (compact) | the whole tree behind a menu button, in the surface the button opens | `surface` — a [`Ui.Overlay`](surfaces.md) |
| `Ui.TabBarNavigation` (compact) | the top-level entries as tabs along the bottom edge; a group's tab, or More, opens its entries in `surface`, in a column | `visible` (2–5), `surface` — a [`Ui.Overlay`](surfaces.md) |

`Ui.NavigationPlacement` is the abstract every placement extends, and
`Ui.CompactNavigationPlacement` the narrower one every `compact` slot takes:
a placement that suits a phone screen, which `Ui.OverlayNavigation` and
`Ui.TabBarNavigation` are. A kind of another module extending it is accepted
at `compact` with no change to `ui`. Below the application's breakpoint a
header is replaced by its `compact`; a compact placement has no `compact` of
its own, and writing one is a `SCHEMA_VIOLATION`. A compact placement may be
the bar's placement too: a tab bar at every width.

A sidebar is a [layout's aside](page-layout.md) holding a
`Ui.NavigationColumn`: the aside brings the fold, the rail, the remembered
fold and the narrow-screen drawer.

### The tab bar

The bar shows at most `visible` tabs: with more top-level entries than that,
its last tab is More, holding the rest in order. A page or a link's tab
follows it; a group's tab, and More, opens its entries in `surface`, in a
column whose groups open in place; its tab stays expanded while that surface
is open. Following an entry there closes the surface. The surface's `address`
puts the open group's key in the page's address — `~more` for More — as any
surface's does.

## Defaults

`ui` fills every one, so a renderer reads none of its own:

- a navbar's `start` and `end` omitted: none; its `placement` omitted:
  `{ kind: Ui.HeaderNavigation }`;
- a column's `state` omitted: memory (`state: null` on the wire);
- a header's `compact` omitted: `{ kind: Ui.OverlayNavigation }`;
- an overlay's `surface` omitted: `{ kind: Ui.Drawer, side: start }`;
- a tab bar's `visible` omitted: `5`; its `surface` omitted:
  `{ kind: Ui.Drawer, side: bottom }`, a bottom sheet.

## As a renderer receives it

A navigation pane answers a [`Ui.SpecNode`](nodes.md#as-a-renderer-receives-it):

| `type` | Members |
| --- | --- |
| `navbar` | `title?`, `start`, `end`, `navigation` — `{ items }` as delivered — `placement`, `fill`, `visible?` |
| `navigation-column` | `navigation`, `state` — `{ key, store }` or `null` — `fill`, `visible?` |

An entry arrives as `{ type: page, key, path, text }`, `{ type: link, key,
to, text }` — `to` a [`Ui.DestinationSpec`](presses.md#what-a-renderer-receives) —
or `{ type: group, key, text, items }`, its key and its page's
path filled in, and with `icon` — the `{ digest, name }` address of the
glyph's file, as every file a node names — when the entry names one.

`Ui.NavigationPlacementSpec`, tagged on `type`, every member present:

| `type` | Members |
| --- | --- |
| `header` | `compact` — the `overlay` or the `tab-bar` branch |
| `overlay` | `surface` — a `Ui.OverlaySpec` |
| `tab-bar` | `visible`, `surface` — a `Ui.OverlaySpec` |

A navigation pane of another module draws its tree the way `ui`'s own do:
`preparedNavigation(navigation, ctx, owner)` once, when it is initialized —
every entry prepared, each page entry read off its page's declaration, the
two navigation rules' runtime twins raised, and each glyph's file in the
answer's `assets` — and `navigationFor(prepared, request, ctx, owner,
context)` each time it is invoked, which answers the `{ items }` a renderer
receives. Both are exported by
[`@telorun/ui`](composite.md#for-a-renderers-controller-telorunui). A page
entry read off a declaration carries the page's title as a record of no
particular language (`lang: und`): a title takes no values, so it reads the
same in any, and a translation of it is found by its words.

## An entry of another module

An entry kind is a `Telo.Definition` extending `Ui.NavigationEntry`, so a
module can add one and every holder of a tree accepts it with no change to
`ui`. It implements `invoke`, called with `{ request? }` and answering `{
entry?, assets?, delivery?, reason? }`: `entry` an entry as a renderer receives
it without its `key`, which the holder gives from the source texts of the
entries beside it, or nothing to be left out. The holder calls it once with no
`request` while it is prepared, and `delivery` says what comes next, as it does
for [an element](elements.md#when-it-is-called-delivery): `static`, and it is not
called again; `dynamic`, or nothing, and it is called again for each request;
`deferred`, and that answer is its files alone, refused at start in a tree
resolved once (`ERR_UI_DELIVERY_DEFERRED`). An entry answering `deferred` to a
call made for a request is left out and logged under the same code, with its
`reason`. Every answer lists in `assets` every file any entry it can answer
names, whatever the request: those of the first call are the ones served, and a
request's answer naming another is `ERR_OUTPUT_INVALID`. A template answers what
the entry of its body does.

A kind that holds entries of its own, or reads the request, may also implement
`prepareEntry({ where })`, called once per placement in place of `invoke`. It answers the entry's
source `text`, a `deliver({ request }, context?)` giving the entry for one
delivery, whether the entry may differ on another delivery, the request headers
it reads and its files. The holder uses `prepareEntry` where there is one and
adapts `invoke` elsewhere, naming no kind. `prepareEntries(value, slot, ctx)`
prepares the entries of a slot of yours the same way `prepareElements` does
for elements; `slot` is `{ at, where }`.

Each entry evaluates its own fields in its own module, and one that is the
same on every delivery is answered from preparation, once. An entry answering
only for a request is keyed among the entries delivered, since its text is not
known beforehand.

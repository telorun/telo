# Router

A router holds the pages an application serves, or a part of them. The
application takes one `router`; a page is served exactly when a router the
application reaches holds it, and a link never publishes one.

| Kind | What it is |
| --- | --- |
| `Ui.Router` | The abstract: anything holding pages an application can serve or another router can mount. Every slot that takes pages takes it. |
| `Ui.PageRouter` | The kind an author writes: pages, mounts of other routers, one layout, one menu. |

HTTP has the same split: a server mounts an API holding routes. Here
`UiReact.App` is the server, a router the API and a [`Ui.Page`](page.md) a route.
The pages are listed, not discovered from files: one module can hold two
applications, so a page's existence does not say which serves it.

## `Ui.PageRouter`

| Key | | |
| --- | --- | --- |
| `pages` | at least one, or `mounts` | the pages, written in place or named by `!ref`, each at its own `path` relative to the router |
| `mounts` | at least one, or `pages` | `{ path, router }` entries placing other routers under a prefix |
| `layout` | | the [`Ui.PageLayout`](page-layout.md) drawn around everything in the router, inside the layouts of the routers mounting it |
| `navigation` | | the [menu](#menus) a `Ui.NavigationMenu` entry draws when it names the router |

```yaml
kind: Ui.PageRouter
metadata: { name: admin }
layout: !ref chrome
pages:
  - kind: Ui.Page
    metadata: { name: home }     # a name lets a link say !ref home
    path: /
    title: Home
    children: [{ kind: Ui.Text, text: Welcome, style: title }]
mounts:
  - { path: /sites, router: !ref sites }
```

A router writing neither `pages` nor `mounts` is refused by its schema.

### Addresses

- A mount's `path` is a literal prefix: `/`, or segments holding no braces,
  with no trailing slash and not under `/_telo`. Mounts nest to any depth; a
  cycle is `DEPENDENCY_CYCLE`.
- The address of a page is its mount prefixes and its own `path` joined: `/`
  under `/sites` is `/sites`, and `/{site}` is `/sites/{site}`. A router mounted
  at `/` adds nothing to its pages' addresses, which is how pages sharing chrome
  are grouped. A literal segment beats a variable across the whole application.
- A page has one address. A feature wanted twice is exported as a kind and
  declared twice; two applications may each serve one page at an address of
  their own.

### Checks

| Fault | Found |
| --- | --- |
| Two pages at one address, or at addresses differing only in the names of their variables, in a page router and the page routers it mounts directly | `telo check`: `UI_PAGE_PATH_DUPLICATE` |
| A menu naming a `Ui.PageRouter` with no `navigation` | `telo check`: `UI_ROUTER_NAVIGATION_MISSING` |
| The same two pages two mounts apart, or inside a feature kind | start: `ERR_UI_PAGE_PATH_DUPLICATE`, naming both |
| One page at two places, a router mounted twice included | start: `ERR_UI_PAGE_ROUTED_TWICE` |

`UiReact.App` holds the two rules that need the application's walk:
`UI_PAGE_UNROUTED` for a link to a page no router holds and
`UI_ROUTER_UNMOUNTED` for a link or menu naming a router the application does
not mount. Writing `kind: Ui.Router` in an application is
`ABSTRACT_KIND_INSTANTIATED`, naming `Ui.PageRouter`.

## Links

- **By reference**, a link (`href: { path: !ref home }`, a
  [`Ui.OpenPage`](presses.md), a `Ui.NavigationPage` entry) leads to the
  address the application serves the page at. Moving a mount changes one line
  and every link follows; links inside a feature stay inside that instance of it.
- **To a feature's front page, from outside it**, an address's `path` may name
  the mounted router, meaning its page at `/`. Inside the feature, name the page
  itself. `Ui.NavigationPage` and `Ui.OpenPage` name a page.
- **By literal address**, an `href`, a `basePath` or a request target stays
  relative to the application and takes no router prefix.

A link whose target the application does not serve, which `telo check` cannot
see inside a feature kind, is found when the document holding it is delivered:
it becomes the error node (a navigation entry is left out) and
`ERR_UI_PAGE_UNROUTED` is logged, saying whether no router holds the page, the
router is not mounted, or the mounted router has no page at `/`.

## Menus

A `Ui.NavigationMenu` entry `{ text, router, icon?, when? }` draws the
`navigation` of the router it names, so a feature's own menu joins the
application's navbar and changes with the feature. The router needs no page of
its own at `/`; the entry's label only opens the menu, so a feature lists its
front page there when it has one.

- The entry is replaced for the request by an ordinary group. Its keys are the
  menu entry's own key, `/` and the entry's key within the router, whichever
  entries are withheld, so an open group stays open when a sibling is hidden.
- The router is called with the request once for the document, however many
  entries name it. An entry's `when:` reads `request`, never null.
- A router with no `navigation`, an emptied menu, and a router met again while
  its own menu is being drawn are left out. A router that offers none, other
  than a page router `telo check` already refuses, is logged as
  `ERR_UI_ROUTER_NAVIGATION_MISSING`.

## The contract

`Ui.Router` is a [component](component.md): called with `{ request? }`, `request`
being `{ headers, ip?, lang? }`, it answers one level of the tree.

| Member | | |
| --- | --- | --- |
| `pages` | required | a list of `Ui.Page` references |
| `mounts` | required | a list of `{ path, router }`, `router` a `Ui.Router` reference and `path` `/` or literal segments with no braces and no trailing slash, as on `Ui.PageRouter` |
| `assets` | required | every file its navigation can name, `{ digest, name, file, mediaType }` each |
| `layout` | | a `Ui.PageLayout` reference |
| `navigation` | | `{ items }`, the entries delivered for this request, each a page (by `path`, or by `declaration`), a link, a group of entries or a `menu` naming a router; absent when the call carries no request or the router offers no menu |

The application calls a router once at start with no request and reads `pages`,
`mounts`, `layout` and `assets` from that answer alone; a menu calls it with the
request and reads only `navigation`. An answer breaking the contract is refused
at the call (`ERR_OUTPUT_INVALID`).

A **feature of several pages** is a templated kind extending `Ui.Router` that
names a `Ui.PageRouter` in `invoke:`, so the application mounts it with one entry
and links to its pages by name inside the body:

```yaml
kind: Telo.Definition
metadata: { name: Area, description: The account screens of a web application with a menu of their own. }
extends: Ui.Router
schema: { type: object, additionalProperties: false }
resources:
  - kind: Ui.PageRouter
    metadata: { name: router }
    navigation:
      items:
        - { kind: Ui.NavigationPage, page: !ref profile }
        - { kind: Ui.NavigationPage, page: !ref members, when: !cel "'x-role' in request.headers && request.headers['x-role'] == 'admin'" }
    pages:
      - kind: Ui.Page
        metadata: { name: profile }
        path: /profile
        title: Profile
        children:
          - { kind: Ui.Text, text: Profile, style: title }
          - { kind: Ui.Link, text: Members, to: { kind: Ui.Navigate, href: { path: !ref members } } }
      - kind: Ui.Page
        metadata: { name: members }
        path: /members
        title: Members
        children: [{ kind: Ui.Text, text: Members, style: title }]
invoke: !ref router
```

A controller answers the same contract in code; it implements `invoke`, and a
router controller outside Node waits for the controller protocol to carry an
instance inside an answer.

## Limits

- A library linking its own pages by literal `href` breaks under a prefix, and
  no check finds it. Link them by `!ref`.
- A page a library exports by name while holding it only inside a feature kind's
  body is reported unrouted when an application links it. The library exports a
  `Ui.PageRouter` instance, or keeps the page to itself.
- Inside a feature kind, the router its `invoke:` names is not what the
  application mounts — the feature is. `href: { path: !ref router }` there
  passes `telo check` and is `ERR_UI_PAGE_UNROUTED` when delivered: link the
  front page by its own name. A `Ui.NavigationMenu` entry in one of the feature's own
  panes may name that router.

Access control stays on the HTTP mounts and API routes: standing in a router
decides what is drawn, never who may read the data behind it.

# dashboard-ui

The dashboards of an application in its users' browsers. Mount one API, place one element, and every dashboard of a [`dashboard`](https://hub.telo.run/module/oci/ghcr.io/telorun/dashboard/) catalog is a page: charts and figures that read their own data, filter each other when pressed or brushed, and keep what was chosen in the address. Whoever may edit builds, changes and saves dashboards in the browser, without writing YAML.

```yaml
imports:
  DashboardUi: oci://ghcr.io/telorun/dashboard-ui@<version>
```

## Why use this

- **Two resources.** `DashboardUi.Api` on the server and `DashboardUi.DashboardPages` in the router give a list of dashboards, a page for each and the editor.
- **The controls are drawn.** A period, a choice, a text, a number and a switch stand above the panels, each writing the page's address. A press on a chart and a control of one parameter show the same value.
- **Only what changed is read again.** Pressing a bar re-reads the panels that follow its parameter, and a panel further down is read when it is scrolled near.
- **A link is the picture.** The page's address holds every parameter, so a reload or a shared link shows the same dashboard.
- **Judged per request.** The API acts as the request's caller: a viewer who may not use one dataset sees that panel refused, and the rest drawn.
- **An editor included.** Panels placed on the grid by mouse or keyboard, a form for every chart, and the real picture beside them. A viewer who may not edit sees no way to.
- **Saved dashboards at once.** One saved a moment ago opens without a restart.
- **Nothing is lost.** Every save is a version to take back, and two people saving at once are told so.
- **In fifteen languages.** Its own texts are English, with translations to list in the application.

## Kinds

| Kind | What it is |
| --- | --- |
| `DashboardUi.Api` | Serves a catalog's dashboards as JSON, to read, save, restore and remove them |
| `DashboardUi.View` | One dashboard on a page of your own |
| `DashboardUi.Editor` | Builds, changes and saves a dashboard on a page of your own |
| `DashboardUi.DashboardPages` | A list of dashboards, a page for each and their editor, to mount in a router |

## Example

```yaml
kind: UiReact.App
metadata: { name: ui }
title: Sales
theme: !ref UiReact.defaultTheme
router:
  kind: Ui.PageRouter
  mounts:
    - { path: /, router: { kind: DashboardUi.DashboardPages, catalog: !ref catalog, basePath: /api/analytics } }
---
kind: Http.Server
metadata: { name: server }
listen: { port: !cel "ports.http" }
mounts:
  - { path: /api/analytics, mount: { kind: DashboardUi.Api, catalog: !ref catalog }, authentication: { anonymous: allow } }
  - { path: /, mount: !ref ui, authentication: { anonymous: allow } }
```

## Learn more

- [Mounting it](docs/mounting.md) — a complete application, a dashboard on a page of your own, who may see what, languages
- [Editing in the browser](docs/editing.md) — what the editor does, its keys, who may use it, and moving a dashboard into a manifest
- [The API](docs/wire.md) — every route, its answers and its failures
- [`dashboard`](https://hub.telo.run/module/oci/ghcr.io/telorun/dashboard/) — writing dashboards and the catalog that offers them

# Mounting it

An application with one declared dashboard, which its users can also copy, change and save:

```yaml
kind: Telo.Application
metadata: { name: Sales, version: 1.0.0 }
lang: en
imports:
  Http: oci://ghcr.io/telorun/http-server@<version>
  SQLite: oci://ghcr.io/telorun/sqlite@<version>
  Authz: oci://ghcr.io/telorun/authz@<version>
  SemanticLayer: oci://ghcr.io/telorun/semantic-layer@<version>
  SemanticLayerSql: oci://ghcr.io/telorun/semantic-layer-sql@<version>
  Visualization: oci://ghcr.io/telorun/visualization@<version>
  Dashboards: oci://ghcr.io/telorun/dashboard@<version>
  DashboardSqlite: oci://ghcr.io/telorun/dashboard-sqlite@<version>
  DashboardUi: oci://ghcr.io/telorun/dashboard-ui@<version>
  Ui: oci://ghcr.io/telorun/ui@<version>
  UiReact: oci://ghcr.io/telorun/ui-react@<version>
targets: [!ref migrate, !ref server]
ports: { http: { env: PORT, protocol: http, default: 8080 } }
variables:
  dbFile:
    env: DB_FILE
    type: string
    x-telo-type: { name: Telo.HostPath, entry: file }
    default: sales.db
---
kind: SQLite.Connection
metadata: { name: db }
file: !cel "variables.dbFile"
---
kind: SQLite.Table
metadata: { name: ordersTable }
table: orders
columns:
  id: { type: integer, primaryKey: true, identity: always }
  ordered_at: { type: text, nullable: false }
  region: { type: text, nullable: false }
  amount: { type: real, nullable: false }
---
kind: SQLite.Table
metadata: { name: campaignsTable }
table: campaigns
columns:
  name: { type: text, primaryKey: true }
  starts_at: { type: text, nullable: false }
---
kind: DashboardSqlite.DashboardTable
metadata: { name: dashboardsTable }
---
kind: DashboardSqlite.VersionTable
metadata: { name: versionsTable }
---
kind: SQLite.Schema
metadata: { name: migrate }
connection: !ref db
tables: [!ref ordersTable, !ref campaignsTable, !ref dashboardsTable, !ref versionsTable]
---
kind: SemanticLayerSql.TableDataset
metadata: { name: sales }
connection: !ref db
schema: !ref migrate
table: !ref ordersTable
model:
  kind: Telo.JsonSchema
  schema:
    type: object
    required: [orderId, orderedAt, region, orders, revenue, averageOrder, revenueToDate]
    additionalProperties: false
    properties:
      orderId: { type: integer, title: Order }
      orderedAt: { type: string, title: Ordered, format: date-time }
      region: { type: string, title: Region }
      orders: { type: integer, title: Orders }
      revenue: { type: [number, "null"], title: Revenue }
      averageOrder: { type: [number, "null"], title: Average order }
      revenueToDate: { type: [number, "null"], title: Revenue to date }
timeDimension: orderedAt
dimensions: { orderId: { field: id }, orderedAt: { field: ordered_at }, region: {} }
measures:
  orders: { kind: SemanticLayer.AggregateMeasure, aggregate: count }
  revenue: { kind: SemanticLayer.AggregateMeasure, aggregate: sum, field: amount, format: { unit: EUR, decimals: 0 } }
  averageOrder: { kind: SemanticLayer.RatioMeasure, numerator: revenue, denominator: orders }
  revenueToDate: { kind: SemanticLayer.CumulativeMeasure, measure: revenue, over: orderedAt }
limits: { rows: 5000, duration: 10s }
---
kind: SemanticLayerSql.TableDataset
metadata: { name: campaigns }
connection: !ref db
schema: !ref migrate
table: !ref campaignsTable
model:
  kind: Telo.JsonSchema
  schema:
    type: object
    required: [name, startsAt]
    additionalProperties: false
    properties:
      name: { type: string, title: Campaign }
      startsAt: { type: string, title: Starts, format: date-time }
dimensions: { name: {}, startsAt: { field: starts_at } }
measures: {}
---
kind: Dashboards.Catalog
metadata: { name: catalog }
datasets: { sales: !ref sales, campaigns: !ref campaigns }
store:
  kind: DashboardSqlite.Store
  connection: !ref db
  schema: !ref migrate
  dashboards: !ref dashboardsTable
  versions: !ref versionsTable
policy: { kind: Authz.CelPolicy, rules: [{ when: !cel "true" }] }
dashboards:
  - kind: Dashboards.Dashboard
    name: sales-overview
    title: Sales overview
    parameters:
      from: { type: string, format: date-time }
      to: { type: string, format: date-time }
      region: { type: string, title: Region }
    controls:
      - kind: Dashboards.DateRangeControl
        from: from
        to: to
        default: thisYear
        presets:
          kind: Ui.DateRangePresets
          items:
            - { name: thisMonth, label: This month, from: { period: month }, to: { period: month } }
            - { name: thisYear, label: This year, from: { period: year }, to: { period: year } }
      - { kind: Dashboards.ChoiceControl, parameter: region, dataset: !ref sales, dimension: region }
    filters:
      - { dataset: !ref sales, dimension: orderedAt, operator: gte, parameter: from }
      - { dataset: !ref sales, dimension: orderedAt, operator: lt, parameter: to }
      - { dataset: !ref sales, dimension: region, operator: eq, parameter: region }
    cells:
      - columns: 3
        compactColumns: 6
        panel:
          kind: Dashboards.ChartPanel
          name: revenue
          title: Revenue
          query:
            dataset: !ref sales
            measures: [revenue]
            comparison: { dimension: orderedAt, offset: { unit: year, count: 1 } }
          chart:
            kind: Visualization.Stat
            value: !cel "row.revenue"
            comparedTo: !cel "previous != null ? previous.revenue : null"
            thresholds: [{ from: 0, color: "#c92a2a", label: Behind }, { from: 750000, color: "#2b8a3e", label: On track }]
      - columns: 3
        compactColumns: 6
        panel:
          kind: Dashboards.ChartPanel
          name: allTimeRevenue
          title: Revenue, all time
          unfilteredBy: [from, to]
          query: { dataset: !ref sales, measures: [revenue] }
          chart: { kind: Visualization.Stat, value: !cel "row.revenue" }
      - columns: 6
        panel:
          kind: Dashboards.ChartPanel
          name: revenueByRegion
          title: Revenue by region
          unfilteredBy: [region]
          query: { dataset: !ref sales, dimensions: [region], measures: [revenue] }
          chart:
            kind: Visualization.Plot
            marks:
              - { kind: Visualization.BarMark, x: !cel "row.revenue", y: !cel "row.region" }
            selections:
              - { kind: Visualization.PointSelection, value: !cel "row.region", parameter: region }
      - columns: 12
        panel:
          kind: Dashboards.ChartPanel
          name: revenueByMonth
          title: Revenue by month
          query:
            dataset: !ref sales
            dimensions: [orderedAt, region]
            grains: { orderedAt: month }
            measures: [revenue]
          chart:
            kind: Visualization.Plot
            marks:
              - { kind: Visualization.BarMark, x: !cel "row.orderedAt", y: !cel "row.revenue", color: !cel "row.region" }
              - { kind: Visualization.RuleMark, y: 100000, label: Target }
            selections:
              - { kind: Visualization.IntervalSelection, channel: x, from: from, to: to }
          overlays:
            - query: { dataset: !ref campaigns, dimensions: [name, startsAt] }
              marks:
                - { kind: Visualization.RuleMark, x: !cel "row.startsAt", label: { text: "{$name}", values: { name: !cel "row.name" } } }
            # Last year's total over this year's regions.
            - query:
                dataset: !ref sales
                dimensions: [orderedAt]
                grains: { orderedAt: month }
                measures: [revenue]
                comparison: { dimension: orderedAt, offset: { unit: year, count: 1 } }
              marks:
                - { kind: Visualization.LineMark, x: !cel "row.orderedAt", y: !cel "previous != null ? previous.revenue : null" }
      - columns: 12
        panel:
          kind: Dashboards.ChartPanel
          name: latestOrders
          title: Latest orders
          query:
            dataset: !ref sales
            dimensions: [orderId, orderedAt, region]
            measures: [revenue]
            sort: [{ property: orderedAt, direction: descending }]
            limit: 10
          chart:
            kind: Visualization.Table
            columns: [{ value: !cel "row.orderId" }, { value: !cel "row.orderedAt" }, { value: !cel "row.region" }, { value: !cel "row.revenue", format: { unit: EUR, decimals: 2 } }]
          # A page the application adds to its router.
          to: { kind: Ui.Navigate, href: { path: "/orders/{orderId}", pathParams: { orderId: !cel "row.orderId" } } }
---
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
  - path: /api/analytics
    mount: { kind: DashboardUi.Api, catalog: !ref catalog }
    authentication: { anonymous: allow }
  - { path: /, mount: !ref ui, authentication: { anonymous: allow } }
```

`/` lists the dashboards the viewer may open, and `/sales-overview` is the one declared here.

- **`basePath`** is the path `DashboardUi.Api` is mounted at. Both name the same `catalog`.
- **A path prefix needs no setting.** Served under `/team`, by its mounts or behind a proxy that takes `/team` off, the application still writes `basePath: /api/analytics`: the page tells the API where it is mounted.

## On a page of your own

`DashboardUi.View` places one dashboard among other content. It draws the dashboard's title as the page's title (a `Ui.Text` of style `title`), so a page holding one writes none of its own. Give the page `width: full` where the grid should take the whole window:

```yaml
kind: Ui.Page
metadata: { name: home }
path: /
title: Home
width: full
children:
  - { kind: Ui.Text, text: Good morning, style: heading }
  - { kind: DashboardUi.View, catalog: !ref catalog, basePath: /api/analytics, dashboard: sales-overview }
```

`dashboard` is a name, or an expression over the page's `params`. A name the catalog does not declare is `DASHBOARD_UNKNOWN` in `telo check`, unless the catalog has a `store`, whose dashboards are known only once the application runs.

## The pages

`DashboardUi.DashboardPages` is a router. Mounted at `/dashboards`, its list is `/dashboards` and a dashboard `/dashboards/{name}`. A new one is made at `/dashboards/-/edit`, one is changed at `/dashboards/-/edit/{name}`, and copied at `/dashboards/-/copy/{name}`: [Editing in the browser](editing.md). A dashboard's name starts with a letter or a digit, so an application may add pages of its own beside them whose path starts with `-`, such as `/dashboards/-/about`.

The list links to a new dashboard for whoever may create one. A dashboard's page has the links **Change**, for whoever may edit that dashboard, and **Copy**, for whoever may create one; anybody else sees neither. The pages for viewing load none of the editor.

## What a viewer can do

A dashboard follows its parameters, and the page's address holds them: `?region=North&from=thisYear`, a period by its name.

- **Press** a bar, a point or a line of a table whose chart has a `PointSelection`, by mouse, touch or `Enter`. The panels following the parameter are read again; pressing the same value clears it. The default of a parameter shows as the value selected, and clearing it writes `region=`.
- **Brush** a chart with an `IntervalSelection`, by dragging or with `Shift` and the arrows. **Reset zoom** clears it. It is offered while both ends of the zoom are on the axis, not for a period chosen by its name.
- **Open** what a panel's `to` names. Where a press could also select, a menu asks which.
- **Take** any chart's rows as a table or CSV, its picture as SVG, or see it on the whole screen.

- **Fold** a section by its title. A section that starts folded reads nothing until it is opened, and folded again it stops reading.

### The controls

The `controls` stand in a row between the title and the panels, a field for each in the order they are written. What is chosen goes into the address at once, typed text and numbers after a short pause:

| Control | Field |
| --- | --- |
| `DateRangeControl` | the periods by name, a calendar for two days, and arrows to the period before and after |
| `ChoiceControl` | a searched list, read as it is scrolled and narrowed by the filters on the other parameters |
| `TextControl`, `NumberControl` | a text or a number, held to the parameter's schema before it is written |
| `ToggleControl` | a switch |

A field says the control's `label`, else the `title` of its parameter, else its name; a period without a `label` says "Period". The name of the parameter is the key in the address, so `?region=North` in a link sets the same field, and a press on a chart shows in it.

- **Reset** stands beside the fields while the address holds any of them, and returns each to its default.
- **Clear** empties one field. Where the parameter has a default the address then says `region=`.
- An address asking for what a field does not offer, such as a period of another name, changes nothing: the default holds and the field says what is ignored.

Each field is reached by `Tab`, in order, before the panels. Everything else a page can show beside a form is in the [forms of `ui`](https://hub.telo.run/module/oci/ghcr.io/telorun/ui/), which draws them.

## When panels read

A panel reads its own rows, so one that is slow or fails leaves the others drawn, its failure in its place. It is read when it comes within one screen of the window, and again when a parameter it depends on changes, or as often as the dashboard's `reloadEvery` says. While new rows are read the last ones stay. Where a panel read again fails, they stay too, with the failure and the time they were read, unless the viewer may no longer read them. An answer to a change that was itself changed is dropped.

A page left open stays at the version it was opened at after someone saves another, until it is reloaded.

## Who may see what

Every request is judged for its caller by the catalog's `policy`. Give both mounts the same `authentication`:

```yaml
kind: Http.Server
metadata: { name: server }
listen: { port: !cel "ports.http" }
mounts:
  - path: /api/analytics
    mount: { kind: DashboardUi.Api, catalog: !ref catalog }
    authentication: { verifiers: [{ verifier: !ref staff, from: { kind: Http.FromBasic } }] }
  - path: /
    mount: !ref ui
    authentication: { verifiers: [{ verifier: !ref staff, from: { kind: Http.FromBasic } }] }
```

A viewer who may not view a dashboard gets a 403 on every route of it. One who may not use a dataset sees that panel refused. Rows are read as the viewer, never as whoever saved the dashboard.

## Parts of other libraries

The page loads the files of every composite, mark and chart the catalog lists or its declared dashboards use, whether the dashboard opened uses them or not, so one saved later is drawn at once.

A `to` of a declared dashboard, and a link in a composite, may name a page of the application by `!ref`:

```yaml
to: { kind: Ui.Navigate, href: { path: !ref orderPage, pathParams: { orderId: !cel "row.orderId" } } }
```

The page is opened at the address the application serves it at, so moving it changes nothing here. A page in none of the application's routers is an error in the panel naming it. A saved dashboard writes the address, `href: { path: "/orders/{orderId}", … }`.

## Languages

The texts of this module and of `ui` are in English until their translations are listed:

```yaml
translations:
  catalogs: [!ref Ui.polishTranslations, !ref DashboardUi.polishTranslations]
```

The exports are `chineseTranslations`, `dutchTranslations`, `frenchTranslations`, `germanTranslations`, `hindiTranslations`, `italianTranslations`, `japaneseTranslations`, `koreanTranslations`, `polishTranslations`, `portugueseTranslations`, `russianTranslations`, `spanishTranslations`, `turkishTranslations` and `ukrainianTranslations`. The titles and notes of your dashboards are translated by catalogs of your own.

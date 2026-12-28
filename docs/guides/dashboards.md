---
slug: /guides/dashboards
description: "Dashboards in Telo: declare figures over a table once, draw them in the browser, let users save their own with permissions, mail a PDF on a schedule, alert on a figure and chart an application's own metrics."
---

# Dashboards

A table of orders becomes a dashboard a team opens in the browser, filters, changes,
receives by mail and is alerted from. No SQL per chart and no front-end code.

The running example is the application of an invented shop, `acme`. A complete one,
with seeded data and tests, is
[`examples/sales-dashboard`](../../examples/sales-dashboard/README.md).

Four things make a dashboard:

| Piece | What it says |
| --- | --- |
| A dataset | what can be asked of a source: dimensions to group by, measures to compute |
| A chart | how the answer is drawn |
| A `Dashboards.Dashboard` | which questions, which charts, where on the grid, and what a viewer filters by |
| A `Dashboards.Catalog` | the dashboards offered, and what a saved one may name |

## From a table to the browser

```yaml
kind: Telo.Application
metadata: { name: AcmeSales, version: 1.0.0 }
lang: en
imports:
  Http: oci://ghcr.io/telorun/http-server@<version>
  SQLite: oci://ghcr.io/telorun/sqlite@<version>
  SemanticLayer: oci://ghcr.io/telorun/semantic-layer@<version>
  SemanticLayerSql: oci://ghcr.io/telorun/semantic-layer-sql@<version>
  Visualization: oci://ghcr.io/telorun/visualization@<version>
  Dashboards: oci://ghcr.io/telorun/dashboard@<version>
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
    default: acme.db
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
kind: SQLite.Schema
metadata: { name: migrate }
connection: !ref db
tables: [!ref ordersTable]
migrations:
  0001_sample_orders:
    statements:
      - >-
        INSERT INTO orders (ordered_at, region, amount) VALUES
        (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'), 'North', 420),
        (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'), 'South', 310)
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
    additionalProperties: false
    required: [orderedAt, region, orders, revenue]
    properties:
      orderedAt: { type: string, title: Ordered, format: date-time }
      region: { type: string, title: Region }
      orders: { type: integer, title: Orders }
      revenue: { type: [number, "null"], title: Revenue }
timeDimension: orderedAt
dimensions: { orderedAt: { field: ordered_at }, region: {} }
measures:
  orders: { kind: SemanticLayer.AggregateMeasure, aggregate: count }
  revenue: { kind: SemanticLayer.AggregateMeasure, aggregate: sum, field: amount, format: { unit: EUR, decimals: 0 } }
---
kind: Dashboards.Catalog
metadata: { name: catalog }
datasets: { sales: !ref sales }
dashboards:
  - kind: Dashboards.Dashboard
    name: overview
    title: Sales overview
    parameters:
      from: { type: string, format: date-time }
      to: { type: string, format: date-time }
      region: { type: string, title: Region }
    controls:
      - { kind: Dashboards.DateRangeControl, from: from, to: to, default: thisMonth }
      - { kind: Dashboards.ChoiceControl, parameter: region, dataset: !ref sales, dimension: region }
    filters:
      - { dataset: !ref sales, dimension: orderedAt, operator: gte, parameter: from }
      - { dataset: !ref sales, dimension: orderedAt, operator: lt, parameter: to }
      - { dataset: !ref sales, dimension: region, operator: eq, parameter: region }
    cells:
      - columns: 4
        panel:
          kind: Dashboards.ChartPanel
          name: revenue
          title: Revenue
          query: { dataset: !ref sales, measures: [revenue] }
          chart: { kind: Visualization.Stat, value: !cel "row.revenue" }
      - columns: 8
        panel:
          kind: Dashboards.ChartPanel
          name: revenueByRegion
          title: Revenue by region
          unfilteredBy: [region]
          query: { dataset: !ref sales, dimensions: [region], measures: [revenue] }
          chart:
            kind: Visualization.Plot
            marks: [{ kind: Visualization.BarMark, x: !cel "row.revenue", y: !cel "row.region" }]
            selections: [{ kind: Visualization.PointSelection, value: !cel "row.region", parameter: region }]
      - columns: 12
        panel:
          kind: Dashboards.ChartPanel
          name: revenueByDay
          title: Revenue by day
          query: { dataset: !ref sales, dimensions: [orderedAt], grains: { orderedAt: day }, measures: [revenue] }
          chart:
            kind: Visualization.Plot
            marks: [{ kind: Visualization.LineMark, x: !cel "row.orderedAt", y: !cel "row.revenue" }]
            selections: [{ kind: Visualization.IntervalSelection, channel: x, from: from, to: to }]
---
kind: UiReact.App
metadata: { name: ui }
title: Acme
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

`telo run` it and open `/`: a list holding "Sales overview", at `/overview`. Press
"North" and the address gains `region=North`, every panel following the region reads
again, and the pressed chart keeps all its bars. Drag over the days to narrow the
period. A link to the page shows the same picture.

`telo check` refuses a misspelled field wherever it stands: in the dataset, in a
question, or in `row` inside a chart.

To change what is shown:

- **Another figure** is another entry under `measures`, with its property in `model`.
  A `SemanticLayer.RatioMeasure` divides two, a `SemanticLayer.CumulativeMeasure`
  adds one up.
- **Another chart** is another entry under `cells`. See
  [`visualization`](https://hub.telo.run/module/oci/ghcr.io/telorun/visualization/)
  for the marks and the other charts.
- **A year against the last one** is a `comparison` on the question, read as
  `previous` beside `row`.
- **One panel for each region** is a `Dashboards.RepeatPanel`; grouping under a
  folding title or tabs is a `SectionPanel` or a `TabsPanel`.

The grammar is in
[writing a dashboard](https://hub.telo.run/module/oci/ghcr.io/telorun/dashboard/).
`DashboardUi.View` places one dashboard on a page of your own.

## Let users save their own, with permissions

Give the catalog a `store` and a `policy`. The pages then offer "New dashboard",
"Copy" and "Change" to whoever may use them, and the editor places charts on the
grid with a live preview.

Add to `imports:`, and a password hash for each user under `secrets:`:

```yaml
imports:
  DashboardSqlite: oci://ghcr.io/telorun/dashboard-sqlite@<version>
  Authz: oci://ghcr.io/telorun/authz@<version>
  AuthBasic: oci://ghcr.io/telorun/auth-basic@<version>
  Identity: oci://ghcr.io/telorun/identity@<version>
  Crypto: oci://ghcr.io/telorun/crypto@<version>
secrets:
  adaHash: { env: ADA_PASSWORD_HASH, type: string }
  bobHash: { env: BOB_PASSWORD_HASH, type: string }
```

Add the two tables the store keeps dashboards and their versions in, and list them
in the schema's `tables`:

```yaml
kind: DashboardSqlite.DashboardTable
metadata: { name: dashboardsTable }
---
kind: DashboardSqlite.VersionTable
metadata: { name: versionsTable }
```

Add to the catalog:

```yaml
store:
  kind: DashboardSqlite.Store
  connection: !ref db
  schema: !ref migrate
  dashboards: !ref dashboardsTable
  versions: !ref versionsTable
policy:
  kind: Authz.CelPolicy
  rules:
    # Ada may do everything, anyone else may view and use.
    - { when: !cel "principal != null && principal.subject == 'ada'" }
    - { when: !cel "action != 'dashboards.edit'" }
```

Declare who signs in:

```yaml
kind: AuthBasic.Verifier
metadata: { name: staff }
realm: Acme
passwords:
  kind: Identity.PasswordVerifier
  hasher: { kind: Crypto.PasswordHash, algorithm: bcrypt }
  lookups:
    - kind: Identity.DeclaredUsers
      users:
        ada: { passwordHash: !cel "secrets.adaHash" }
        bob: { passwordHash: !cel "secrets.bobHash" }
```

And require it on both mounts of the server:

```yaml
mounts:
  - path: /api/analytics
    mount: { kind: DashboardUi.Api, catalog: !ref catalog }
    authentication: { verifiers: [{ verifier: !ref staff, from: { kind: Http.FromBasic } }] }
  - path: /
    mount: !ref ui
    authentication: { verifiers: [{ verifier: !ref staff, from: { kind: Http.FromBasic } }] }
```

Every save keeps a version, and two people never overwrite each other. A saved
dashboard is a YAML document in the grammar of the declared one, naming datasets by
their catalog key (`dataset: sales`). It is checked as `telo check` checks a
manifest, and rows are always read as whoever is looking. A declared dashboard is
read-only and copied to be edited. PostgreSQL has its own store in
`dashboard-postgres`. See
[dashboards users save](https://hub.telo.run/module/oci/ghcr.io/telorun/dashboard/).

## A PDF by schedule

`DashboardPdf.Render` draws a dashboard, declared or saved, without a browser: vector
charts, table headers repeated on every page, and your header and footer.

Add to `imports:`, and `!ref morningReport` to `targets:`:

```yaml
imports:
  DashboardPdf: oci://ghcr.io/telorun/dashboard-pdf@<version>
  Mail: oci://ghcr.io/telorun/mail@<version>
  Schedule: oci://ghcr.io/telorun/scheduler@<version>
```

```yaml
# A mail transport that keeps messages in memory. Swap it for a real one to send.
kind: Mail.Capture
metadata: { name: mail }
---
kind: Schedule.Cron
metadata: { name: morningReport }
cron: "0 7 * * *"
timezone: Europe/Warsaw
invoke:
  kind: Telo.Sequence
  steps:
    - name: report
      invoke:
        kind: DashboardPdf.Render
        catalog: !ref catalog
        pageSize: A4
        pageOrientation: landscape
        footer: [{ text: !interpolate "${{ page }} / ${{ pageCount }}", alignment: center }]
      inputs: { dashboard: overview, principal: null, timeZone: Europe/Warsaw }
    - name: send
      invoke: !ref mail
      inputs:
        from: reports@acme.example
        to: team@acme.example
        subject: Sales this month
        text: The dashboard is attached.
        attachments: [{ filename: sales.pdf, content: !cel "steps.report.result.bytes" }]
```

`principal` says whose report it is: the policy is asked, and every row read, as
them. `null` is nobody signed in, which the policy above lets view and use.
`parameters` set what a viewer would choose. See
[rendering a report](https://hub.telo.run/module/oci/ghcr.io/telorun/dashboard-pdf/).

## An alert on the same figure

A rule asks the dataset the chart draws, so both mean the same revenue. The
monitoring blueprint brings the rule store, the alert manager and a console.

Add to `imports:`, a port for the console under `ports:`, and
`!ref Monitoring.stack` first in `targets:`:

```yaml
imports:
  Monitoring:
    source: oci://ghcr.io/telorun/blueprints/monitoring@<version>
    resources: { connection: !ref db, mail: !ref mail }
    variables:
      port: !cel "ports.monitoring"
      recipient: oncall@acme.example
  AlertRules: oci://ghcr.io/telorun/alert-rules-sqlite@<version>
ports:
  monitoring: { env: MONITORING_PORT, protocol: http, default: 8081 }
```

```yaml
kind: AlertRules.RuleGroup
metadata: { name: salesRules }
store: !ref Monitoring.ruleStore
name: sales
interval: 5m
rules:
  - kind: AlertRules.AlertingRule
    name: LowRevenue
    source: { kind: SemanticLayer.Evaluate, dataset: !ref sales, measure: revenue, dimensions: [region], window: 24h, principal: null }
    condition: !cel "sample.value < 1000.0"
    annotations: { summary: "{$region} sold {$value} in a day" }
```

`window` reads the dataset's `timeDimension` back from the moment the rule runs, and
each group of `dimensions` is an alert of its own. A region with no orders in the
window gives no sample. The console's alerts are served on the second port.

## Figures from the application's own metrics

With the blueprint imported, turn metrics on and its `/dashboard` page shows calls,
failures, latency, memory and processor time with nothing else written:

```yaml
metrics:
  sinks: [{ kind: Metrics.StoreSink, store: !ref Monitoring.metricsStore, interval: 15s }]
```

`!ref Monitoring.dashboards` is its catalog, for a `DashboardUi.View` or a
`DashboardPdf.Render` of your own, and `Monitoring.operations` and
`Monitoring.processes` are the two datasets under it.

A figure of your own is a dataset over the metrics store. Record it:

```yaml
kind: Metrics.ObservableGauge
metadata: { name: pendingOrders }
name: acme.orders.pending
unit: "{order}"
description: Orders waiting to be shipped, by warehouse.
attributes:
  kind: Telo.JsonSchema
  schema:
    type: object
    additionalProperties: false
    required: [warehouse]
    properties: { warehouse: { type: string } }
observe:
  kind: Telo.Sequence
  steps: []
  outputs:
    measurements:
      - { attributes: { warehouse: central }, value: 12 }
```

Declare what can be asked of it:

```yaml
kind: SemanticLayerMetrics.Dataset
metadata: { name: backlog }
source: !ref Monitoring.metricsStore
model:
  kind: Telo.JsonSchema
  schema:
    type: object
    additionalProperties: false
    required: [time, warehouse, pending]
    properties:
      time: { type: string, title: Time, format: date-time }
      warehouse: { type: string, title: Warehouse }
      pending: { type: [number, "null"], title: Pending orders }
timeDimension: time
dimensions: { time: {}, warehouse: {} }
measures:
  # Every replica reports the same backlog: one value per warehouse, then they are added.
  pending:
    kind: SemanticLayerMetrics.ExpressionMeasure
    expr: { aggregate: sum, expr: { aggregate: max, by: [warehouse], expr: { metric: !ref pendingOrders } } }
```

Then add `backlog: !ref backlog` to the catalog's `datasets`, import
`SemanticLayerMetrics: oci://ghcr.io/telorun/semantic-layer-metrics@<version>` and
`Metrics: oci://ghcr.io/telorun/metrics-sqlite@<version>`, and chart it as any other:

```yaml
- kind: Dashboards.Dashboard
  name: shipping
  title: Shipping
  reloadEvery: 30s
  cells:
    - panel:
        kind: Dashboards.ChartPanel
        name: pending
        title: Pending orders
        query: { dataset: !ref backlog, dimensions: [time, warehouse], grains: { time: auto }, measures: [pending] }
        chart:
          kind: Visualization.Plot
          marks: [{ kind: Visualization.AreaMark, x: !cel "row.time", y: !cel "row.pending", color: !cel "row.warehouse" }]
```

See [datasets over metrics](https://hub.telo.run/module/oci/ghcr.io/telorun/semantic-layer-metrics/)
and [Metrics](metrics.md).

## A chart without a dashboard

`Ui.Chart` draws the rows a page reads, with the same charts, and needs no dataset:

```yaml
kind: Ui.QueryView
query:
  kind: Ui.Query
  model:
    kind: Telo.JsonSchema
    schema:
      type: object
      required: [regions]
      properties:
        regions:
          type: array
          items: { type: object, required: [region, revenue], properties: { region: { type: string }, revenue: { type: number } } }
  url: /api/revenue
content:
  - kind: Ui.Chart
    title: Revenue by region
    model:
      kind: Telo.JsonSchema
      schema: { type: object, required: [region, revenue], properties: { region: { type: string }, revenue: { type: number } } }
    rows: !cel "data.regions"
    chart:
      kind: Visualization.Plot
      marks: [{ kind: Visualization.BarMark, x: !cel "row.revenue", y: !cel "row.region" }]
```

`SvgChart.Render` draws the same chart as a picture on the server, for a mail or a
document. See [Building a user interface](../../apps/hub/guides/build-ui.md).

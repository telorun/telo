# Monitoring

Metrics monitoring and alerting for an application, from one import. The
blueprint keeps the application's metrics in its SQLite database, evaluates
alert rules over them, routes firing alerts and emails them, and serves a web
console with a dashboard of the application, the alerts console, the metrics
explorer and the rules editor.

```yaml
imports:
  Monitoring:
    source: oci://ghcr.io/telorun/blueprints/monitoring@<version>
    resources: { connection: !ref db, mail: !ref mail }
    variables:
      port: !cel "variables.port"
      recipient: oncall@acme.example
metrics:
  sinks:
    - { kind: Metrics.StoreSink, store: !ref Monitoring.metricsStore, interval: 15s }
targets:
  - !ref Monitoring.stack
```

## What you hand over

| Input | Meaning |
|---|---|
| `resources.connection` | A `SQLite.Connection`: the database the blueprint's tables are created in, beside your own. They are prefixed `monitoring_` and owned by a schema with its own ledger, so your schema over the same connection is unaffected. |
| `resources.mail` | A `Mail.Transport` a firing alert is emailed through. |
| `variables.recipient` | The address a firing alert is emailed to. |
| `variables.port` | The TCP port the console and its APIs are served on (default `8080`). The application passes its own variable, since `ports` is read only at the root. |
| `variables.groupWait` | How long the manager waits for more alerts of one group before the first email (default `10s`). |

## What you get

Exported instances:

| Instance | Use |
|---|---|
| `stack` | What the application boots: one `targets:` entry creates the tables, then starts expiring old points, delivering notifications, evaluating rules and serving the console. List none of what it starts again — `telo check` warns `TARGET_DUPLICATE`. |
| `metricsStore` | The metrics store: name it in a `Metrics.StoreSink`, and query or write it. Points are kept 30 days. |
| `ruleStore` | The store an `AlertRules.RuleGroup` of your own is declared on. |
| `manager` | The alert manager: post alerts of your own to it with `Alerting.PostAlerts`. |
| `server` | The HTTP server with the console at `/` and the APIs below `/api/analytics`, `/api/metrics`, `/api/alerting` and `/api/rules`; read its address as `resources.Monitoring.server.status.localUrl`. |
| `dashboards` | The `Dashboards.Catalog` holding the dashboard `application`, to draw on pages or in reports of your own. |
| `operations` | A dataset of the calls the runtime made: `calls`, `failures`, `failureRate` and `duration` (95th percentile) by `time`, `resource` and `resourceKind`. |
| `processes` | A dataset of the process: `memory` and `cpu` (processor time) by `time`. |

The console has four pages: `/dashboard` (below), `/alerts` (alerts grouped as routed, acknowledge, silences, receivers and the notification log), `/metrics` (a PromQL explorer with a chart, label browser and metric metadata) and `/rules` (rule groups and rules with their health, history and a preview over a past range; rules added or edited with a PromQL editor, groups declared in a manifest shown read-only). Alerts reach `variables.recipient` through one route that groups by `alertname`, waits `groupWait`, then repeats every four hours until the alert resolves.

## The dashboard

`/dashboard` needs nothing written: it reads what the runtime records of every call once a
`Metrics.StoreSink` writes to `metricsStore`, as the example at the top does. It shows the calls
made, the share that failed, the 95th percentile of their duration, calls and duration over time,
the busiest resources, and the process's memory and processor time. It opens on the last 60
minutes, a point a minute; pick another period or one resource above the figures.

A point is drawn for each minute that holds a sample, so keep the sink's `interval` well under a
minute: the `15s` above fills every minute, while `5m` leaves four in five empty.

**On a page of your own**, import `dashboard-ui`, mount its API behind your sign-in and place the
view:

```yaml
# in your server's mounts
- { path: /reports/api, mount: { kind: DashboardUi.Api, catalog: !ref Monitoring.dashboards }, authentication: { verifiers: [{ verifier: !ref staff, from: { kind: Http.FromBasic } }] } }
# in your page's children
- { kind: DashboardUi.View, catalog: !ref Monitoring.dashboards, basePath: /reports/api, dashboard: application }
```

**In dashboards of your own**, declared or saved by your users, name the datasets in your catalog:

```yaml
kind: Dashboards.Catalog
metadata: { name: catalog }
datasets: { operations: !ref Monitoring.operations, processes: !ref Monitoring.processes }
dashboards:
  - kind: Dashboards.Dashboard
    name: traffic
    title: Traffic
    cells:
      - panel:
          kind: Dashboards.ChartPanel
          name: byKind
          title: Calls by kind
          query: { dataset: !ref Monitoring.operations, dimensions: [resourceKind], measures: [calls] }
          chart:
            kind: Visualization.Plot
            marks: [{ kind: Visualization.BarMark, x: !cel "row.calls", y: !cel "row.resourceKind" }]
```

**In an alert**, watch a measure with `SemanticLayer.Evaluate`, on the blueprint's rule store:

```yaml
kind: AlertRules.RuleGroup
metadata: { name: serviceRules }
store: !ref Monitoring.ruleStore
name: service
interval: 1m
rules:
  - kind: AlertRules.AlertingRule
    name: CallsFailing
    source: { kind: SemanticLayer.Evaluate, dataset: !ref Monitoring.operations, measure: failureRate, window: 5m, principal: null }
    condition: !cel "sample.value > 0.05"
    onNoData: ok
    annotations: { summary: "{$value} of the calls failed" }
```

The console and its APIs are served to anonymous callers: put the server behind your own access control before exposing it.

See [`examples/monitoring`](../../examples/monitoring) for a complete application.

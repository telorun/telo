# Monitoring

Metrics monitoring and alerting for an application, from one import. The
blueprint keeps the application's metrics in its SQLite database, evaluates
alert rules over them, routes firing alerts and emails them, and serves a web
console with the alerts console, the metrics explorer and the rules editor.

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
| `server` | The HTTP server with the console at `/` and the APIs below `/api/metrics`, `/api/alerting` and `/api/rules`; read its address as `resources.Monitoring.server.status.localUrl`. |

The console has three pages: `/alerts` (alerts grouped as routed, acknowledge, silences, receivers and the notification log), `/metrics` (a PromQL explorer with a chart, label browser and metric metadata) and `/rules` (rule groups and rules with their health, history and a preview over a past range; rules added or edited with a PromQL editor, groups declared in a manifest shown read-only). Alerts reach `variables.recipient` through one route that groups by `alertname`, waits `groupWait`, then repeats every four hours until the alert resolves.

The console and its APIs are served to anonymous callers: put the server behind your own access control before exposing it.

See [`examples/monitoring`](../../examples/monitoring) for a complete application.

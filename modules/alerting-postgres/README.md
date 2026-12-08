# Alerting — PostgreSQL

An alert manager kept in the PostgreSQL database beside the application's own data: post alerts, route and group them, silence, acknowledge and escalate, and deliver each notification at least once and in order through a queue table, from any number of replicas. This is the PostgreSQL engine of [`alerting-sql`](https://hub.telo.run/module/oci/ghcr.io/telorun/alerting-sql/), which owns the implementation; one import of this module also gives the manager, its operations, receivers and dispatcher of [`alerting`](https://hub.telo.run/module/oci/ghcr.io/telorun/alerting/) and every domain event.

## Why use this

- **One import** — its imports of `alerting` and `alerting-sql` are marked `reexport: true`, so every kind a stored manager is configured with comes along: `StoredManager`, `Dispatcher`, the operations (`PostAlerts`, `Silence`, `Acknowledge`, `ListNotifications` and the rest), what a route names (`Receiver`, `TimeInterval`, `EscalationPolicy`), the shapes (`Route`, `Matcher`, `InhibitRule`, `PostableAlert`, `Notification`) and every event, from `AlertFired` to `AlertsPurged`. Import the queue module yourself, since the deliveries table is its kind.
- **Your own database** — four tables you declare and list in the `Postgres.Schema`, which creates and migrates them, and one queue table for deliveries.
- **Any number of replicas** — groups are leased and deliveries claimed under fenced tokens; row locks: rows read for change are locked `FOR UPDATE` and leasing skips rows another replica holds.

## Kinds

| Kind | Capability | Purpose |
| --- | --- | --- |
| `AlertingPostgres.AlertTable` | Provider | A `Postgres.Table` holding alerts: `table`. Every column and index is internal. |
| `AlertingPostgres.AlertGroupTable` | Provider | A `Postgres.Table` holding alert groups and their leases: `table`. |
| `AlertingPostgres.SilenceTable` | Provider | A `Postgres.Table` holding silences: `table`. |
| `AlertingPostgres.NotificationTable` | Provider | A `Postgres.Table` holding the notification log: `table`. |
| `AlertingPostgres.Store` | Provider | The store: `connection`, `schema`, `alerts`, `groups`, `silences`, `notifications`, `deliveries` (a `QueuePostgres.Table`) and `retention`. |

See [docs/postgres.md](docs/postgres.md) and [`alerting-sql`'s documentation](https://hub.telo.run/module/oci/ghcr.io/telorun/alerting-sql/).

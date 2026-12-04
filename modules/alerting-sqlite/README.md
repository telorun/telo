# Alerting — SQLite

An alert manager kept in the SQLite database beside the application's own data: post alerts, route and group them, silence, acknowledge and escalate, and deliver each notification at least once and in order through a queue table, from any number of replicas. This is the SQLite engine of [`alerting-sql`](https://hub.telo.run/module/oci/ghcr.io/telorun/alerting-sql/), which owns the implementation; one import of this module also gives the manager, its operations, receivers and dispatcher of [`alerting`](https://hub.telo.run/module/oci/ghcr.io/telorun/alerting/) and every domain event.

## Why use this

- **One import** — `StoredManager`, `Dispatcher`, `PostAlerts`, `Silence`, `Acknowledge`, `Receiver`, `EscalationPolicy` and the rest are re-exported; import the queue module yourself, since the deliveries table is its kind.
- **Your own database** — four tables you declare and list in the `SQLite.Schema`, which creates and migrates them, and one queue table for deliveries.
- **Any number of replicas** — groups are leased and deliveries claimed under fenced tokens; one writer at a time: a transaction takes the write lock when it opens.

## Kinds

| Kind | Capability | Purpose |
| --- | --- | --- |
| `AlertingSqlite.AlertTable` | Provider | A `SQLite.Table` holding alerts: `table`. Every column and index is internal. |
| `AlertingSqlite.AlertGroupTable` | Provider | A `SQLite.Table` holding alert groups and their leases: `table`. |
| `AlertingSqlite.SilenceTable` | Provider | A `SQLite.Table` holding silences: `table`. |
| `AlertingSqlite.NotificationTable` | Provider | A `SQLite.Table` holding the notification log: `table`. |
| `AlertingSqlite.Store` | Provider | The store: `connection`, `schema`, `alerts`, `groups`, `silences`, `notifications`, `deliveries` (a `QueueSqlite.Table`) and `retention`. |

See [docs/sqlite.md](docs/sqlite.md) and [`alerting-sql`'s documentation](https://hub.telo.run/module/oci/ghcr.io/telorun/alerting-sql/).

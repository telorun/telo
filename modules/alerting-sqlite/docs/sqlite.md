# Alerting on SQLite

Import this module under the alias `Alerting` and a manager needs one connection, one schema and six tables:

```yaml
imports:
  Alerting: oci://ghcr.io/telorun/alerting-sqlite@0.1.0
  SQLite: oci://ghcr.io/telorun/sqlite@0.1.0
  QueueSqlite: oci://ghcr.io/telorun/queue-sqlite@0.1.0
---
kind: SQLite.Schema
metadata: { name: appSchema }
connection: !ref db
tables: [!ref alerts, !ref groups, !ref silences, !ref notifications, !ref deliveries]
---
kind: Alerting.Store
metadata: { name: store }
connection: !ref db
schema: !ref appSchema
alerts: !ref alerts
groups: !ref groups
silences: !ref silences
notifications: !ref notifications
deliveries: !ref deliveries
retention: { resolvedAlerts: 30d, notifications: 90d }
```

`alerts`, `groups`, `silences` and `notifications` are `Alerting.AlertTable`, `AlertGroupTable`, `SilenceTable` and `NotificationTable` resources and `deliveries` is a `QueueSqlite.Table`; give each its own `table` name. The store shares the queue table with any `QueueSqlite` queue, keeping its deliveries under the queue name `alerting.<store name>`.

Pass the store to `Alerting.StoredManager` and run `Alerting.Dispatcher` in every replica. Delivery, leasing and retention are described in [alerting-sql's documentation](https://hub.telo.run/module/oci/ghcr.io/telorun/alerting-sql/).

A transaction takes the database write lock when it opens, so replicas on one file serialize their changes.

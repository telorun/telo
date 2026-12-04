# Alerting storage — SQL

An alert manager's state kept in the application's own database. This is the shared half of the SQL alert stores: it owns the store contract's implementation, and the engine modules — [`alerting-sqlite`](https://hub.telo.run/module/oci/ghcr.io/telorun/alerting-sqlite/) and [`alerting-postgres`](https://hub.telo.run/module/oci/ghcr.io/telorun/alerting-postgres/) — add the table kinds and the concrete store. Import an engine module, not this one.

## Why use this

- **Your own database** — alerts, groups, silences and the notification log live in four tables you declare and list in the engine `Schema`, which creates and migrates them.
- **One transaction per change** — a handler announced from a change writes in the change's own transaction, so a handler that fails leaves no alert behind.
- **Any number of replicas** — groups are leased under fenced tokens and deliveries are claimed one at a time per group and receiver, so nothing is flushed or sent twice except on retry after a failure.
- **Deliveries through a queue table** — notifications ride a table of the `queue-sql` family, at least once and in order per group and receiver.

## Kinds

| Kind | Capability | Purpose |
| --- | --- | --- |
| `AlertingSql.Store` | abstract | The contract an engine's `Store` implements: `connection`, `schema`, the four tables and the `deliveries` queue table, plus `retention`. |

See [docs/sql-store.md](docs/sql-store.md) for the tables, transactions and delivery.

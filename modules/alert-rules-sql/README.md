# Alert rules storage — SQL

Scheduled rules kept in the application's own database. This is the shared half of the SQL rule stores: it owns the store contract's implementation, and the engine modules — [`alert-rules-sqlite`](https://hub.telo.run/module/oci/ghcr.io/telorun/alert-rules-sqlite/) and [`alert-rules-postgres`](https://hub.telo.run/module/oci/ghcr.io/telorun/alert-rules-postgres/) — add the table kinds and the concrete store. Import an engine module, not this one.

## Why use this

- **Your own database** — rule groups, their saved versions, leases and each series' pending and firing state live in two tables you declare and list in the engine `Schema`, which creates and migrates them.
- **A restart drops and repeats nothing** — a firing alert stays firing from the instant it started, and is not posted again before `resendDelay`.
- **Any number of replicas** — groups are leased under fenced tokens, so each is evaluated once per interval between the replicas.
- **One transaction per change** — a handler announced from a save, removal or switch writes in the change's own transaction, so a handler that fails leaves no group behind.

## Kinds

| Kind | Capability | Purpose |
| --- | --- | --- |
| `AlertRulesSql.Store` | abstract | The contract an engine's `Store` implements: `connection`, `schema`, the `groups` table and the `state` table. |

See [docs/sql-store.md](docs/sql-store.md) for the tables, transactions and leases, and [the store contract](https://hub.telo.run/module/oci/ghcr.io/telorun/alert-rules/) it implements.

# Dashboard storage — SQL

Dashboards users build, kept in the application's own database with every version. This is the shared half of the SQL dashboard stores: it implements the store, and the engine modules — [`dashboard-sqlite`](https://hub.telo.run/module/oci/ghcr.io/telorun/dashboard-sqlite/) and [`dashboard-postgres`](https://hub.telo.run/module/oci/ghcr.io/telorun/dashboard-postgres/) — add the table kinds and the concrete store. Import an engine module, not this one.

## Why use this

- **Your own database** — two tables you declare and list in the engine `Schema`, which creates and migrates them.
- **Nobody overwrites anybody** — of two saves over one version, or creating one name, exactly one is kept.
- **One transaction per change** — a save or a removal is whole or nothing, and joins the caller's transaction where one is open.
- **Wiring checked before it runs** — a store and a schema on two connections, or a table the schema does not list, are refused by `telo check`.

## Kinds

| Kind | Role | Purpose |
| --- | --- | --- |
| `DashboardSql.Store` | abstract | The contract an engine's `Store` implements: `connection`, `schema`, the `dashboards` table and the `versions` table. |

See [docs/sql-store.md](docs/sql-store.md) for the tables, transactions and refusals, and [the store contract](https://hub.telo.run/module/oci/ghcr.io/telorun/dashboard/) it implements.

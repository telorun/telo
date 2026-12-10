# Authz — SQL

Keep roles and role assignments in tables of the application's own database, so every replica sees a created, changed or deleted role and a granted or revoked assignment at its next decision. This is the SQL family's shared half: the two store contracts and their engine-neutral implementation of [`authz`](https://hub.telo.run/module/oci/ghcr.io/telorun/authz/)'s store interfaces. Declare the stores with an engine module — [`authz-postgres`](https://hub.telo.run/module/oci/ghcr.io/telorun/authz-postgres/) or [`authz-sqlite`](https://hub.telo.run/module/oci/ghcr.io/telorun/authz-sqlite/).

## Why use this

- **A change holds everywhere at once** — nothing is cached; every decision reads the tables, so a role changed or revoked through one replica applies to all the others at their next request.
- **One statement per write** — a role is never seen without its grants, and two replicas racing to create one name or grant one role answer the way a serial order would.
- **Every issuer in one table** — the same subject of two issuers holds its own roles; this application's own callers are a null issuer.
- **Joins your transaction** — a write made inside an open `Sql.Transaction` on the store's connection commits or rolls back with it.
- **Declared storage** — the tables are resources you declare and list in the engine `Schema`; the module issues no DDL.

## Kinds

| Kind | Capability | Purpose |
| --- | --- | --- |
| `AuthzSql.RoleStore` | Provider (abstract) | Stored roles: `connection`, `schema`, `table`, `permissions`. Implemented by each engine module's `RoleStore`. |
| `AuthzSql.AssignmentStore` | Provider (abstract) | Stored assignments: `connection`, `schema`, `table`. Implemented by each engine module's `AssignmentStore`. |

## Docs

- [The SQL stores](./docs/sql-stores.md) — both tables, their writes, listing, and the recipe for a third-party engine.

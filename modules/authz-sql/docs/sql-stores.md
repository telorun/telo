---
description: "The SQL role and assignment stores: what each table holds, how every write is one statement, how listings page, and the recipe for a third-party engine."
sidebar_label: Authz — SQL stores
---

# `AuthzSql`

> Examples assume this module is imported under alias `AuthzSql`, `authz` under `Authz` and an engine module (`authz-postgres` or `authz-sqlite`) under `Store`.

A store implements the interfaces in [`authz`'s store contract](https://hub.telo.run/module/oci/ghcr.io/telorun/authz/) over one table. It stores and answers outcomes; the operations own every code (`ERR_AUTHZ_*`), the permission bound and the cursor envelope. Nothing is cached, so a change holds on every replica at the next decision.

The author lists the tables in the engine `Schema`, which creates and migrates them; no module issues DDL. **One table holds one store's rows.** Instants are written by the database's own clock, through the engine schema's current-instant expression.

## `AuthzSql.RoleStore`

| Field | Purpose |
| --- | --- |
| `connection`, `schema`, `table` | Where the roles live, each narrowed to the engine's kinds by the engine module's `RoleStore`. |
| `permissions` | The `Authz.Permissions` the store's writes are checked against. It must declare the names of the policy that lists the store (`AUTHZ_PERMISSIONS_MISMATCH`). |

**The role table**

| Column | Holds |
| --- | --- |
| `id` | The row's own UUIDv7, the primary key. It never leaves the store. |
| `name` | The role's name, with the column's `unique` flag: the one identity. |
| `description` | Plain text or null. |
| `permissions` | The permission names as JSON text. A column and not a child table: the list is bounded by the manifest's closed vocabulary, every read takes a role whole by name, and every write stays one statement, so a role is never seen without its grants. |
| `created_at`, `updated_at` | Instants on the database's clock. |
| `created_by_issuer`, `created_by_subject`, `updated_by_issuer`, `updated_by_subject` | The actors, nullable; an issuer is null for this application's own callers. |

**Writes**

- **Create** is a conflict-ignoring insert on `name`; no row back means the name is taken.
- **Update** is one conditional `UPDATE` by name that sets only the members written; no row back means absent. Concurrent updates of one role apply in some order, last write wins.
- **Delete** is one `DELETE`.
- **The policy's read** is one indexed read on `name` for every still-unresolved name of a decision.
- **Listing** pages in binary name order from the last name: it asks for one row more than the page, and `next` is present only when that row exists. A tail that cannot be a name is `cursorInvalid` before any statement.

## `AuthzSql.AssignmentStore`

Takes `connection`, `schema` and `table`, as above.

**The assignment table**

| Column | Holds |
| --- | --- |
| `issuer`, `subject`, `role` | One row per triple. `issuer` is NOT NULL: this application's own callers are stored as the empty string, since a unique index treats NULLs as distinct on SQLite and on PostgreSQL before 15. An empty issuer is therefore refused as a value (it would read as a null one). |
| `created_at` | The database's clock. |
| `created_by_issuer`, `created_by_subject` | The actor, nullable. |

| Index | Serves |
| --- | --- |
| unique (`issuer`, `subject`, `role`) | The policy's read of a caller's roles, and the conditional insert. |
| (`role`, `issuer`, `subject`) | A listing by role, in the same order as any listing. |

**Writes**

- **Assign** is one insert that ignores a conflict on the unique index: a row back is `assigned`, none is `held`. Two replicas racing on one row answer `assigned` once.
- **Unassign** is one `DELETE` of the row, returning it: a row back is `unassigned`.
- **Listing** pages in (`issuer`, `subject`, `role`) order, this application's own callers first, resuming strictly after the last row's key. The tail is that key as JSON text; every part of it is bound as a value and never becomes statement text.

## Transactions

Every write joins the open transaction on the store's connection (a `Sql.Transaction` the caller continues) and is its own statement otherwise, so a role created and granted in a transaction commits or rolls back together with the caller's other writes.

## Order of listings

A listing pages in the order the store's database collates text: a stable total order, consistent across the pages of one store, and not necessarily binary order. The shared stores add no collation clause, so an index the engine builds over the listed columns serves the ordering and every page costs its `limit`.

## A third-party engine

Declare, in a module of your own, the same four kinds [`authz-sqlite`](https://hub.telo.run/module/oci/ghcr.io/telorun/authz-sqlite/) and [`authz-postgres`](https://hub.telo.run/module/oci/ghcr.io/telorun/authz-postgres/) hold:

1. **`AssignmentTable` and `RoleTable`**: each `extends` your engine's `Table` with `base:`. The author writes `table`; `columns: {}` and every column below is `internalColumns`. `base:` adds the unique index on the assignment table over (`issuer`, `subject`, `role`) and the second one over (`role`, `issuer`, `subject`). The role table's `name` column has the `unique` flag and `id` is its primary key. Timestamps are your engine's timestamp type, or fixed-width UTC text where it has none.
2. **`AssignmentStore` and `RoleStore`**: each `extends` the abstract (`AuthzSql.AssignmentStore`, `AuthzSql.RoleStore`), narrows `connection`, `schema` and `table` to your engine's kinds and the module's own table kinds, and names a controller that re-exports the shared one from this module's code specifier `@telorun/authz-sql` (`export { AssignmentStore, RoleStore } from "@telorun/authz-sql"`).
3. Import `authz` directly under `Authz` with `reexport: true`: the operations, the shapes, `Authz.Permissions` and `Authz.RbacPolicy` then reach your importers under your alias.

The engine's `Schema` instance must render `qualifiedTableName` and `currentInstant`, and its connection must run `INSERT … ON CONFLICT DO NOTHING RETURNING` and `DELETE … RETURNING`.

A store of another kind (a document or key-value backend) implements [the store contract](https://hub.telo.run/module/oci/ghcr.io/telorun/authz/) directly and needs none of this.

---
description: "The SQLite engine of the SQL role and assignment stores: the table and store kinds, what they create, and how instants and ordering behave on SQLite."
sidebar_label: Authz — SQLite
---

# `AuthzSqlite`

> Examples assume this module is imported under alias `Store`, `authz` under `Authz` (for the declared kinds, `GetEffectivePermissions` and `ListAssignableRoles`; the role and assignment operations, `Permissions` and `RbacPolicy` are re-exported under `Store`) and `sqlite` under `SQLite`.

What a store guarantees, how a write behaves and how a listing pages are [`authz-sql`'s](https://hub.telo.run/module/oci/ghcr.io/telorun/authz-sql/); this page is what is particular to SQLite.

## Kinds

- **`Store.AssignmentTable`** and **`Store.RoleTable`** — a `SQLite.Table` each, the author writing one field: `table`, the physical name. List them in the `SQLite.Schema` that creates and migrates them; the module issues no DDL. One table holds one store's rows.
- **`Store.AssignmentStore`** — `connection` (a `SQLite.Connection`), `schema` (the `SQLite.Schema` listing the table) and `table` (an `AssignmentTable`).
- **`Store.RoleStore`** — the same with a `RoleTable`, and `permissions` (a `Store.Permissions`). A plain `SQLite.Table` in `table` is `REFERENCE_KIND_MISMATCH`. The store is a provider: nothing runs at boot.

## What exists in the database

| Object | Definition |
| --- | --- |
| assignment columns `issuer`, `subject`, `role` | `text`, not null (a null issuer is the empty string) |
| assignment column `created_at` | fixed-width UTC text (`YYYY-MM-DDTHH:MM:SS.sssZ`), not null |
| assignment columns `created_by_issuer`, `created_by_subject` | `text`, nullable |
| index `authz_<table>_holder` | unique on (`issuer`, `subject`, `role`) |
| index `authz_<table>_role` | on (`role`, `issuer`, `subject`) |
| role columns `id` (primary key), `name` (unique), `permissions` | `text`, not null |
| role column `description` | `text`, nullable |
| role columns `created_at`, `updated_at` | fixed-width UTC text, not null |
| role columns `created_by_issuer`, `created_by_subject`, `updated_by_issuer`, `updated_by_subject` | `text`, nullable |

The layout is internal to `authz-sql` and changes only through the schema's migrations.

SQLite compares text in binary order, so listings need no collation clause.

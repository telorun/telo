---
description: "The SQLite engine of the SQL user store: the table and store kinds, what they create, and how instants and ordering behave on SQLite."
sidebar_label: Identity — SQLite
---

# `IdentitySqlite`

> Examples assume this module is imported under alias `Users`, `identity` under `Identity` (for `PasswordVerifier` and `DeclaredUsers`; the six user operations and the `User` shape are re-exported under `Users`) and `sqlite` under `SQLite`.

What a store guarantees, how a write behaves and how a listing pages are [`identity-sql`'s](https://hub.telo.run/module/oci/ghcr.io/telorun/identity-sql/); this page is what is particular to SQLite.

## Kinds

- **`Users.UserTable`** — a `SQLite.Table`, the author writing one field: `table`, the physical name. List it in the `SQLite.Schema` that creates and migrates it; the module issues no DDL. One table holds one store's users; a second population declares a second table.
- **`Users.UserStore`** — `connection` (a `SQLite.Connection`), `schema` (the `SQLite.Schema` listing the table) and `table` (a `UserTable`). A plain `SQLite.Table` in `table` is `REFERENCE_KIND_MISMATCH`. The store is a provider: nothing runs at boot.

## What exists in the database

| Object | Definition |
| --- | --- |
| column `id` | `text`, primary key |
| columns `subject`, `identifier` | `text`, not null, unique |
| column `password_hash` | `text`, nullable |
| column `claims` | `text` (JSON), not null |
| columns `created_at`, `updated_at` | fixed-width UTC text (`YYYY-MM-DDTHH:MM:SS.sssZ`), not null |
| column `disabled_at` | fixed-width UTC text, nullable |

The layout is internal to `identity-sql` and changes only through the schema's migrations.

SQLite compares text in binary order, so listings need no collation clause. A rename that meets a taken identifier is rolled back to a savepoint, which SQLite supports inside any transaction.

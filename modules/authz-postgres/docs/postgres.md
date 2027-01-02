---
description: "The PostgreSQL engine of the SQL role and assignment stores: the table and store kinds, what they create, and how instants and ordering behave on PostgreSQL."
sidebar_label: Authz — PostgreSQL
---

# `AuthzPostgres`

> Examples assume this module is imported under alias `Store`, `authz` under `Authz` (for the declared kinds, `GetEffectivePermissions` and `ListAssignableRoles`; the role and assignment operations, `Permissions` and `RbacPolicy` are re-exported under `Store`) and `postgres` under `Postgres`.

What a store guarantees, how a write behaves and how a listing pages are [`authz-sql`'s](https://hub.telo.run/module/oci/ghcr.io/telorun/authz-sql/); this page is what is particular to PostgreSQL.

## Kinds

- **`Store.AssignmentTable`** and **`Store.RoleTable`** — a `Postgres.Table` each, the author writing one field: `table`, the physical name. List them in the `Postgres.Schema` that creates and migrates them; the module issues no DDL. One table holds one store's rows.
- **`Store.AssignmentStore`** — `connection` (a `Postgres.Connection`), `schema` (the `Postgres.Schema` listing the table) and `table` (an `AssignmentTable`).
- **`Store.RoleStore`** — the same with a `RoleTable`, and `permissions` (a `Store.Permissions`). A plain `Postgres.Table` in `table` is `REFERENCE_KIND_MISMATCH`. The store is a provider: nothing runs at boot.

## What exists in the database

| Object | Definition |
| --- | --- |
| assignment columns `issuer`, `subject`, `role` | `text`, not null (a null issuer is the empty string) |
| assignment column `created_at` | `timestamptz`, not null |
| assignment columns `created_by_issuer`, `created_by_subject` | `text`, nullable |
| index `authz_<table>_holder` | unique on (`issuer`, `subject`, `role`) |
| index `authz_<table>_role` | on (`role`, `issuer`, `subject`) |
| role columns `id` (primary key), `name` (unique), `permissions` | `text`, not null |
| role column `description` | `text`, nullable |
| role columns `created_at`, `updated_at` | `timestamptz`, not null |
| role columns `created_by_issuer`, `created_by_subject`, `updated_by_issuer`, `updated_by_subject` | `text`, nullable |

## Order of listings

A listing pages in the database's own collation, which is not binary order for most locales. The order is stable and consistent across the pages of one store, so a cursor resumes where it left off; no collation clause is added, so an index over the listed columns serves it. Names that differ only by case or punctuation may sort differently from SQLite's.

## Transactions

A write made inside an open `Postgres.Transaction` on the store's connection joins it: a role created and granted there is read back inside it, kept at commit, and gone at rollback.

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
| columns `folded_identifier`, `name`, `folded_name`, `password_hash` | `text`, nullable, none unique |
| column `claims` | `text` (JSON), not null |
| columns `created_at`, `updated_at` | fixed-width UTC text (`YYYY-MM-DDTHH:MM:SS.sssZ`), not null |
| columns `disabled_at`, `email_verified_at` | fixed-width UTC text, nullable |

A table of an earlier layout gains the new columns when the schema next runs, and the first search [fills the folded identifiers](https://hub.telo.run/module/oci/ghcr.io/telorun/identity-sql/).

The layout is internal to `identity-sql` and changes only through the schema's migrations.

SQLite compares text in binary order, so listings need no collation clause. A rename that meets a taken identifier is rolled back to a savepoint, which SQLite supports inside any transaction.

## Invitations

- **`Users.InvitationTable`** — a `SQLite.Table`, the author writing `table`. List it in the `SQLite.Schema` beside the user table.
- **`Users.InvitationStore`** — `connection`, `schema` and `table` (an `InvitationTable`).

| Object | Definition |
| --- | --- |
| column `id` | `text`, primary key |
| columns `public_id`, `token_digest` | `text`, not null, unique |
| columns `realm`, `email` | `text`, not null |
| columns `folded_email`, `invited_by_subject` | `text`, not null |
| columns `name`, `folded_name`, `invited_by_issuer` | `text`, nullable |
| columns `created_at`, `sent_at`, `expires_at`, `kept_until` | fixed-width UTC text, not null |
| index `invitation_<table>_address` | `realm`, `email`; unique |
| index `invitation_<table>_kept` | `kept_until` |

What the store guarantees is [`identity-sql`'s](https://hub.telo.run/module/oci/ghcr.io/telorun/identity-sql/).

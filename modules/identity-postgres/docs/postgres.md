---
description: "The PostgreSQL engine of the SQL user store: the table and store kinds, what they create, and how instants and ordering behave on PostgreSQL."
sidebar_label: Identity — PostgreSQL
---

# `IdentityPostgres`

> Examples assume this module is imported under alias `Users`, `identity` under `Identity` (for `PasswordVerifier` and `DeclaredUsers`; the six user operations and the `User` shape are re-exported under `Users`) and `postgres` under `Postgres`.

What a store guarantees, how a write behaves and how a listing pages are [`identity-sql`'s](https://hub.telo.run/module/oci/ghcr.io/telorun/identity-sql/); this page is what is particular to PostgreSQL.

## Kinds

- **`Users.UserTable`** — a `Postgres.Table`, the author writing one field: `table`, the physical name. List it in the `Postgres.Schema` that creates and migrates it; the module issues no DDL. One table holds one store's users; a second population declares a second table.
- **`Users.UserStore`** — `connection` (a `Postgres.Connection`), `schema` (the `Postgres.Schema` listing the table) and `table` (a `UserTable`). A plain `Postgres.Table` in `table` is `REFERENCE_KIND_MISMATCH`. The store is a provider: nothing runs at boot.

## What exists in the database

| Object | Definition |
| --- | --- |
| column `id` | `text`, primary key |
| columns `subject`, `identifier` | `text`, not null, unique |
| columns `folded_identifier`, `name`, `folded_name`, `password_hash` | `text`, nullable, none unique |
| column `claims` | `text` (JSON), not null |
| columns `created_at`, `updated_at` | `timestamptz`, not null |
| columns `disabled_at`, `email_verified_at` | `timestamptz`, nullable |

A table of an earlier layout gains the new columns when the schema next runs, and the first search [fills the folded identifiers](https://hub.telo.run/module/oci/ghcr.io/telorun/identity-sql/).

## Order of listings

A listing by identifier or name pages in the database's own collation, which is not binary order for most locales. The order is stable and consistent across the pages of one store, so a cursor resumes where it left off; no collation clause is added, so the unique index over `identifier` serves the identifier order.

## Concurrent creates and transactions

Two replicas creating one identifier at once answer one `created` and one `taken`: the loser's insert waits for the winner's transaction and then finds the identifier held. A failed statement aborts a PostgreSQL transaction, so the store never lets a taken identifier fail one: a create is a conflict-ignoring insert, and a rename or a re-hash runs in a savepoint. A caller that catches `ERR_IDENTITY_IDENTIFIER_EXISTS` inside its `Postgres.Transaction` goes on and commits.

## Invitations

- **`Users.InvitationTable`** — a `Postgres.Table`, the author writing `table`. List it in the `Postgres.Schema` beside the user table.
- **`Users.InvitationStore`** — `connection`, `schema` and `table` (an `InvitationTable`).

| Object | Definition |
| --- | --- |
| column `id` | `text`, primary key |
| columns `public_id`, `token_digest` | `text`, not null, unique |
| columns `realm`, `email` | `text`, not null |
| columns `folded_email`, `invited_by_subject` | `text`, not null |
| columns `name`, `folded_name`, `invited_by_issuer` | `text`, nullable |
| columns `created_at`, `sent_at`, `expires_at`, `kept_until` | `timestamptz`, not null |
| index `invitation_<table>_address` | `realm`, `email`; unique |
| index `invitation_<table>_kept` | `kept_until` |

What the store guarantees is [`identity-sql`'s](https://hub.telo.run/module/oci/ghcr.io/telorun/identity-sql/).

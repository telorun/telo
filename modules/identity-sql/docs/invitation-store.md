---
description: "The SQL invitation store: the table and what each column holds, how a sending upserts one row per realm and address, and how lapsed rows are reclaimed."
sidebar_label: Identity — SQL invitation store
---

# `IdentitySql.InvitationStore`

> Examples assume an engine module (`identity-postgres` or `identity-sqlite`) is imported under alias `Users`.

A store implements [`identity`'s invitation store contract](https://hub.telo.run/module/oci/ghcr.io/telorun/identity/) over one table, one row per realm and address. Invitations live apart from the user table: an invited person is not a user.

| Field | Purpose |
| --- | --- |
| `connection`, `schema`, `table` | Where the invitations live, each narrowed to the engine's kinds by the engine module's `InvitationStore` and its `InvitationTable`. |

## The invitation table

| Column | Holds |
| --- | --- |
| `id` | The row's own UUIDv7, the primary key. It never leaves the store. |
| `public_id` | The invitation's id, unique. |
| `realm` | The set of accounts the invitation is to; unique together with `email`. |
| `email`, `folded_email` | The address in normal form, and folded for searching. |
| `name`, `folded_name` | The name as given and folded; both null when there is none. |
| `token_digest` | The digest of the link's secret, unique. |
| `invited_by_issuer`, `invited_by_subject` | Who sent it last; the issuer null for the application's own principals. |
| `created_at`, `sent_at`, `expires_at`, `kept_until` | Instants the caller gives. |

The unique index `invitation_<table>_address` covers `realm` and `email`, and the index `invitation_<table>_kept` covers `kept_until`. The author lists the table in the engine `Schema`, which creates and migrates it. One table holds the invitations of any number of realms, and several stores may share it.

## Writes and reads

- **A sending** is one `INSERT … ON CONFLICT (realm, email) DO UPDATE`: a row still kept keeps its id and creation, one that has lapsed is replaced whole. Two replicas sending to one address at once leave one row.
- **Every read** judges `kept_until` by the instant the caller passes, never by the database's clock.
- **A listing** is one count and one page over the same conditions; a search is a `LIKE` over the folded columns. Only the address order is served by an index.
- A write joins the open transaction on the store's connection.

## Reclaiming lapsed rows

Rows whose `kept_until` has passed by the application's clock are deleted in bounded, lock-skipping batches, each its own transaction. The sweep starts at the store's first call, not at boot, runs once a minute and keeps no application alive; a pass that fails is logged and the next one tries again. It only frees space.

## A third-party engine

As for users: an `InvitationTable` kind extending your engine's `Table` with `base:` (every column above in `internalColumns`, `public_id` and `token_digest` with `unique: true`, and a unique index over `realm` and `email`), and an `InvitationStore` kind extending `IdentitySql.InvitationStore`, narrowing the three slots and re-exporting the controller (`export { InvitationStore } from "@telorun/identity-sql"`). The engine's `Schema` instance must render `qualifiedTableName`, `instantParameter` and `skipLockedClause`, and its connection must run `INSERT … AS held … ON CONFLICT DO UPDATE … RETURNING` and `DELETE … RETURNING`.

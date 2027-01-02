---
description: "The SQL user store: the table and what each column holds, how every write behaves inside a caller's transaction, how listings page, and the recipe for a third-party engine."
sidebar_label: Identity — SQL user store
---

# `IdentitySql`

> Examples assume this module is imported under alias `IdentitySql`, `identity` under `Identity` and an engine module (`identity-postgres` or `identity-sqlite`) under `Users`.

A store implements the interfaces in [`identity`'s store contract](https://hub.telo.run/module/oci/ghcr.io/telorun/identity/) over one table. It keeps users and answers outcomes; the verifier and the operations own every code (`ERR_IDENTITY_*`), the subject, the hashing and the cursor envelope. A store compares exact strings and never normalizes. Nothing is cached, so a disable or a delete holds on every replica at the next login.

The author lists the table in the engine `Schema`, which creates and migrates it; no module issues DDL. **One table holds one store's users; a second population declares a second table.** Instants are written by the database's own clock, through the engine schema's current-instant expression.

## `IdentitySql.UserStore`

| Field | Purpose |
| --- | --- |
| `connection`, `schema`, `table` | Where the users live, each narrowed to the engine's kinds by the engine module's `UserStore` and its `UserTable`. |

**The user table**

| Column | Holds |
| --- | --- |
| `id` | The row's own UUIDv7, the primary key. It never leaves the store. |
| `subject` | The user's subject, `usr_` and 22 base-62 characters, with the column's `unique` flag. |
| `identifier` | The identifier in normal form, with the column's `unique` flag: the one identity a login and a rename compete for. |
| `folded_identifier` | The identifier folded, which a search reads; nullable and not unique. |
| `name`, `folded_name` | The person's name as written and folded, which searching and sorting read; both null when there is none. |
| `email_verified_at` | When the identifier was proven, or null. |
| `password_hash` | The hash as `Crypto.PasswordHash` writes it, or null for a user with no password. |
| `claims` | The claims as JSON text. |
| `disabled_at` | When the user was disabled, or null. |
| `created_at`, `updated_at` | Instants on the database's clock. |

A table created before `folded_identifier`, `name`, `folded_name` and `email_verified_at` gains them, empty, when the engine `Schema` next runs.

## Filling the folded identifiers

Rows written without `folded_identifier` are filled by the first listing **with a search**, before it counts and reads; a listing without one leaves them alone. Every search asks for such rows, so rows an earlier version writes while it still runs beside this one are filled too; no flag records that the fill is done.

The rows are written in batches of 500, one statement each. A write names the identifiers it read and touches only rows whose fold is still null, so replicas filling at once agree, and `updated_at` stays. It joins the caller's open transaction and is undone with it; otherwise each batch commits on its own. A fill that fails, as against a read-only database, fails the listing: a search never falls back to `identifier`.

A rename made by an **earlier** version of this module on a row that is already folded leaves the old fold behind, so finish replacing replicas before relying on a search to find renamed users.

Uniqueness is the column's flag and not an `indexes` entry, which both engines read back as the flag; the conflict-ignoring insert targets the `identifier` constraint.

## Writes

- **Create** is an insert that ignores a conflict on `identifier`; no row back means the identifier is taken. Two replicas creating `Alice@Example.com` and `alice@example.com` at once answer `created` once and `taken` once, and the loser waits for the winner's transaction if it is still open.
- **Rename** (an `UpdateUser` carrying an `identifier`) runs in `SqlConnection.runInNestedTransaction`: a unique violation (`isUniqueViolation`) is rolled back to the savepoint and answered as `taken`. Any other failure is thrown.
- **Re-hash** is one conditional update on the old hash, also in `runInNestedTransaction`, so its failure never aborts the caller's transaction. A hash someone changed since is answered `changed` and nothing is written.
- **A rename without `emailVerifiedAt`** clears `email_verified_at` in the same statement when the identifier changes.
- **Disable** sets `disabled_at` to the database's now unless it is already set; enabling clears it. **Set password** replaces the hash (null removes it) and `updated_at`. **Delete** is one `DELETE`.
- **Listing** is one count and one page over the same conditions. A search is a `LIKE` over `folded_identifier` and `folded_name`, its `%`, `_` and `\` escaped; no index serves it. The page is ordered in the order the database collates text, or by `created_at`, ties by identifier, and resumes after the sort key and identifier of its last row: it asks for one row more than the page, and `next` is present only when that row exists. A tail the store cannot read is `cursorInvalid` before any statement; any other is a bound value, never statement text, so an identifier longer after normalization than typed pages like any other. Only the identifier order is served by an index.

## Inside a transaction

Every write joins the open transaction on the store's connection (a `Sql.Transaction` the caller continues) and is its own statement otherwise. A caller that catches `ERR_IDENTITY_IDENTIFIER_EXISTS` inside its transaction can continue it on both engines, because a taken identifier on a create is a no-row answer, not a failed statement, and a rename's failure is rolled back to its savepoint. A re-hash whose write fails (a table that refuses the update) is logged once as `identity.password_rehash.failed` with the database's error as its cause and leaves the transaction to commit.

## A third-party engine

Declare, in a module of your own, the two kinds [`identity-sqlite`](https://hub.telo.run/module/oci/ghcr.io/telorun/identity-sqlite/) and [`identity-postgres`](https://hub.telo.run/module/oci/ghcr.io/telorun/identity-postgres/) hold:

1. **`UserTable`**: a kind that `extends` your engine's `Table` with `base:`. The author writes `table`; `columns: {}` and every column above is `internalColumns`, `subject` and `identifier` with `unique: true` and `id` the primary key. Timestamps are your engine's timestamp type, or fixed-width UTC text where it has none.
2. **`UserStore`**: a kind that `extends` `IdentitySql.UserStore`, narrows `connection`, `schema` and `table` to your engine's kinds and the module's own table kind, and names a controller that re-exports the shared one from this module's code specifier `@telorun/identity-sql` (`export { UserStore } from "@telorun/identity-sql"`).
3. Import `identity` directly under `Identity` with `reexport: true`: the six operations and the `Identity.User` shape then reach your importers under your alias.

The engine's `Schema` instance must render `qualifiedTableName`, `currentInstant`, `currentInstantPlus` and `instantParameter`, `CAST(… AS text)` of a timestamp must compare back to the same instant, and its connection must run `INSERT … ON CONFLICT DO NOTHING RETURNING`, `UPDATE … RETURNING` and `DELETE … RETURNING`, `runInNestedTransaction` and a unique-violation code `isUniqueViolation` reads.

A store of another kind (a document or key-value backend) implements [the store contract](https://hub.telo.run/module/oci/ghcr.io/telorun/identity/) directly and needs none of this.

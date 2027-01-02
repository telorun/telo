# Identity — SQL

Keep sign-in users, and people invited but not yet signed up, in tables of the application's own database, so every replica sees a user who signed up, was renamed, disabled or deleted, or changed a password, at the next login. This is the SQL family's shared half: the store contract and its engine-neutral implementation of [`identity`](https://hub.telo.run/module/oci/ghcr.io/telorun/identity/)'s user store interfaces. Declare the store with an engine module — [`identity-postgres`](https://hub.telo.run/module/oci/ghcr.io/telorun/identity-postgres/) or [`identity-sqlite`](https://hub.telo.run/module/oci/ghcr.io/telorun/identity-sqlite/).

## Why use this

- **A change holds everywhere at once** — nothing is cached; a user disabled or deleted through one replica is refused by all the others at their next login.
- **One identifier, one user** — two replicas creating or renaming to the same identifier answer the way a serial order would: one succeeds, the other is told it is taken.
- **Joins your transaction** — a write made inside an open `Sql.Transaction` on the store's connection commits or rolls back with it, and a refused identifier caught inside it does not abort it.
- **Invitations apart from users** — one row per realm and invited address, whatever the number of sendings, reclaimed in the background once it lapses.
- **Declared storage** — each table is a resource you declare and list in the engine `Schema`; the module issues no DDL.

## Kinds

| Kind | Role | Purpose |
| --- | --- | --- |
| `IdentitySql.UserStore` | Provider (abstract) | Stored users: `connection`, `schema`, `table`. Implemented by each engine module's `UserStore`. |
| `IdentitySql.InvitationStore` | Provider (abstract) | Pending invitations: `connection`, `schema`, `table`. Implemented by each engine module's `InvitationStore`. |

## Docs

- [The SQL user store](./docs/user-store.md) — the table, its writes inside a caller's transaction, and the recipe for a third-party engine.
- [The SQL invitation store](./docs/invitation-store.md) — the invitation table, sending, and reclaiming lapsed rows.

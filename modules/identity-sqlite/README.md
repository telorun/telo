# Identity — SQLite

Keep sign-in users in a SQLite table beside the application's own data, so every replica sees a user who signed up, was renamed, disabled or deleted, or changed a password, at the next login. This is the SQLite engine of [`identity-sql`](https://hub.telo.run/module/oci/ghcr.io/telorun/identity-sql/), which owns the contract and the implementation; this module adds the table and store kinds and brings the six user operations under its own alias.

## Why use this

- **One import to configure it** — `CreateUser`, `GetUser`, `ListUsers`, `UpdateUser`, `SetPassword`, `DeleteUser` and the `User` shape are written under this module's alias. Import `identity` itself only for `PasswordVerifier` and `DeclaredUsers`.
- **Search and sort** — `ListUsers` finds people by part of their identifier or name, filters the disabled and sorts by identifier, name or age.
- **One identifier, one user** — identifiers are stored in normal form, and a sign-up or rename to a taken one is refused on every replica.
- **A change holds everywhere at once** — nothing is cached, and a write is one statement.
- **Pending invitations, kept apart** — an invited address is a row of its own table, never a user.
- **Declared storage** — the table is a resource you declare and list in the `SQLite.Schema`, which creates and migrates it. The module issues no DDL.

## Kinds

| Kind | Role | Purpose |
| --- | --- | --- |
| `IdentitySqlite.UserTable` | Provider | A table of the engine holding users: `table` (the physical name). Every column is internal. |
| `IdentitySqlite.UserStore` | Provider | `connection`, `schema`, `table` (a `UserTable`). |
| `IdentitySqlite.InvitationTable` | Provider | A table holding pending invitations: `table` (the physical name). |
| `IdentitySqlite.InvitationStore` | Provider | `connection`, `schema`, `table` (an `InvitationTable`). |

## Example

```yaml
imports:
  SQLite: oci://ghcr.io/telorun/sqlite@<version>
  Identity: oci://ghcr.io/telorun/identity@<version>
  Crypto: oci://ghcr.io/telorun/crypto@<version>
  Users: oci://ghcr.io/telorun/identity-sqlite@<version>
targets:
  - !ref appSchema
---
kind: Users.UserTable
metadata: { name: userTable }
table: users
---
kind: SQLite.Schema
metadata: { name: appSchema }
connection: !ref db
tables: [!ref userTable]
---
kind: Users.UserStore
metadata: { name: users }
connection: !ref db
schema: !ref appSchema
table: !ref userTable
---
kind: Crypto.PasswordHash
metadata: { name: hasher }
algorithm: argon2id
---
kind: Identity.PasswordVerifier
metadata: { name: passwords }
hasher: !ref hasher
lookups:
  - kind: Identity.DeclaredUsers
    users:
      admin: { passwordHash: !cel "secrets.adminHash" }
  - !ref users
```

The administrator is declared, so it exists with no bootstrap write; every other user is a row, written with `Users.CreateUser` (`store: !ref users, hasher: !ref hasher`) and signed in through the verifier.

## Invitations

```yaml
kind: Users.InvitationTable
metadata: { name: invitationTable }
table: invitations
---
kind: Users.InvitationStore
metadata: { name: invitations }
connection: !ref db
schema: !ref appSchema
table: !ref invitationTable
```

List `!ref invitationTable` in the schema's `tables` beside the user table, and give the store to whatever invites people.

## Docs

- [SQLite engine](./docs/sqlite.md) — the table, what is created, and what is particular to SQLite.
- [The SQL user and invitation stores](https://hub.telo.run/module/oci/ghcr.io/telorun/identity-sql/) — what a store guarantees, shared by every engine.

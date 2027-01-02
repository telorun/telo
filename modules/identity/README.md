# Identity

Where an application's users come from and how their passwords are checked. Users are written in the manifest (`Identity.DeclaredUsers`) or kept in a store, and `Identity.PasswordVerifier` checks an identifier and password against them in order. The verifier is an `Auth.PasswordVerifier`, so `AuthBasic.Verifier` and any other consumer of one can use it.

## Kinds

| Kind | What it is |
| --- | --- |
| `Identity.UserLookup` | Abstract provider: finds a user by normalized identifier. |
| `Identity.UserStore` | Abstract, extends the lookup: users that can also be created, read, searched, listed, changed and deleted. |
| `Identity.MemoryUserStore` | A user store held in memory: one process, lost at exit, each replica holding its own users. For development, tests and single-instance applications. |
| `Identity.InvitationStore` | Abstract provider: people invited by address who have no account yet, one record per realm and address. |
| `Identity.MemoryInvitationStore` | An invitation store held in memory, with the limits of the memory user store. |
| `Identity.DeclaredUsers` | A lookup over users written in the manifest, each with a password hash. |
| `Identity.PasswordVerifier` | An `Auth.PasswordVerifier` over ordered `lookups` and a `Crypto.PasswordHash` named by `hasher`. |
| `Identity.CreateUser`, `GetUser`, `ListUsers`, `UpdateUser`, `SetPassword`, `DeleteUser` | Operations over a user store. |
| `Identity.User` | The shape of a reported user; never the hash. |

The module imports `auth` and `crypto` and nothing about HTTP. A durable store is provided by an engine module — [`identity-sqlite`](https://hub.telo.run/module/oci/ghcr.io/telorun/identity-sqlite/) or [`identity-postgres`](https://hub.telo.run/module/oci/ghcr.io/telorun/identity-postgres/) over the shared [`identity-sql`](https://hub.telo.run/module/oci/ghcr.io/telorun/identity-sql/) — and recognised by its methods (`@telorun/identity`); the operations over it are written under the engine module's alias. `Identity.MemoryUserStore` is this module's own store, held in memory. The engine modules keep pending invitations the same way, in a table apart from the users.

Docs: [lookups and stores](./docs/lookups.md), [declared users](./docs/declared-users.md), [the verifier](./docs/verifier.md), [store contract](./docs/store-contract.md), [invitation store contract](./docs/invitation-store-contract.md), [operations](./docs/operations.md), [ending what was issued](./docs/ending-sessions.md), [the first administrator](./docs/first-administrator.md)

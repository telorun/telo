# User operations

`Identity.CreateUser`, `GetUser`, `ListUsers`, `UpdateUser`, `SetPassword` and `DeleteUser` each name an `Identity.UserStore` in their `store` slot, so `Identity.DeclaredUsers`, which can only look users up, is refused at `telo check` (`REFERENCE_KIND_MISMATCH`). `CreateUser` and `SetPassword`, the only places a hash is written, also name a `Crypto.PasswordHash` in `hasher`. A store only keeps users (see the [store contract](./store-contract.md)); the operations own every code and rule.

A stored user's operations are written under the engine module's alias (`Users.CreateUser` over `IdentitySqlite`), because the engine module re-exports them; `identity` is imported only for `Identity.PasswordVerifier` and `Identity.DeclaredUsers`. Over `Identity.MemoryUserStore` they are written under `identity`'s own alias (`Identity.CreateUser`).

| Operation | Inputs | Output |
| --- | --- | --- |
| `CreateUser` | `identifier`, `password?`, `claims?` | `Identity.User` |
| `GetUser` | `subject` | `Identity.User` |
| `ListUsers` | `limit?` (1 to 1000, default 100), `cursor?` | `{ users, next }` |
| `UpdateUser` | `subject`, `identifier?`, `claims?`, `disabled?` | `Identity.User` |
| `SetPassword` | `subject`, `password` (null removes it) | `Identity.User` |
| `DeleteUser` | `subject` | `{ deleted }` |

`Identity.User` is `{ subject, identifier, claims, disabledAt, hasPassword, createdAt, updatedAt }`; **the hash is never reported**, and `password` is sensitive so it stays out of traces and logs.

- **Identifiers** given to `CreateUser` and `UpdateUser` are stored in normal form. They must be valid (see the [normal form](https://hub.telo.run/module/oci/ghcr.io/telorun/auth/)): a blank identifier, one with a control or format character (a right-to-left override, a trailing `U+0085`) or more than 256 characters is `ERR_INPUT_INVALID`.
- **Subject.** A created user's subject is `usr_` and the base-62 text of 128 random bits, minted by `CreateUser`. It is never the identifier and never reused, so an identifier can be renamed without moving anything keyed by the subject, and a later user can never inherit an earlier one's grants.
- `CreateUser` throws `ERR_IDENTITY_IDENTIFIER_EXISTS` for a taken identifier (`Alice@Example.com` and `alice@example.com` are one).
- `UpdateUser` is a merge: an omitted or null member is unchanged, `claims` replace the whole and `disabled: true` records when. A rename to a taken identifier throws `ERR_IDENTITY_IDENTIFIER_EXISTS`.
- `GetUser`, `UpdateUser` and `SetPassword` throw `ERR_IDENTITY_USER_NOT_FOUND` for an unknown subject; `DeleteUser` answers `{ deleted: false }`.
- `ListUsers` pages in identifier order by an opaque cursor (`next` is null when no more users exist). A cursor that a listing of this store did not return is `ERR_IDENTITY_CURSOR_INVALID`.
- Every store call goes through one guard: a store that throws becomes `ERR_IDENTITY_STORE_UNAVAILABLE` (its failure as `cause`), a cancellation and a durable suspension pass through unchanged, and an answer the contract rules out is `ERR_IDENTITY_STORE_INCONSISTENT`.

Disabling, deleting and setting a password affect **future password logins only**: see [ending what was issued](./ending-sessions.md).

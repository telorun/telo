# User operations

`Identity.CreateUser`, `GetUser`, `ListUsers`, `UpdateUser`, `SetPassword` and `DeleteUser` each name an `Identity.UserStore` in their `store` slot, so `Identity.DeclaredUsers`, which can only look users up, is refused at `telo check` (`REFERENCE_KIND_MISMATCH`). `CreateUser` and `SetPassword`, the only places a hash is written, also name a `Crypto.PasswordHash` in `hasher`. A store only keeps users (see the [store contract](./store-contract.md)); the operations own every code and rule.

A stored user's operations are written under the engine module's alias (`Users.CreateUser` over `IdentitySqlite`), because the engine module re-exports them; `identity` is imported only for `Identity.PasswordVerifier` and `Identity.DeclaredUsers`. Over `Identity.MemoryUserStore` they are written under `identity`'s own alias (`Identity.CreateUser`).

| Operation | Inputs | Output |
| --- | --- | --- |
| `CreateUser` | `identifier`, `password?`, `name?`, `emailVerifiedAt?`, `claims?` | `Identity.User` |
| `GetUser` | `subject` | `Identity.User` |
| `ListUsers` | `search?`, `disabled?`, `sort?`, `limit?` (1 to 1000, default 100), `cursor?` | `{ users, total, next }` |
| `UpdateUser` | `subject`, `identifier?`, `name?`, `emailVerifiedAt?`, `claims?`, `disabled?` | `Identity.User` |
| `SetPassword` | `subject`, `password` (null removes it) | `Identity.User` |
| `DeleteUser` | `subject` | `{ deleted }` |

`Identity.User` is `{ subject, identifier, name, emailVerifiedAt, claims, disabledAt, hasPassword, createdAt, updatedAt }`; **the hash is never reported**, and `password` is sensitive so it stays out of traces and logs.

- **Identifiers** given to `CreateUser` and `UpdateUser` are stored in normal form. They must be valid (see the [normal form](https://hub.telo.run/module/oci/ghcr.io/telorun/auth/)): a blank identifier, one with a control or format character (a right-to-left override, a trailing `U+0085`) or more than 256 characters is `ERR_INPUT_INVALID`.
- **Subject.** A created user's subject is `usr_` and the base-62 text of 128 random bits, minted by `CreateUser`. It is never the identifier and never reused, so an identifier can be renamed without moving anything keyed by the subject, and a later user can never inherit an earlier one's grants.
- `CreateUser` throws `ERR_IDENTITY_IDENTIFIER_EXISTS` for a taken identifier (`Alice@Example.com` and `alice@example.com` are one).
- **Name.** A person's name is stored as written, up to 256 characters without control characters; a blank one is no name, and `name` is then null.
- **Proof of the identifier.** `emailVerifiedAt` says when the identifier was proven to be the user's, or null. An application writes it, for example when importing people whose addresses another system proved.
- `UpdateUser` is a merge: an omitted member is unchanged, `claims` replace the whole and `disabled: true` records when. A null `identifier`, `claims` or `disabled` changes nothing, while a null `name` or `emailVerifiedAt` clears it. A rename to a taken identifier throws `ERR_IDENTITY_IDENTIFIER_EXISTS`.
- **A new identifier is unproven.** Writing an identifier other than the current one without `emailVerifiedAt` clears the proof; writing the same one, however it is cased, keeps it.
- `CreateUser` and `SetPassword` throw `ERR_PASSWORD_TOO_LONG` for a password longer than the hasher takes, which only bcrypt without a pepper has.
- `GetUser`, `UpdateUser` and `SetPassword` throw `ERR_IDENTITY_USER_NOT_FOUND` for an unknown subject; `DeleteUser` answers `{ deleted: false }`.
- `ListUsers` pages by an opaque cursor (`next` is null when no more users match) and answers in `total` how many match. A cursor belongs to the `search`, `disabled` and `sort` it was issued for; on another listing, or if no listing of this store returned it, it is `ERR_IDENTITY_CURSOR_INVALID`.
- `search` keeps users whose identifier or name contains the text. `search` ignores case in every alphabet: two texts match when they read the same in capital letters, with `İ` counting as `I`. Accents count. So `οδοσ` finds `ΟΔΟΣ`, `strasse` finds `Straße` and `ibrahim` finds `İbrahim`, while `łuk` finds `Łukasz` and `luk` does not. The text is literal: `%` and `_` are ordinary characters.
- Searching is not how identifiers are told apart: `straße` and `strasse` are two users, and a search for either finds both (see the [normal form](https://hub.telo.run/module/oci/ghcr.io/telorun/auth/)).
- `disabled: true` lists only disabled users, `false` only enabled ones.
- `sort` is `{ by, direction }`: `by` one of `identifier`, `name`, `createdAt`, `direction` `ascending` (default) or `descending`. Omitted, users come by identifier. Names sort ignoring case, and users without one come last in either direction.
- A store that answers another generation of the store contract, or none, stops the start with `ERR_IDENTITY_STORE_ABI_UNSUPPORTED`.
- `ERR_IDENTITY_STORE_ABI_UNSUPPORTED`, `ERR_IDENTITY_STORE_UNAVAILABLE`, `ERR_IDENTITY_STORE_INCONSISTENT` and `ERR_IDENTITY_CURSOR_INVALID` name the same failures of an [invitation store](./invitation-store-contract.md).
- Every store call goes through one guard: a store that throws becomes `ERR_IDENTITY_STORE_UNAVAILABLE` (its failure as `cause`), a cancellation and a durable suspension pass through unchanged, and an answer the contract rules out is `ERR_IDENTITY_STORE_INCONSISTENT`.

## Searching

```yaml
- name: found
  invoke: { kind: Users.ListUsers, store: !ref users }
  inputs: { search: ada, disabled: false, sort: { by: createdAt, direction: descending }, limit: 20 }
```

Disabling, deleting and setting a password affect **future password logins only**: see [ending what was issued](./ending-sessions.md).

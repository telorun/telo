# User lookup and store contract

The interface is exported as `@telorun/identity` (an `exports.code` specifier of this module). A lookup or store is **recognised by its methods**, never by its class or by having imported this module, so a backend in another repository implements the methods and nothing else. It keeps users and answers **outcomes**; the verifier and the operations own every error code, the subject, the hashing and every security behaviour. A failure of the storage itself is thrown as it arrives: the verifier raises it as `ERR_IDENTITY_LOOKUP_UNAVAILABLE`, an operation as `ERR_IDENTITY_STORE_UNAVAILABLE`, each with it as `cause`.

A kind providing a lookup extends `Identity.UserLookup`; a store extends `Identity.UserStore` (which extends the lookup). Both are `Telo.Provider`s.

Every method takes the calling invocation's context last, so a remote call can be cancelled with it. **A store compares exact strings and never normalizes**: identifiers arrive in normal form (`Auth.normalizeIdentifier`), written by the operations and presented by the verifier, so two backends cannot disagree on what one identifier is. A subject is the text the operation minted, `usr_` and 22 base-62 characters.

## UserLookup

| Method | Answers |
| --- | --- |
| `findUser(identifier)` | `{ outcome: "found", user }` or `{ outcome: "absent" }`, `user` being `{ subject, passwordHash, disabled, claims }` (`passwordHash` null when the user has no password). |

## UserStore (adds)

A store implements `replacePasswordHash` in addition to every method below; a lookup that implements it too is upgraded by the verifier.

| Method | Answers |
| --- | --- |
| `createUser({ subject, identifier, passwordHash, claims })` | `{ outcome: "created", user }` or `{ outcome: "taken" }` when the identifier is held. Never an error for a taken identifier. |
| `getUser(subject)` | `{ outcome: "found", user }` or `{ outcome: "absent" }`. |
| `listUsers({ limit, after? })` | `{ outcome: "page", users, next? }` in identifier order, `next` (the last identifier on the page) only when more users exist, or `{ outcome: "cursorInvalid" }` for an `after` it cannot read as its own. |
| `updateUser({ subject, identifier?, claims?, disabled? })` | `{ outcome: "updated", user }`, `{ outcome: "absent" }` or `{ outcome: "taken" }` when a rename's identifier is held by another user. A member left out is unchanged; `claims` replace the whole; `disabled: true` sets `disabledAt` to the store's now unless it is already set, `false` clears it. |
| `setPasswordHash(subject, passwordHash)` | `{ outcome: "updated", user }` or `{ outcome: "absent" }`. A null hash removes the password. |
| `replacePasswordHash(subject, { from, to })` | `replaced` when the stored hash was still `from` and is now `to`, `changed` when it was not (nothing written), or `absent`. One conditional write. |
| `deleteUser(subject)` | `{ outcome: "deleted" }` or `{ outcome: "absent" }`. A deleted subject is never reused. |

A stored user is `{ subject, identifier, passwordHash, claims, disabledAt, createdAt, updatedAt }`, instants being timestamp values written on the store's own clock.

## Rules

- A rename or a create that races another for one identifier: exactly one wins, the other answers `taken`.
- A store never reports a user whose `subject` differs from the one asked for; the operations check the answers they use and raise `ERR_IDENTITY_STORE_INCONSISTENT` for one the contract rules out.
- A cursor tail is untrusted on every call: it is a position to seek to, never statement text, and one the store cannot read is `cursorInvalid` before any read.
- A store never caches a lookup, so a disable or a delete holds on every replica at the next login.

## Running the contract suite

The behaviour every store promises is one fixture library, `tests/__fixtures__/user-store-suite`, which imports only `identity`, `crypto` and `assert` and takes an empty `Identity.UserStore` as its `users` input; a backend's test is an application importing it with its own store. A second library, `tests/__fixtures__/unavailable-store-suite`, takes `brokenUsers`, a store whose reads fail, and is run by every backend that can supply one. `Identity.MemoryUserStore` is the store `identity` runs the first suite against.

## Identity.MemoryUserStore

Keeps its users on its own instance: one process, lost at exit, each replica holding its own. It takes no fields and fits development, tests and single-instance applications; use a database-backed store wherever users must survive a restart or be shared.

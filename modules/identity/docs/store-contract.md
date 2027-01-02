# User lookup and store contract

The interface is exported as `@telorun/identity` (an `exports.code` specifier of this module). A lookup or store is **recognised by its methods**, never by its class or by having imported this module, so a backend in another repository implements the methods and nothing else. A store also states which generation of this contract it implements. It keeps users and answers **outcomes**; the verifier and the operations own every error code, the subject, the hashing and every security behaviour. A failure of the storage itself is thrown as it arrives: the verifier raises it as `ERR_IDENTITY_LOOKUP_UNAVAILABLE`, an operation as `ERR_IDENTITY_STORE_UNAVAILABLE`, each with it as `cause`.

A kind providing a lookup extends `Identity.UserLookup`; a store extends `Identity.UserStore` (which extends the lookup). Both are `Telo.Provider`s.

Every method takes the calling invocation's context last, so a remote call can be cancelled with it. **A store stores and compares the forms it is given**, as exact strings: identifiers arrive in normal form (`Auth.normalizeIdentifier`) and the folded texts and a `search` arrive [folded](#folded-texts), written by the operations and presented by the verifier, so two backends cannot disagree on what one identifier is or what a search matches. A subject is the text the operation minted, `usr_` and 22 base-62 characters.

## UserLookup

| Method | Answers |
| --- | --- |
| `findUser(identifier)` | `{ outcome: "found", user }` or `{ outcome: "absent" }`, `user` being `{ subject, passwordHash, disabled, claims }` (`passwordHash` null when the user has no password). |

## UserStore (adds)

### The contract generation

`abi()` answers `user_store-1`, synchronously. A change a store must honour moves the generation, so a store written for an earlier contract is never asked for something it would silently ignore. Every operation resolves its `store` when the application starts: a store with every method that answers another generation, or has no `abi()`, is `ERR_IDENTITY_STORE_ABI_UNSUPPORTED` with `data` `{ abi, supported }`, before any user is read. A store used only as a verifier lookup needs no generation.

A store written before generations adds `abi()`, stores `foldedIdentifier`, `name`, `foldedName` and `emailVerifiedAt`, takes `search`, `disabled` and `sort` in `listUsers` and answers `total`. One that already holds users fills their `foldedIdentifier` with `foldForSearch` from `@telorun/identity` before it answers a search.

A kind that resolves a user store in a controller of its own uses `resolveUserStore(ctx, ref, describe)` from `@telorun/identity`, never a bare method check. It reads users through `new StoredUsers(store, describe)`, whose `find(identifier)`, `get(subject)` and `setPasswordHash(subject, hash)` (a null hash removes the password) answer the stored user or null, and `replacePasswordHash(subject, from, to)` answers whether the stored hash was still `from` and is now `to`. They raise `ERR_IDENTITY_STORE_UNAVAILABLE` and `ERR_IDENTITY_STORE_INCONSISTENT` as the operations do; `isValidIdentifier(text)` is the rule an identifier is held to. What they answer includes the password hash, so it never leaves that kind.

### Methods

A store implements `replacePasswordHash` in addition to every method below; a lookup that implements it too is upgraded by the verifier.

| Method | Answers |
| --- | --- |
| `abi()` | `user_store-1`. |
| `createUser({ subject, identifier, foldedIdentifier, name, foldedName, emailVerifiedAt, passwordHash, claims })` | `{ outcome: "created", user }` or `{ outcome: "taken" }` when the identifier is held. Never an error for a taken identifier. |
| `getUser(subject)` | `{ outcome: "found", user }` or `{ outcome: "absent" }`. |
| `listUsers({ limit, sort, after?, search?, disabled? })` | `{ outcome: "page", users, total, next? }` or `{ outcome: "cursorInvalid" }` for an `after` it cannot read as its own. See [listing](#listing). |
| `updateUser({ subject, identifier?, foldedIdentifier?, name?, foldedName?, emailVerifiedAt?, claims?, disabled? })` | `{ outcome: "updated", user }`, `{ outcome: "absent" }` or `{ outcome: "taken" }` when a rename's identifier is held by another user. A member left out is unchanged; `claims` replace the whole; `disabled: true` sets `disabledAt` to the store's now unless it is already set, `false` clears it. `identifier` and `foldedIdentifier` come together, as do `name` and `foldedName`, null clearing both of the latter; and a null `emailVerifiedAt` clears it. **An `identifier` other than the held one, with no `emailVerifiedAt` in the request, clears `emailVerifiedAt`** in the same atomic change; the held identifier written again keeps it. |
| `setPasswordHash(subject, passwordHash)` | `{ outcome: "updated", user }` or `{ outcome: "absent" }`. A null hash removes the password. |
| `replacePasswordHash(subject, { from, to })` | `replaced` when the stored hash was still `from` and is now `to`, `changed` when it was not (nothing written), or `absent`. One conditional write. |
| `deleteUser(subject)` | `{ outcome: "deleted" }` or `{ outcome: "absent" }`. A deleted subject is never reused. |

A stored user is `{ subject, identifier, name, emailVerifiedAt, passwordHash, claims, disabledAt, createdAt, updatedAt }`; `name` and `emailVerifiedAt` are null when there is none. `disabledAt`, `createdAt` and `updatedAt` are written on the store's own clock; `emailVerifiedAt` is the instant the request carries. `foldedIdentifier` and `foldedName` are stored for searching and sorting and never answered.

## Folded texts

A store keeps two folded texts beside a user: `foldedIdentifier` for searching, and `foldedName` for searching and sorting, null when there is no name. Neither is an identity: lookups, uniqueness and the sort by identifier stay on `identifier`, and `foldedIdentifier` is not unique (`straße` and `strasse` fold alike).

`foldForSearch(text)`, exported by `@telorun/identity`, is these steps in this order, and they are normative:

1. The normal form of an identifier (`Auth.normalizeIdentifier`).
2. Upper-casing by the full, language-neutral Unicode mapping (`toUpperCase`).
3. Removing `U+0307` where it directly follows `I`.
4. Lower-casing.
5. `ς` replaced by `σ`.
6. NFKC.

## Listing

| Member | Meaning |
| --- | --- |
| `limit` | 1 to 1000. |
| `search` | Present only when non-empty: folded; keeps users whose `foldedIdentifier` or `foldedName` contains it, as literal text (no character is a wildcard). |
| `disabled` | Present only to narrow: `true` keeps disabled users, `false` the others. |
| `sort` | `{ by: "identifier" \| "name" \| "createdAt", direction: "ascending" \| "descending" }`. `name` orders by `foldedName`, `identifier` by `identifier`. Ties are broken by identifier in the same direction, and users without a name come after every named one in both directions. |
| `after` | The `next` of an earlier page of the same `search`, `disabled` and `sort`; the operations refuse a cursor used with others. |

`total` counts every user `search` and `disabled` match, on every page. `next` is an opaque string of the store's own, present only when more matches follow. Text is ordered by the store's own comparison, the same one for the page and its cursor.

## Rules

- A rename or a create that races another for one identifier: exactly one wins, the other answers `taken`.
- A store never reports a user whose `subject` differs from the one asked for; the operations check the answers they use and raise `ERR_IDENTITY_STORE_INCONSISTENT` for one the contract rules out.
- A cursor tail is untrusted on every call: it is a position to seek to, never statement text, and one the store cannot read is `cursorInvalid` before any read.
- A store never caches a lookup, so a disable or a delete holds on every replica at the next login.

## Running the contract suite

The behaviour every store promises is one fixture library, `tests/__fixtures__/user-store-suite`, which imports only `identity` and standard modules and takes an empty `Identity.UserStore` as its `users` input; a backend's test is an application importing it with its own store. A second library, `tests/__fixtures__/unavailable-store-suite`, takes `brokenUsers`, a store whose reads fail, and is run by every backend that can supply one. `Identity.MemoryUserStore` is the store `identity` runs the first suite against.

## Identity.MemoryUserStore

Keeps its users on its own instance: one process, lost at exit, each replica holding its own. It takes no fields and fits development, tests and single-instance applications; use a database-backed store wherever users must survive a restart or be shared.

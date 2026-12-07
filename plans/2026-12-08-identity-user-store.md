---
status: draft
priority: high
depends-on: []
packages: [modules/identity, modules/identity-sql, modules/identity-sqlite, modules/identity-postgres, cel, templating, modules/auth-basic, modules/protection, modules/http-server, modules/alerting-http, modules/alerting-ui, modules/alert-rules-http, modules/alert-rules-ui, apps/authoring-agent, docs]
refinement: not-started
---

# Users in the manifest or in a database

## Problem

An application's users can live only in the manifest. `Identity.DeclaredUsers` is the one place a user exists, and it is at once the user list and the password checker. An application whose users sign up, change passwords or are disabled by an administrator has nowhere to keep them, and a second backend would have to re-implement the password check, including the part that makes an unknown identifier cost as much as a wrong password.

`DeclaredUsers` also carries `roles` and `scopes` per user. What a caller may do is an access fact that must also hold for callers who have no local user record (OIDC, API keys), so it does not belong on the user record.

## Constraints

None.

## Surface

**Added**
- `Identity.UserSource` — abstract provider: looks a user up by identifier, answering subject, password hash (or none), disabled and claims, or that there is no such user.
- `Identity.UserStore` — abstract, extends `Identity.UserSource`: a source whose users can be created, read, listed, changed and deleted.
- `Identity.User` — shape of a reported user: `subject`, `identifier`, `claims`, `disabled`, `hasPassword`, `createdAt`, `updatedAt`. Never the hash.
- `Identity.PasswordVerifier` — an `Auth.PasswordVerifier` over `sources` (ordered list of `Identity.UserSource`) and `hasher` (`Crypto.PasswordHash`).
- `Identity.CreateUser` — slots `store`, `hasher`; `{ identifier, password?, claims? }` → `Identity.User`.
- `Identity.GetUser` — slot `store`; `{ subject }` → `Identity.User`.
- `Identity.ListUsers` — slot `store`; `{ limit?, cursor? }` → `{ users, next }`.
- `Identity.UpdateUser` — slot `store`; `{ subject, identifier?, claims?, disabled? }` → `Identity.User`.
- `Identity.SetPassword` — slots `store`, `hasher`; `{ subject, password }` (`password` sensitive, null removes it) → `Identity.User`.
- `Identity.DeleteUser` — slot `store`; `{ subject }` → `{ deleted }`.
- `Identity.normalizeIdentifier(text)` — exported function: the one normal form of an identifier.
- `@telorun/identity` — code specifier: the user source and store method contract.
- Module `identity-sql` (`IdentitySql`) — `IdentitySql.Store` abstract (`connection`, `schema`, `table`, `name`) and the engine-neutral store; code specifier `@telorun/identity-sql`.
- Module `identity-sqlite` (`IdentitySqlite`) — `IdentitySqlite.Table`, `IdentitySqlite.Store`; re-exports the six operations and `Identity.User`.
- Module `identity-postgres` (`IdentityPostgres`) — `IdentityPostgres.Table`, `IdentityPostgres.Store`; re-exports the six operations and `Identity.User`.
- CEL `string.normalize(form)` — core catalog: Unicode normalization, `form` one of `NFC`, `NFD`, `NFKC`, `NFKD`.
- `IDENTITY_IDENTIFIER_NOT_NORMALIZED` — a declared identifier is not in normal form.
- `IDENTITY_IDENTIFIER_DUPLICATE` — two declared sources of one verifier declare one identifier.
- `IDENTITY_SUBJECT_RESERVED` — a declared subject starts with `usr_`.
- `IDENTITY_STORE_NAME_DUPLICATE` / `ERR_IDENTITY_STORE_NAME_DUPLICATE` — two stores claim one `name` in one table.
- `ERR_IDENTITY_IDENTIFIER_AMBIGUOUS` — more than one source knows the presented identifier.
- `ERR_IDENTITY_IDENTIFIER_TAKEN` — create or rename to an identifier the store already holds.
- `ERR_IDENTITY_USER_NOT_FOUND` — no user with that subject.
- `ERR_IDENTITY_STORE_UNAVAILABLE` — the store could not be read or written (original failure as `cause`).
- `ERR_IDENTITY_STORE_INCONSISTENT` — the store answered something its contract rules out.

**Changed**
- `Identity.DeclaredUsers` — now an `Identity.UserSource` provider, no longer a password checker; entries gain `disabled`.

**Removed**
- `Identity.DeclaredUsers.hasher` — moves to `Identity.PasswordVerifier`.
- `Identity.DeclaredUsers.users.*.roles`, `.scopes` — role assignments belong to `authz`.

## Impact

**Performance:** a login reads every listed source once, plus one hash verification, as today. A store adds one indexed point read per login, and one conditional write when a hash is re-hashed.
**Complexity:** one more source/store/verifier split, the same as `api-key`; three modules for the SQL family whose engine halves are only declarations.

## Solution

### Sources, stores and the verifier

This follows the `api-key` split. **A source stores users and answers outcomes; the verifier and the operations own every code and every security behaviour.**

- `Identity.UserSource` is a lookup by normalized identifier.
- `Identity.UserStore` adds create, get by subject, list, update, set-password-hash, conditionally replace a hash, and delete. A store is recognised by these methods (`@telorun/identity`), never by a class, so a backend in another repository implements them and nothing else.
- `Identity.DeclaredUsers` keeps its `users` map keyed by identifier. Each entry has `passwordHash`, optional `subject` (the identifier when omitted), `claims` and `disabled`.

`Identity.PasswordVerifier` takes `sources` (at least one) and `hasher`.

- It normalizes the presented identifier and asks **every** source.
  - **No source knows it:** it verifies against a dummy hash made at creation and answers `unknown`.
  - **Exactly one source knows it:** that user decides.
  - **More than one source knows it:** it throws `ERR_IDENTITY_IDENTIFIER_AMBIGUOUS`. "First source wins" would let a declared user quietly shadow a stored one.
- Asking every source also keeps the timing the same whichever source holds the user.
- **A user with no password hash** is verified against the dummy hash and answers `mismatch`.
- **A disabled user** answers `disabled` only once the password matched, so `disabled` never confirms that an account exists to someone without its password.
- **Re-hashing:** when `Crypto.PasswordHash` reports that a stored hash is weaker than the configured one and the user came from a store, the verifier replaces the hash with one conditional write. It writes only if the stored hash is still the one it verified, so a concurrent `SetPassword` wins. A declared user is never re-hashed.
- **The principal it answers:**
  - `subject` from the record, `issuer` null, `kind: user`;
  - `claims` from the record;
  - `scopes`, `roles` and `permissions` empty;
  - `amr: [pwd]`, `authenticatedAt` now, `via` the verifier's name.

`Protection.PasswordThrottle` and `AuthBasic.Verifier` are unchanged: they name an `Auth.PasswordVerifier`, which is now `Identity.PasswordVerifier`.

### Identifiers and subjects

**An identifier has one normal form:** lower-cased in full Unicode (CEL `lower`), then NFC, in the RFC 8265 order. It is computed by the exported `Identity.normalizeIdentifier` and by a TypeScript twin used by the verifier and every operation before a store sees an identifier. Both are held to one conformance file in the module. A store compares exact strings and never normalizes, so two backends cannot disagree on what one identifier is.

The normalization step needs a function the core CEL catalog lacks. `string.normalize(form)` joins it in both evaluators (Node and Rust), with conformance vectors.

**Rules on `Identity.DeclaredUsers`:**
- An identifier that `normalizeIdentifier` would change is `IDENTITY_IDENTIFIER_NOT_NORMALIZED`.
- A subject starting with `usr_` is `IDENTITY_SUBJECT_RESERVED`. Declared and stored users share the issuer null, so a declared subject must never collide with a minted one.

**Rule on `Identity.PasswordVerifier`:** one identifier in two of its declared sources is `IDENTITY_IDENTIFIER_DUPLICATE`, a resource rule resolving `sources`.

**A stored user's subject is minted:** `usr_` followed by base62 of 128 random bits. It is never the identifier and is never reused, so an identifier can be renamed without moving anything keyed by the subject, and a later user can never inherit an earlier one's grants.

### Operations

The six operations each name an `Identity.UserStore` through `store`. `CreateUser` and `SetPassword` also name a `Crypto.PasswordHash` through `hasher`, because they are the only places a hash is written.

- `CreateUser` throws `ERR_IDENTITY_IDENTIFIER_TAKEN` on a taken identifier.
- `UpdateUser` is a merge: an omitted member is unchanged and `claims` is replaced whole. Renaming to a taken identifier throws `ERR_IDENTITY_IDENTIFIER_TAKEN`.
- `GetUser`, `UpdateUser` and `SetPassword` throw `ERR_IDENTITY_USER_NOT_FOUND` for an unknown subject. `DeleteUser` answers `{ deleted: false }`.
- `ListUsers` pages in identifier order by an opaque cursor: `limit` 1–1000, default 100; `next` only when more exist.
- Every store call goes through one guard:
  - a store that throws becomes `ERR_IDENTITY_STORE_UNAVAILABLE`, its failure as `cause`;
  - a cancellation and a durable suspension pass through unchanged;
  - an answer the contract rules out is `ERR_IDENTITY_STORE_INCONSISTENT`.

### The SQL family

`identity-sql` is the shared half: the `IdentitySql.Store` abstract and the one engine-neutral store, which names no engine. `identity-sqlite` and `identity-postgres` each hold only:
- a `Table` kind that extends the engine's `Table` through `base:`, with one author field, `table`, and every column internal;
- a `Store` kind narrowing the slots to that engine's kinds and re-exporting the shared store.

The author lists the table in the engine `Schema`; no module issues DDL.

**Re-exports follow the import-what-you-configure selection from the start.**
- Each engine module imports `identity` directly beside `identity-sql`: only a direct import can be marked for re-export.
- It re-exports what that rule selects: the six operations (each has a single `store` slot its `Store` fills) and the `Identity.User` shape.
- It does not re-export `Identity.PasswordVerifier` (`sources` is a list) or `Identity.DeclaredUsers` (no slot the engine fills). An application configures those, so it imports `identity` for them.
- If the `reexport` import key has shipped when this is built, each engine marks its `identity` import. Otherwise the entries are written by hand, as the current one-import rule requires. The import-what-you-configure plan's table lists both engines, marking `identity`, so its conversion replaces them.
- `identity-sql` re-exports nothing.

**The table**
- **Columns:** an internal UUIDv7 key; the store `name`; `subject`; `identifier`; `password_hash` (nullable); `claims` (JSON text); `disabled_at`, `created_at` and `updated_at`, written on the database's clock.
- **Indexes:** unique (`name`, `identifier`) and unique (`name`, `subject`). Several stores share one table under different names.
- **Writes:**
  - a create or rename that hits the identifier index is `ERR_IDENTITY_IDENTIFIER_TAKEN`;
  - re-hashing is one conditional update on the old hash;
  - every write joins the caller's open transaction on the store's connection, and is its own statement otherwise.

**Duplicate store names:** two stores claiming one `name` in one table is `IDENTITY_STORE_NAME_DUPLICATE`. It is a referrer rule with `coReferrers: /table` on each engine's `Table` kind, whose referrer filter names `IdentitySql.Store`. Its runtime twin `ERR_IDENTITY_STORE_NAME_DUPLICATE` is raised when the store is created.

`modules/identity-sql/docs/` states the recipe for a third-party engine: a `Table` kind via `base:`, a `Store` narrowing the slots, the restated name rule, and a re-export of `@telorun/identity-sql`.

### First administrator

No bootstrap write. The first administrator is a declared user listed in the verifier's `sources` beside the store, its hash read from `secrets:`. Rotating the secret takes effect at the next deploy, and removing the entry revokes it. The module docs show the hashing step once.

### Existing manifests

There is no migration entry: the old document splits into two and the referrer changes. Each in-repo manifest is rewritten so that the `Identity.DeclaredUsers` keeps `users` and an `Identity.PasswordVerifier` holds `sources: [!ref users]` and `hasher`, with the referrer pointing at the verifier. The manifests are the tests of:
- `auth-basic`;
- `protection`;
- `http-server`'s authentication fixtures;
- `alerting-http`, `alerting-ui`, `alert-rules-http` and `alert-rules-ui`.

The changelog fragment is `Added` and describes the break.

### Documentation

- `modules/identity/docs/`: the sources, the verifier, the operations and the first administrator. A stored user's operations are written under the engine module's alias.
- `modules/identity-sql/docs/`: the table and the third-party recipe.
- Hub descriptions for every new kind.
- The `what-you-get.md` entry **Users in your own database**.
- The authoring-agent primer.
- `modules/CLAUDE.md`'s password paragraph.

## Verify

- An unknown identifier, a wrong password, a password-less user and a disabled user each cost exactly one hasher verification, across a declared source and a store.
- `Alice@Example.com` and `alice@example.com` created at once from two replicas: one succeeds, the other throws `ERR_IDENTITY_IDENTIFIER_TAKEN`.
- One identifier in a declared source and a store throws `ERR_IDENTITY_IDENTIFIER_AMBIGUOUS`, not a refusal.
- A declared identifier `Alice` fails `telo check` with `IDENTITY_IDENTIFIER_NOT_NORMALIZED`; a declared subject `usr_x` fails with `IDENTITY_SUBJECT_RESERVED`.
- A user created with an old hasher configuration is re-hashed on its next login, and a `SetPassword` racing that login keeps its own hash.
- Renaming a user keeps its subject; a deleted user's subject never reappears.
- A test importing only `identity-sqlite`, `identity`, `sqlite` and `crypto` declares `CreateUser` under the engine's alias and signs the created user in through `Identity.PasswordVerifier`.
- Every manifest test of the touched modules passes, and the PostgreSQL integration test under `modules/identity-postgres/tests/integration/` passes against the container fixture.

---
status: done
priority: high
depends-on: [2026-12-08-rbac.md]
packages: [analyzer, modules/auth, modules/identity, modules/identity-sql, modules/identity-sqlite, modules/identity-postgres, modules/protection, modules/sql, modules/sqlite, modules/postgres, modules/crud, cel, templating, modules/auth-basic, modules/http-server, modules/alerting-http, modules/alerting-ui, modules/alert-rules-http, modules/alert-rules-ui, apps/authoring-agent, docs]
refinement: ready
---

# Users in the manifest or in a database

## Problem

An application's users can live only in the manifest. `Identity.DeclaredUsers` is the one place a user exists, and it is at once the user list and the password checker. An application whose users sign up, change passwords or are disabled by an administrator has nowhere to keep them, and a second backend would have to re-implement the password check, including the part that makes an unknown identifier cost as much as a wrong password.

`DeclaredUsers` also carries `roles` and `scopes` per user. What a caller may do is an access fact that must also hold for callers who have no local user record (OIDC, API keys), so it does not belong on the user record.

## Constraints

None.

## Surface

**Added**
- `Identity.UserLookup` — abstract provider: looks a user up by normalized identifier, answering subject, password hash (or none), disabled and claims, or that there is no such user.
- `Identity.UserStore` — abstract, extends `Identity.UserLookup`: a lookup whose users can also be created, read, listed, changed and deleted.
- `Identity.User` — shape of a reported user: `subject`, `identifier`, `claims`, `disabledAt`, `hasPassword`, `createdAt`, `updatedAt`. Never the hash.
- `Identity.MemoryUserStore` — an `Identity.UserStore` held in the process's memory, empty at start; for development, tests and single-instance applications.
- `Identity.PasswordVerifier` — an `Auth.PasswordVerifier` over `lookups` (ordered list of `Identity.UserLookup`) and `hasher` (`Crypto.PasswordHash`).
- `Identity.CreateUser` — slots `store`, `hasher`; `{ identifier, password?, claims? }` → `Identity.User`.
- `Identity.GetUser` — slot `store`; `{ subject }` → `Identity.User`.
- `Identity.ListUsers` — slot `store`; `{ limit?, cursor? }` → `{ users, next }`.
- `Identity.UpdateUser` — slot `store`; `{ subject, identifier?, claims?, disabled? }` → `Identity.User`.
- `Identity.SetPassword` — slots `store`, `hasher`; `{ subject, password }` (`password` sensitive, null removes it) → `Identity.User`.
- `Identity.DeleteUser` — slot `store`; `{ subject }` → `{ deleted }`.
- `Auth.normalizeIdentifier(text)` — exported function: the one normal form of an identifier.
- `@telorun/auth` — code specifier: the TypeScript twin of `Auth.normalizeIdentifier`.
- `@telorun/identity` — code specifier: the user lookup and store method contract.
- `@telorun/identity-sql` — code specifier: the engine-neutral SQL user store.
- Module `identity-sql` (`IdentitySql`) — `IdentitySql.UserStore` abstract (`connection`, `schema`, `table`).
- Module `identity-sqlite` (`IdentitySqlite`) — `IdentitySqlite.UserTable`, `IdentitySqlite.UserStore`; re-exports the six operations and `Identity.User`.
- Module `identity-postgres` (`IdentityPostgres`) — `IdentityPostgres.UserTable`, `IdentityPostgres.UserStore`; re-exports the six operations and `Identity.User`.
- `@telorun/sql` `SqlConnection.runInNestedTransaction` — runs statements in a savepoint of the caller's open transaction, rolled back alone on failure, or in a transaction of their own when none is open.
- `@telorun/sql` `isUniqueViolation` — reads an engine failure as a unique-index violation.
- CEL `normalize(text, form)` — core catalog: Unicode normalization, `form` one of `'NFC'`, `'NFD'`, `'NFKC'`, `'NFKD'`.
- `IDENTITY_IDENTIFIER_NOT_NORMALIZED` / `ERR_IDENTITY_IDENTIFIER_NOT_NORMALIZED` — a declared identifier is not in normal form (check / creation).
- Stored subject format `usr_<22 base62>` — the subject of every stored user.
- `ERR_IDENTITY_IDENTIFIER_EXISTS` — create or rename to an identifier the store already holds.
- `ERR_IDENTITY_USER_NOT_FOUND` — no user with that subject.
- `ERR_IDENTITY_CURSOR_INVALID` — `ListUsers`: the cursor was not returned by a listing of this store, or the store can no longer read it.
- `ERR_IDENTITY_LOOKUP_UNAVAILABLE` — the verifier: a lookup it asked could not be read (original failure as `cause`).
- `ERR_IDENTITY_STORE_UNAVAILABLE` — an operation: the store could not be read or written (original failure as `cause`).
- `ERR_IDENTITY_STORE_INCONSISTENT` — the store answered something its contract rules out.

**Changed**
- `Identity.DeclaredUsers` — a `Telo.Provider` extending `Identity.UserLookup`, no longer a `Telo.Invocable` extending `Auth.PasswordVerifier`; keys must be in normal form.
- `Auth.PasswordVerifier` — its contract states that identifiers equal under `Auth.normalizeIdentifier` are one identifier.
- `Protection.PasswordThrottle` — keys its budget on the SHA-256 of `Auth.normalizeIdentifier(identifier)`, no longer of the raw identifier.
- `x-telo-resource-rules` / `x-telo-referrer-rules` `message` — accepts `!interpolate`, its holes evaluated over the rule's bindings on a violation.

**Removed**
- `Identity.DeclaredUsers.hasher` — moves to `Identity.PasswordVerifier`.
- `Identity.DeclaredUsers.users.*.roles`, `.scopes` — role assignments move to `Authz.DeclaredAssignments`.

## Vocabulary

`+2 −0`

- **CEL `normalize(text, form)`** (core catalog).
  - **Need:** `telo check` must refuse a declared user `Alice:` (or `ａｄｍｉｎ:`, or `"admin "`), who could never sign in because every presented identifier is normalized first. The rule is CEL over the `users` keys, and computing the normal form in CEL needs Unicode normalization.
  - **Existing vocabulary:** `lower` and `trim` leave fullwidth and decomposed spellings distinct, so `ａｄｍｉｎ` and `admin` stay two accounts that look identical.
  - **A module:** a `Telo.Function` can only compose catalog functions, and none normalizes Unicode.
  - **Widening an existing term:** `lower` with a form argument would make `lower` mean two things.
  - **Replacing one:** nothing it could replace.
  - **Future uses:** any rule or value that compares text a person typed:
    - a tag or slug written in a manifest, refused when it is not in the form a lookup will compare (`normalize(lower(tag), 'NFKC')`);
    - an OIDC `preferred_username` or an email from a provider, matched against a stored identifier by a `!cel` mapping;
    - a duplicate check in a step comparing a typed organization name with stored ones (`!sql` hole `${{ normalize(lower(inputs.name), 'NFKC') }}`), where a name pasted from a macOS document arrives decomposed.
  - **Editor:** no new work. VS Code's CEL completion already offers every global catalog function with its signatures and description, so `normalize` appears there once it is in the catalog. The `form` argument is a plain string literal with no completion of its four values.
- **`!interpolate` on a rule's `message`** (`x-telo-resource-rules`, `x-telo-referrer-rules`) — a new shape an existing annotation accepts.
  - **Need:** the refused `Alice:` must name the form to write (`write 'alice'`); a static message only says something is wrong, leaving `telo check` less actionable than the creation twin.
  - **Existing vocabulary:** a static `message` cannot name per-violation data.
  - **A module:** a rule's message is read by the analyzer, not by any module.
  - **Widening an existing term:** this is the widening — the key `message` and the tag `!interpolate` keep their meanings (text with `${{ }}` holes, always a string), evaluated by the analyzer once per violation over the rule's bindings. A plain string keeps its meaning.
  - **Replacing one:** a rule-level rename fix cannot be expressed in the one fix shape, which replaces the anchored value, not the key.
  - **Future uses:** any rule whose message names what it found — a duplicate name naming the other holder, a column naming its table, a reference naming the kind it expected.
  - **Editor:** the holes get completion, hover and colouring from the bindings reader the rule's condition already uses.

## Impact

**Performance:** a login asks lookups in order until one knows the identifier, so a declared login reads no store, plus one hash verification, as today. A store adds one indexed point read per login, and one conditional write when a hash is re-hashed. The throttle normalizes the identifier before hashing it.
**Complexity:** one lookup/store/verifier split, as `api-key`; six operation kinds; three modules for the SQL family whose engine halves are only declarations; one core catalog function in two evaluators with a Unicode-normalization dependency in the Rust one; a normalization function with a TypeScript twin held to one conformance file; two members in `@telorun/sql`; eleven existing manifests rewritten.

## Solution

### Lookups, stores and the verifier

This follows the `api-key` split. **Lookups and stores keep users and answer outcomes; the verifier and the operations own every code and every security behaviour.**

- `Identity.UserLookup` finds a user by normalized identifier, and does nothing else.
- `Identity.UserStore` adds create, get by subject, list, update, set-password-hash, conditionally replace a hash, and delete. Create and rename answer "taken" as an outcome, never an error. A store is recognised by these methods (`@telorun/identity`), never by a class, so a backend in another repository implements them and nothing else.
- `Identity.DeclaredUsers` keeps its `users` map keyed by identifier. Each entry has `passwordHash`, optional `subject` (the identifier when omitted) and `claims`. A declared user is never disabled: removing its entry revokes it.

`Identity.PasswordVerifier` takes `lookups` (at least one, ordered) and `hasher`.

- It normalizes the presented identifier and asks the lookups **one at a time, in order, stopping at the first that knows it**. That lookup decides; a lookup after it is never asked. So a sign-up can never make a declared user's login fail, and a declared administrator signs in while the store is down or hanging. The docs recommend listing declared users first.
- **No lookup knows it:** every lookup was asked; it verifies against a dummy hash made at creation and answers `unknown`. An identifier that is not valid (below) answers the same way.
- **A lookup that was asked and failed** fails the login with `ERR_IDENTITY_LOOKUP_UNAVAILABLE`. A lookup takes the invocation context last, so the login's deadline and cancellation reach the read.
- **Timing:** the one hash verification per login, a dummy one for an unknown identifier, is what hides whether an identifier exists. It holds for hashes at the hasher's configured parameters: after a parameter change, a wrong password for a user not yet re-hashed costs the old parameters until that user's next successful login, and the docs say so. Which lookup holds a user is not hidden: a declared login is faster than a stored one by one indexed read, and the docs say so.
- **A user with no password hash** is verified against the dummy hash and answers `mismatch`.
- **A disabled user** answers `disabled` only once the password matched, so `disabled` never confirms that an account exists to someone without its password.
- **Re-hashing:** when `Crypto.PasswordHash` reports that a stored hash is weaker than the configured one and the user came from a store, the verifier replaces the hash with one conditional write. It writes only if the stored hash is still the one it verified, so a concurrent `SetPassword` wins. A disabled user is re-hashed too. A failed re-hash write never fails the login: it is logged as one warning with its cause and the subject, `event_name` `identity.password_rehash.failed`, correlated to the login's span by being written inside the login's dispatch, the old hash stays, and the next login tries again. A declared user is never re-hashed.
- **The principal it answers:**
  - `subject` from the record, `issuer` null, `kind: user`;
  - `claims` from the record;
  - `scopes`, `roles` and `permissions` empty;
  - `amr: [pwd]`, `authenticatedAt` now, `via` the verifier's name.

`AuthBasic.Verifier` is unchanged: it names an `Auth.PasswordVerifier`, which is now `Identity.PasswordVerifier`.

### Identifiers and subjects

**An identifier has one normal form, defined by `auth`**, the contract every password verifier and the throttle already import: NFKC, then lower-case in full Unicode (CEL `lower`), then NFKC again, then the catalog `trim` (ECMAScript white space and line terminators). Trimming runs last so the form is idempotent. It is computed by the exported `Auth.normalizeIdentifier` and by its TypeScript twin (`@telorun/auth`), both held to one conformance file in `auth` whose rows also check `f(f(x)) == f(x)`. The verifier, every operation and `Protection.PasswordThrottle` normalize before anything else sees an identifier. A store compares exact strings and never normalizes, so two backends cannot disagree on what one identifier is.

The form needs a function the core CEL catalog lacks. `normalize(text, form)` joins it in both evaluators (Node and Rust), with conformance vectors; a literal `form` outside the four names is the existing `CEL_INVALID_ARGUMENT`.

**An identifier is valid** when it holds at least one character that is not white space, no control (`Cc`) or format (`Cf`) character, and at most 256 characters. This is schema on the declared `users` keys and on the identifier inputs of `CreateUser` and `UpdateUser`, so an invalid one is `SCHEMA_VIOLATION` at check and `ERR_INPUT_INVALID` at a call.

**Rule on `Identity.DeclaredUsers`:** an identifier that `Auth.normalizeIdentifier` would change is `RESOURCE_RULE_VIOLATED` with rule `IDENTITY_IDENTIFIER_NOT_NORMALIZED`, and the message, an `!interpolate` over the rule's `key`, names the normal form to write. A hole that fails at evaluation still reports the violation, its source shown in place of its value, and the rule defect once. Its twin `ERR_IDENTITY_IDENTIFIER_NOT_NORMALIZED` is raised when the resource is created, and the pair is pinned in `identity`'s tests.

**A stored user's subject is minted:** `usr_` followed by base62 of 128 random bits. It is never the identifier and is never reused, so an identifier can be renamed without moving anything keyed by the subject, and a later user can never inherit an earlier one's grants. `usr_` is a naming convention, not a reservation: declared subjects are the operator's.

### Operations

The six operations each name an `Identity.UserStore` through `store`. `CreateUser` and `SetPassword` also name a `Crypto.PasswordHash` through `hasher`, because they are the only places a hash is written.

- `CreateUser` throws `ERR_IDENTITY_IDENTIFIER_EXISTS` on a taken identifier.
- `UpdateUser` is a merge: an omitted or null member is unchanged and `claims` is replaced whole. Renaming to a taken identifier throws `ERR_IDENTITY_IDENTIFIER_EXISTS`.
- `GetUser`, `UpdateUser` and `SetPassword` throw `ERR_IDENTITY_USER_NOT_FOUND` for an unknown subject. `DeleteUser` answers `{ deleted: false }`.
- `ListUsers` pages in identifier order by an opaque cursor: `limit` 1–1000, default 100; `cursor` null for the first page; `next` only when more exist. As in `api-key`, the operation owns the cursor envelope and the store owns only the tail inside it (the last identifier), answering a tail it cannot read as an outcome.
- Every store call goes through one guard:
  - a store that throws becomes `ERR_IDENTITY_STORE_UNAVAILABLE`, its failure as `cause`;
  - a cancellation and a durable suspension pass through unchanged;
  - an answer the contract rules out is `ERR_IDENTITY_STORE_INCONSISTENT`.

**Disabling, deleting and setting a password affect future password logins only.** Sessions, API keys and bearer tokens already issued to the subject stay valid until they end, because ending a credential belongs to whoever issued it. The docs give the recipe in a `Telo.Sequence`, for an account takeover as for a disable: `UpdateUser`, `DeleteUser` or `SetPassword`, then `Session.EndAll` for the subject, and for API keys `ApiKey.List` then `ApiKey.Revoke`. The descriptions of those three kinds say they end nothing already issued.

### The SQL family

`identity-sql` is the shared half: the `IdentitySql.UserStore` abstract and the one engine-neutral store (`@telorun/identity-sql`), which names no engine. `identity-sqlite` and `identity-postgres` each hold only:
- a `UserTable` kind that extends the engine's `Table` through `base:`, with one author field, `table`, and every column internal;
- a `UserStore` kind narrowing the slots to that engine's kinds and re-exporting the shared store.

The author lists the table in the engine `Schema`; no module issues DDL. One table holds one store's users; a second population declares a second table.

**Re-exports.** Each engine module imports `identity` with `reexport: true` beside `identity-sql`, which brings the six operations (each has a single `store` slot its `UserStore` fills) and the `Identity.User` shape under the engine's alias. It does not bring `Identity.PasswordVerifier` (`lookups` is a list) or `Identity.DeclaredUsers` (no slot the engine fills); an application configures those, so it imports `identity` for them. The `modules/CLAUDE.md` re-export rule is corrected to say a single-valued reference slot: a list's items do not count. `identity-sql` re-exports nothing.

**The table**
- **Columns:** an internal UUIDv7 key; `subject`; `identifier`; `password_hash` (nullable); `claims` (JSON text); `disabled_at`, `created_at` and `updated_at`, written on the database's clock.
- **Uniqueness:** `identifier` and `subject` each carry the column's `unique` flag, not an `indexes` entry, which both engines' schema passes read back as the flag; the conflict-ignoring insert targets the `identifier` constraint.
- **Writes:**
  - a create is a conflict-ignoring insert on the `identifier` index on both engines, and no row back is the outcome "taken";
  - a rename runs in `SqlConnection.runInNestedTransaction`; a unique violation (`isUniqueViolation`) is rolled back to the savepoint and answered as "taken";
  - re-hashing is one conditional update on the old hash, also in `SqlConnection.runInNestedTransaction`, so its failure never aborts the caller's transaction;
  - every write joins the caller's open transaction on the store's connection, and is its own statement otherwise. A caller that catches `ERR_IDENTITY_IDENTIFIER_EXISTS` inside its transaction can continue it on both engines.

`SqlConnection.runInNestedTransaction` and `isUniqueViolation` are engine-neutral members of `@telorun/sql`, implemented by `sqlite` and `postgres`.

`modules/identity-sql/docs/` states the recipe for a third-party engine: a `UserTable` kind via `base:`, a `UserStore` narrowing the slots, and a re-export of `@telorun/identity-sql`.

### First administrator

No bootstrap write. The first administrator is a declared user listed first in the verifier's `lookups`, before the store, its hash read from `secrets:`. Rotating the secret takes effect at the next deploy, and removing the entry revokes it. The module docs show the hashing step once.

### Examples

**An application with sign-up, self-service password change and an admin API**, on SQLite. Sign-up is open to invited addresses only; the application keeps its own invitations table keyed by the normalized address.

```yaml
kind: Telo.Application
metadata: { name: Notes, version: 1.0.0 }
imports:
  Users: ../../modules/identity-sqlite
  Identity: ../../modules/identity
  Auth: ../../modules/auth
  Sql: ../../modules/sql
  SQLite: ../../modules/sqlite
  Crypto: ../../modules/crypto
  AuthBasic: ../../modules/auth-basic
  Protection: ../../modules/protection
  RateLimit: ../../modules/rate-limit
  CacheMemory: ../../modules/cache-memory
  Authz: ../../modules/authz
  Http: ../../modules/http-server
variables:
  dbFile: { env: DB_FILE, type: string, x-telo-type: { name: Telo.HostPath, entry: file }, default: notes.db }
secrets:
  adminHash: { env: NOTES_ADMIN_HASH, type: string }
ports: { http: { env: PORT, protocol: http, default: 8080 } }
targets:
  - !ref appSchema
  - !ref server
---
kind: SQLite.Connection
metadata: { name: db }
file: !cel "variables.dbFile"
---
kind: Users.UserTable
metadata: { name: userTable }
table: users
---
kind: SQLite.Schema
metadata: { name: appSchema }
connection: !ref db
tables:
  - !ref userTable
  # `email` holds Auth.normalizeIdentifier of the invited address.
  - kind: SQLite.Table
    table: invitations
    columns: { email: { type: text, primaryKey: true } }
    seeds: { key: [email], rows: [{ email: alice@example.com }, { email: bob@example.com }] }
---
kind: Users.UserStore
metadata: { name: users }
connection: !ref db
schema: !ref appSchema
table: !ref userTable
---
kind: Crypto.PasswordHash
metadata: { name: hasher }
algorithm: bcrypt
parameters: { bcrypt: { cost: 12 } }
---
kind: Authz.RbacPolicy
metadata: { name: admins }
permissions: { kind: Authz.Permissions, permissions: { users.admin: {} } }
roles:
  - { kind: Authz.DeclaredRoles, roles: { admin: { permissions: [users.admin] } } }
assignments:
  - { kind: Authz.DeclaredAssignments, subjects: { admin: [admin] } }
---
kind: Http.Api
metadata: { name: signupApi }
catches:
  - when: !cel "problem.code == 'ERR_IDENTITY_IDENTIFIER_EXISTS'"
    status: 409
    content: { application/problem+json: {} }
  - when: !cel "problem.code == 'NOT_INVITED'"
    status: 403
    content: { application/problem+json: {} }
routes:
  - request:
      method: POST
      path: /
      schema:
        body: { type: object, required: [email, password], additionalProperties: false, properties: { email: { type: string, format: email }, password: { type: string, minLength: 12 } } }
    inputs: { email: !cel "request.body.email", password: !cel "request.body.password" }
    handler:
      kind: Telo.Sequence
      inputType:
        kind: Telo.JsonSchema
        schema: { type: object, required: [email, password], properties: { email: { type: string }, password: { type: string, writeOnly: true } } }
      outputType: !ref Users.User
      steps:
        - name: invited
          invoke: { kind: Sql.Query, connection: !ref db }
          inputs:
            sql: !sql "SELECT 1 FROM invitations WHERE email = ${{ Auth.normalizeIdentifier(inputs.email) }}"
        - name: check
          if: !cel "size(steps.invited.result.rows) == 0"
          then:
            - name: refuse
              throw: { code: NOT_INVITED, displayMessage: This address has no invitation. }
        - name: create
          invoke: { kind: Users.CreateUser, store: !ref users, hasher: !ref hasher }
          inputs: { identifier: !cel "inputs.email", password: !cel "inputs.password" }
      outputs: !cel "steps.create.result"
    returns:
      - status: 201
        content: { application/json: { body: !cel "result" } }
---
kind: Http.Api
metadata: { name: accountsApi }
catches:
  - when: !cel "problem.code == 'ERR_IDENTITY_IDENTIFIER_EXISTS'"
    status: 409
    content: { application/problem+json: {} }
  - when: !cel "problem.code == 'ERR_IDENTITY_USER_NOT_FOUND'"
    status: 404
    content: { application/problem+json: {} }
routes:
  - request:
      method: PUT
      path: /me/password
      schema:
        body: { type: object, required: [password], additionalProperties: false, properties: { password: { type: string, minLength: 12 } } }
    inputs: { subject: !cel "request.principal.subject", password: !cel "request.body.password" }
    handler: { kind: Users.SetPassword, store: !ref users, hasher: !ref hasher }
    returns:
      - { status: 204 }
  - request:
      method: GET
      path: /users
      schema:
        query: { type: object, properties: { limit: { type: integer, minimum: 1, maximum: 1000, default: 100 }, cursor: { type: string } } }
    authorization: { policy: !ref admins, inputs: { action: users.admin } }
    inputs:
      limit: !cel "request.query.limit"
      cursor: !cel "'cursor' in request.query ? request.query.cursor : null"
    handler: { kind: Users.ListUsers, store: !ref users }
    returns:
      - status: 200
        content: { application/json: { body: !cel "result" } }
  - request:
      method: GET
      path: /users/{subject}
      schema: { params: &subjectParams { type: object, required: [subject], properties: { subject: { type: string } } } }
    authorization: { policy: !ref admins, inputs: { action: users.admin } }
    inputs: { subject: !cel "request.params.subject" }
    handler: { kind: Users.GetUser, store: !ref users }
    returns:
      - status: 200
        content: { application/json: { body: !cel "result" } }
  - request:
      method: PATCH
      path: /users/{subject}
      schema:
        params: *subjectParams
        body: { type: object, additionalProperties: false, properties: { identifier: { type: string }, claims: { type: object }, disabled: { type: boolean } } }
    authorization: { policy: !ref admins, inputs: { action: users.admin } }
    inputs:
      subject: !cel "request.params.subject"
      identifier: !cel "has(request.body.identifier) ? request.body.identifier : null"
      claims: !cel "has(request.body.claims) ? request.body.claims : null"
      disabled: !cel "has(request.body.disabled) ? request.body.disabled : null"
    handler: { kind: Users.UpdateUser, store: !ref users }
    returns:
      - status: 200
        content: { application/json: { body: !cel "result" } }
  - request:
      method: DELETE
      path: /users/{subject}
      schema: { params: *subjectParams }
    authorization: { policy: !ref admins, inputs: { action: users.admin } }
    inputs: { subject: !cel "request.params.subject" }
    handler: { kind: Users.DeleteUser, store: !ref users }
    returns:
      - status: 200
        content: { application/json: { body: !cel "result" } }
---
kind: Http.Server
metadata: { name: server }
listen: { port: !cel "ports.http" }
mounts:
  - path: /signup
    mount: !ref signupApi
    authentication: { anonymous: allow }
  - path: /api
    mount: !ref accountsApi
    authentication:
      verifiers:
        - verifier:
            kind: AuthBasic.Verifier
            realm: Notes
            passwords:
              kind: Protection.PasswordThrottle
              budget: { kind: RateLimit.Budget, store: { kind: CacheMemory.Store }, limit: 5, window: 15m }
              passwords:
                kind: Identity.PasswordVerifier
                hasher: !ref hasher
                lookups:
                  - kind: Identity.DeclaredUsers
                    users:
                      admin: { passwordHash: !cel "secrets.adminHash" }
                  - !ref users
          from: { kind: Http.FromAuthorization, schemes: [Basic] }
```

On the wire, with `NOTES_ADMIN_HASH` holding the hash of `admin-pass`:

```console
$ curl -s -X POST localhost:8080/signup -H 'content-type: application/json' \
    -d '{"email":"Alice@Example.com","password":"correct horse battery"}'
{"subject":"usr_5wHZbQq1nVfK8sXeT2mLrD","identifier":"alice@example.com","claims":{},"disabledAt":null,"hasPassword":true,"createdAt":"2026-12-10T09:14:02.511Z","updatedAt":"2026-12-10T09:14:02.511Z"}

$ curl -s -o /dev/null -w '%{http_code}\n' -X POST localhost:8080/signup -H 'content-type: application/json' \
    -d '{"email":"ALICE@example.com","password":"another long one"}'
409

$ curl -s -o /dev/null -w '%{http_code}\n' -X POST localhost:8080/signup -H 'content-type: application/json' \
    -d '{"email":"carol@example.com","password":"not invited at all"}'
403

$ curl -s -o /dev/null -w '%{http_code}\n' -X POST localhost:8080/signup -H 'content-type: application/json' \
    -d '{"email":"bob@example.com","password":"bobs long password"}'
201

$ curl -s -o /dev/null -w '%{http_code}\n' -u admin:admin-pass -X PATCH localhost:8080/api/users/usr_5wHZbQq1nVfK8sXeT2mLrD \
    -H 'content-type: application/json' -d '{"identifier":"Bob@Example.com"}'
409

$ curl -s -u admin:admin-pass 'localhost:8080/api/users?limit=1'
{"users":[{"subject":"usr_5wHZbQq1nVfK8sXeT2mLrD","identifier":"alice@example.com","claims":{},"disabledAt":null,"hasPassword":true,"createdAt":"2026-12-10T09:14:02.511Z","updatedAt":"2026-12-10T09:14:02.511Z"}],"next":"eyJ2IjoxLCJ0IjoiYWxpY2VAZXhhbXBsZS5jb20ifQ"}

$ curl -s -u admin:admin-pass -X PATCH localhost:8080/api/users/usr_5wHZbQq1nVfK8sXeT2mLrD \
    -H 'content-type: application/json' -d '{"disabled":true}'
{"subject":"usr_5wHZbQq1nVfK8sXeT2mLrD","identifier":"alice@example.com","claims":{},"disabledAt":"2026-12-10T09:20:44.090Z","hasPassword":true,"createdAt":"2026-12-10T09:14:02.511Z","updatedAt":"2026-12-10T09:20:44.090Z"}

$ curl -s -o /dev/null -w '%{http_code}\n' -u 'alice@example.com:correct horse battery' -X PUT localhost:8080/api/me/password \
    -H 'content-type: application/json' -d '{"password":"a new long password"}'
401
```

Both 409s are the problem `{ "code": "ERR_IDENTITY_IDENTIFIER_EXISTS" }`: `ALICE@example.com` normalizes to the identifier Alice already holds, and `Bob@Example.com` to Bob's. The 403 is the application's own `NOT_INVITED`. The last call is refused because Alice is disabled; the 401 carries the same body and `Basic realm="Notes", charset="UTF-8"` challenge as a wrong password.

**Before**, a declared user carries its roles and scopes, and the users hold the hasher:

```yaml
kind: Telo.Application
metadata: { name: Orders, version: 1.0.0 }
imports:
  Identity: ../../modules/identity
  Crypto: ../../modules/crypto
  AuthBasic: ../../modules/auth-basic
  Authz: ../../modules/authz
  Http: ../../modules/http-server
secrets:
  aliceHash: { env: ORDERS_ALICE_HASH, type: string }
ports: { http: { env: PORT, protocol: http, default: 8080 } }
targets:
  - !ref server
---
kind: Http.Api
metadata: { name: api }
routes:
  - request: { path: /orders, method: GET }
    authorization:
      action: orders.read
      policy:
        kind: Authz.CelPolicy
        rules:
          - when: !cel "principal != null && 'admin' in principal.roles"
          - when: !cel "true"
            allow: false
            reason: administrators only
    returns:
      - status: 200
        content: { application/json: { body: { subject: !cel "request.principal.subject" } } }
---
kind: Http.Server
metadata: { name: server }
listen: { port: !cel "ports.http" }
mounts:
  - path: /api
    mount: !ref api
    authentication:
      verifiers:
        - verifier:
            kind: AuthBasic.Verifier
            realm: Orders
            passwords:
              kind: Identity.DeclaredUsers
              hasher: { kind: Crypto.PasswordHash, algorithm: bcrypt }
              users:
                alice: { passwordHash: !cel "secrets.aliceHash", roles: [admin], scopes: ["orders:read"] }
          from: { kind: Http.FromAuthorization, schemes: [Basic] }
```

**After**, the users are a lookup inside an `Identity.PasswordVerifier`, which holds the hasher; `roles` and `scopes` are gone, and Alice's role is assigned by `Authz.DeclaredAssignments` and checked by `Authz.RbacPolicy`:

```yaml
kind: Telo.Application
metadata: { name: Orders, version: 1.0.0 }
imports:
  Identity: ../../modules/identity
  Crypto: ../../modules/crypto
  AuthBasic: ../../modules/auth-basic
  Authz: ../../modules/authz
  Http: ../../modules/http-server
secrets:
  aliceHash: { env: ORDERS_ALICE_HASH, type: string }
ports: { http: { env: PORT, protocol: http, default: 8080 } }
targets:
  - !ref server
---
kind: Http.Api
metadata: { name: api }
routes:
  - request: { path: /orders, method: GET }
    authorization:
      inputs: { action: orders.read }
      policy:
        kind: Authz.RbacPolicy
        permissions: { kind: Authz.Permissions, permissions: { orders.read: {} } }
        roles:
          - { kind: Authz.DeclaredRoles, roles: { admin: { permissions: [orders.read] } } }
        assignments:
          - { kind: Authz.DeclaredAssignments, subjects: { alice: [admin] } }
    returns:
      - status: 200
        content: { application/json: { body: { subject: !cel "request.principal.subject" } } }
---
kind: Http.Server
metadata: { name: server }
listen: { port: !cel "ports.http" }
mounts:
  - path: /api
    mount: !ref api
    authentication:
      verifiers:
        - verifier:
            kind: AuthBasic.Verifier
            realm: Orders
            passwords:
              kind: Identity.PasswordVerifier
              hasher: { kind: Crypto.PasswordHash, algorithm: bcrypt }
              lookups:
                - kind: Identity.DeclaredUsers
                  users:
                    alice: { passwordHash: !cel "secrets.aliceHash" }
          from: { kind: Http.FromAuthorization, schemes: [Basic] }
```

**Refused:** the After document with the key `Alice:` in place of `alice:`.

```console
$ telo check ./telo.yaml
telo.yaml:42:21  error  Identity.DeclaredUsers/<name> at 'users.Alice': identifier 'Alice' is not in normal form; write 'alice'  RESOURCE_RULE_VIOLATED
```

### Existing manifests

There is no migration entry: the old document splits into two and the referrer changes. Each in-repo manifest is rewritten as in the After example: the `Identity.DeclaredUsers` keeps `users` and an `Identity.PasswordVerifier` holds `lookups: [<the users>]` and `hasher`, with the referrer pointing at the verifier. A test that authorizes on a declared role assigns it through `Authz.DeclaredAssignments` instead; one that only asserted the principal's roles or scopes drops that assertion. The manifests are:
- `identity`'s `declared-users` test, and its unit test;
- `auth-basic`'s test;
- `protection`'s password-throttle test;
- `http-server`'s authentication fixtures (`password-throttle`, `throttle-key-body`, `throttle-key-valid`);
- the `actor` tests of `alerting-http`, `alerting-ui`, `alert-rules-http` and `alert-rules-ui`.

The changelog fragments are `Added` and describe the break, for `identity`, `protection`, `auth`, `sql` and the core catalog.

### Release floors

`telo release floor` is run for `auth`, `identity`, `protection`, the three SQL family modules, `sql`, `sqlite` and `postgres`, and for every module that writes `normalize`.

### Documentation

- `modules/auth/docs/`: the identifier normal form (naming the `trim` set) and validity, and that identifiers equal under it are one identifier to every consumer of `Auth.PasswordVerifier`.
- `modules/identity/docs/`: the lookups, their order and the timing statement (including the window after a hasher change), the verifier, the operations, disabling or setting a password versus ending sessions (with the recipe), and the first administrator. A stored user's operations are written under the engine module's alias.
- `modules/identity-sql/docs/`: the table, its writes inside a caller's transaction, and the third-party recipe.
- `modules/protection/docs/password-throttle.md`: the budget is keyed on the digest of the normalized identifier.
- `modules/sql/docs/transactions.md`: `SqlConnection.runInNestedTransaction` and `isUniqueViolation`, and that an `Sql.Transaction` inside another joins it flat while this member rolls back on its own.
- The CEL catalog reference: `normalize`.
- `README.md` of `identity`, `auth-basic` and each new module; `docs/reference/standard-library.md` and `pages/static/reference/standard-library.md`.
- Hub descriptions for every new kind.
- The `what-you-get.md` entry **Users in your own database**.
- The authoring-agent primer.
- `modules/CLAUDE.md`'s password paragraph and its re-export rule.

## Verify

- An unknown identifier, a wrong password, a password-less user and a disabled stored user each cost exactly one hasher verification, for declared and stored users alike.
- `Alice@Example.com` and `alice@example.com` created at once from two replicas against one table: one succeeds, the other throws `ERR_IDENTITY_IDENTIFIER_EXISTS`.
- With `lookups` a declared list then a store, both holding `admin`: the declared password signs in and the stored password answers `mismatch`. Nothing throws.
- With a store whose lookup never answers, listed after a declared list holding `admin`: `admin` signs in in normal time and the store's lookup is called zero times.
- With the store stopped, an identifier no lookup declares fails with `ERR_IDENTITY_LOOKUP_UNAVAILABLE`; a cancelled login cancels the store read it waits on. The verifier's `throws:` lists `ERR_IDENTITY_LOOKUP_UNAVAILABLE` and not `ERR_IDENTITY_STORE_UNAVAILABLE`.
- An `Identity.DeclaredUsers` in an operation's `store` slot is `REFERENCE_KIND_MISMATCH`.
- A `Protection.PasswordThrottle` with a limit of 3 over an `Identity.PasswordVerifier`: wrong passwords as `ALICE`, `Alice` and `ａｌｉｃｅ` spend one budget, and a fourth attempt as `alice` with the right password answers `throttled`.
- The `auth` conformance file holds `Auth.normalizeIdentifier` and its twin to the same answers, `f(f(x)) == f(x)` on every row, with rows for fullwidth letters, `İ`, `ß`, final sigma, a decomposed `é`, a leading spacing accent, U+00A0, U+3000 and U+FEFF at the ends (stripped), and U+0085 at the ends (kept); `CreateUser` with an identifier ending in U+0085 is `ERR_INPUT_INVALID`.
- A declared identifier `Alice` fails `telo check` with `IDENTITY_IDENTIFIER_NOT_NORMALIZED`, naming `alice`, and `telo run` of the same manifest fails at creation with `ERR_IDENTITY_IDENTIFIER_NOT_NORMALIZED`. A declared subject `usr_x` passes.
- `CreateUser` with `"  "` or with an embedded U+202E is refused as `ERR_INPUT_INVALID`.
- A user created with an old hasher configuration is re-hashed on its next login, and a `SetPassword` racing that login keeps its own hash. A disabled user with an old hash and the right password answers `disabled`, and the hash is upgraded.
- With the user table readable but not writable, a user with an old hash signs in, and the warning names the cause.
- Inside an open PostgreSQL transaction: `CreateUser` with a taken identifier throws `ERR_IDENTITY_IDENTIFIER_EXISTS`, the caller catches it, and a following insert in the same transaction commits. The same holds for `UpdateUser` renaming to a taken identifier, and for a forced re-hash failure.
- Renaming a user keeps its subject; a deleted user's subject never reappears.
- A test disables a user holding a session, then runs `Session.EndAll`: the next request with the cookie is refused, and a new password login answers `disabled`.
- A test importing only `identity-sqlite`, `identity`, `sqlite` and `crypto` declares `CreateUser` under the engine's alias and signs the created user in through `Identity.PasswordVerifier`; `identity` is imported only for the verifier.
- Every manifest test of the touched modules passes, and the PostgreSQL integration test under `modules/identity-postgres/tests/integration/` passes against the container fixture.

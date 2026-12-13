---
status: draft
priority: high
depends-on: []
packages: [modules/auth-visitor, modules/auth, modules/jose, apps/authoring-agent, docs]
refinement: not-ready
---

# Visitor credentials

## Problem

A chat embedded on someone else's site, or a support widget, serves people who are not signed in, and each must still get back their own conversations. Today every such caller is the same caller: a mount with `authentication: { anonymous: allow }` serves them all with `request.principal` null, so anything keyed by the caller is one shared bucket. A `Session.Sessions` set started for a random subject would work, but it writes a session record and an index entry per visitor, and an anonymous population is unbounded. An application can hand-build a route that signs a JWT with `Jose.Sign` and accept it with `AuthBearer.Jwt`. But nothing ties the claims the route mints to what the verifier accepts, the verifier's `issuer` advertises the application as an OAuth authorization server on any mount declaring `protectedResource:`, and nothing limits how many identities one address can mint.

## Constraints

None.

## Surface

**Added**
- `auth-visitor` module (`AuthVisitor`): pseudonymous credentials for people who are not signed in.
- `AuthVisitor.Visitors`: a provider holding one set of visitor credentials, every key required: `name` (its durable identity, and the issuer of its principals; pattern `^[A-Za-z0-9_.-]{1,64}$`, the one `Jose.KeySet`'s `name` uses, so it holds no colon), `keys` (a `Jose.KeySet`), `lifetime` (a `Telo.Duration` above `0s`).
- `AuthVisitor.Issue`: an invocable that mints or renews a visitor token. Slots `visitors` and `throttle` (a `RateLimit.Guard`); inputs `throttleKey` (the throttle bucket) and `token` (string or null, sensitive); output `{ token, subject, expiresAt }`, `token` sensitive.
- `AuthVisitor.Verifier`: an `Auth.Verifier` over a `visitors` set that reads token presentations only. It publishes `challenges: []` and no `issuer`.
- Visitor principal: `kind: user`, `subject` the token's `sub`, `issuer` the set's `name`, `via` the verifier's name, `acr: https://telo.run/acr/visitor`, `amr: []`, `claims: {}`, `scopes` / `roles` / `permissions` `[]`, `org`, `sessionId` and `authenticatedAt` null.
- `AuthVisitor.isVisitor(principal)`: an exported function, true when a non-null `Auth.Principal` is a visitor's.
- `Visitor` credential scheme: visitor tokens travel as `Authorization: Visitor <token>`, read with `Http.FromAuthorization` (`schemes: [Visitor]`).
- `ERR_AUTH_VISITOR_THROTTLED` (`data.retryAfter`, seconds): `Issue` refused a fresh mint because the key's limit is spent.
- `ERR_AUTH_VISITOR_UNAVAILABLE` (no `data`, the original failure its `cause`, retryable): on `Issue` and `Verifier`, the key set or the throttle's store could not be read.
- `AUTH_VISITOR_LIFETIME_OUTLIVES_KEYS` / `ERR_AUTH_VISITOR_LIFETIME_OUTLIVES_KEYS`: a `Visitors` set's `lifetime` plus its managed key set's `cacheTtl` is longer than the key set's `rotation.retireAfter`, refused by `telo check` and at creation.
- `signToken` in `@telorun/jose`'s code exports: signs a JWS with a signing key the caller has already read, beside `verifyToken`.
- `settings()` on `@telorun/jose`'s key-set contract (`JoseKeySet`), required and recognised by `isJoseKeySet`: answers `{ rotation: { every, retireAfter } | null, cacheTtl }` with defaults applied and no I/O; a static set answers `rotation: null, cacheTtl: 0`. A key set implemented elsewhere without it is refused at a `Jose.KeySet` slot.

**Changed**
- None.

**Removed**
- None.

## Vocabulary

None. Every name is module surface (`AuthVisitor.*` kinds, a module function, codes, `@telorun/jose` code exports); the lifetime rule is an existing `x-telo-resource-rules` rule with `resolve:`, and the nullable-argument and uncovered-catch refusals come from existing function typing and `throws:` coverage.

## Impact

**Performance**: one JWS verification per visitor request against a key record cached for `cacheTtl`, so no store read on the hot path; a renewal adds one signature, a fresh mint one throttle charge. The init loop is unchanged.

**Complexity**: one module of three kinds, one function and four codes; in `jose`, `signToken` extracted with `Jose.Sign` rebuilt on it and a required `settings()` member on the key-set contract that both in-repo sets answer; five doc pages.

## Solution

A `Visitors` set is the one place the visitor credential is declared. `Issue` and `Verifier` both reference it, so the issuer, keys and lifetime the minting side uses are the ones the accepting side checks, and neither restates them. A visitor token is a JWT signed with the set's current key, with `iss` set to the set's `name`, a random 128-bit `sub`, `iat`, `exp` at `lifetime` and no `aud`, so it is accepted on every mount of the application that lists the set's verifier. The name pattern admits no colon, so it never equals an `https://` issuer, and an `AuthBearer.Jwt` over the same key set refuses a visitor token. Two sets with one `name` over one key set are one set: each accepts the other's tokens, so `visitors.md` says a second set takes its own `name`.

**Keys.** `Issue` and `Verifier` accept every algorithm a `Jose.KeySet` can sign with (ES256, RS256, EdDSA, HS256, never `none`), and `jose`'s key lookup already refuses a header algorithm the key its `kid` selects does not hold, so a set whose `algorithm` changed at a rotation still verifies the tokens it signed before, with no change to `verifyToken`. The key set rotates when the application dispatches `Jose.Rotate`, usually on a schedule. A replaced key keeps verifying for `rotation.retireAfter`, and a replica holding a stale key record may sign with the replaced key for up to `cacheTtl` after a rotation. A `Visitors` set whose `lifetime + cacheTtl` exceeds `retireAfter` is therefore refused (`AUTH_VISITOR_LIFETIME_OUTLIVES_KEYS` at check, through a resource rule resolving `/keys` that applies to a managed set only and takes `cacheTtl` as 30s when omitted; `ERR_AUTH_VISITOR_LIFETIME_OUTLIVES_KEYS` at creation, against the key set's `settings()`, which also covers values computed from `variables:`, a kind extending `Jose.KeySet` with `base:` and a key set implemented elsewhere), because otherwise every visitor whose token outlives its key becomes a new person. A static key set never retires a key (`settings().rotation` is null) and is not judged; one holding no private key raises `ERR_AUTH_VISITOR_UNAVAILABLE` at the first mint, jose's message its `cause`. Signing goes through `jose`'s own `signToken`, which `Jose.Sign` is rebuilt on, so `jose` keeps one JWS signer.

**Issuing.** `Issue` is transport-neutral. The application declares the issuing route itself, with `authentication: { anonymous: allow }` and no verifier, and passes the stored token from the request body as `token`. `Issue` checks the token itself against its set, by the same verification the `Verifier` runs:
- a valid token of this set is renewed with the **same** subject and a later `expiresAt`, and charges nothing;
- an absent, forged, expired, other-set or retired-key token gets a fresh subject: `Issue` reads the signing key, then charges `throttle` under `throttleKey`, then signs; a spent throttle raises `ERR_AUTH_VISITOR_THROTTLED` and nothing is signed;
- a key set or a throttle store that cannot be read raises `ERR_AUTH_VISITOR_UNAVAILABLE`, never falling back to a fresh mint or to an uncharged one; a cancellation or a durable suspension passes through unchanged. A key-set outage never spends throttle budget, and a renewal keeps working while the throttle's store is down.

The throttle bounds how fast one key mints new identities, which is what makes a per-visitor quota downstream meaningful; it does not bound renewals. The route passes `request.ip` as `throttleKey`, so behind a proxy the server sets `trustProxy`, or every visitor shares the proxy's bucket; `issuing.md` says that an office or carrier NAT shares one key, so the limit is sized for the busiest shared address. The slot takes a `RateLimit.Guard` rather than the `RateLimit.Budget` the transport's `authentication.throttle` takes, because only after judging the token does `Issue` know whether the call is charged at all. With several replicas the throttle's `Cache.Store` is shared; a store `fallback` makes the limit per replica for the length of an outage. The client renews before `expiresAt`; after expiry the visitor gets a new subject. A signed-in user calling the issuing route gets a visitor token like anyone else, since no verifier runs there.

**Accepting.** `Verifier` accepts a valid token as the visitor principal, every member set as Surface lists: the token's other claims are never read, so a token carrying an `acr` claim of its own still reads the visitor `acr`, and `authenticatedAt` is null because renewing a token authenticates nobody. A forged, expired or wrongly issued token is a refusal; an unreadable key set raises `ERR_AUTH_VISITOR_UNAVAILABLE`, which an HTTP mount answers 503 as for every verifier. The verifier declares no `issuer`, because the application is not an OAuth authorization server, so a mount's protected-resource metadata never lists one for it. The source's `Visitor` scheme is not `Bearer`, so the host's `Bearer` entry never takes a visitor token.

**Where the visitor verifier is listed.** A visitor is a person, so it is `kind: user`; that it is weakly identified is assurance, so its `acr` is `https://telo.run/acr/visitor`, an absolute URI in a namespace Telo owns, as OpenID Connect asks of a defined `acr` value. `Issue` and `Verifier` stamp it themselves. The visitor verifier goes only on a mount whose routes all serve visitors, or in one route's `authentication:` override on a host mount. The host mount lists only the host verifier, so a route nobody thought about answers a visitor 401. A rule that needs a signed-in person inside a visitor-facing route reads `!AuthVisitor.isVisitor(request.principal)` where the principal cannot be null, and `principal != null && !AuthVisitor.isVisitor(principal)` in a policy or under `anonymous: allow`; the function's parameter is non-null, so an unguarded nullable principal is refused by `telo check`, as is a misspelt name. An audit mapping that records `kind == 'user'` as a user records a visitor as a user, which it is.

**Claiming.** Moving a visitor's data to a user at sign-in is the application's own job and needs no kind: on a host-authenticated route, the application invokes the visitor `Verifier` as a step with the visitor token from the request body, and re-keys its own rows from the returned `subject`. A refused token, expired before sign-in, has nothing to claim, and the route answers so. A claimed token stays valid until it expires, so on a shared device a second person signing in could claim what the first did as a visitor afterwards; the widget therefore deletes its stored token after a successful claim and asks for a fresh one when it next needs it.

**Embedding.** A widget on another origin sends `Authorization`, so the server's `cors` lists the widget's origins, `authorization` in `allowedHeaders` and `retry-after` in `exposedHeaders`, so the widget can back off after a 429 or 503. The widget keeps its token in its own storage, which a browser partitions per embedding site; a visitor on two host sites is two visitors.

## Decisions

- **Stateless tokens, not sessions.** A visitor costs no store write. Rejected: `Session.Sessions` started for a random subject, whose storage grows with every anonymous caller. Accepted: a visitor token cannot be revoked or listed before it expires, and since renewal keeps the subject, a token renewed before each expiry keeps its identity indefinitely.
- **A module, not the stateless-session recipe.** The `Jose.Sign`-into-a-cookie recipe stays right for a signed-in user's stateless session, whose login route already authenticated the caller. A visitor's minting route is open to everyone, so it needs a throttle charged only on a fresh mint and a renewal judged by the route itself, which a recipe cannot express.
- **One set declaration that both halves reference.** Rejected: an application-composed `Jose.Sign` route, where the minted claims and the verifier's checks can drift and nothing catches it.
- **`kind: user` with a visitor `acr`, not a new `kind` or a flag.** `kind` answers person or service, and a visitor is a person; assurance is `acr`'s axis. Reading `kind == 'user'` or `principal != null` as "signed in" is the same mistake either way, and where the verifier is listed is what closes it. Rejected: a `kind: visitor`, which puts assurance into the person/service axis of the closed `Auth.Principal` contract and breaks every exhaustive `kind` mapping (audit mappings would record a visitor as the system); a flag, which would be a second spelling of what `acr` says; a check-time warning on policies reading `principal.kind`, a heuristic over CEL text that misses the same mistake spelt `principal != null`.
- **A Telo-owned `acr` URI behind `isVisitor`.** Rejected: OpenID Connect's `"0"`, which identity providers emit for signed-in users (an SSO session reuse), so a real user would read as a visitor; comparing the issuer or `via`, which makes the check per-deployment text that every added set or a rename breaks; and the URI written as a literal in each rule, where a typo silently admits every visitor.
- **A fixed principal, not the token's claims.** `claims` is `{}` and `authenticatedAt` null: `Issue` writes only `iss`, `sub`, `iat` and `exp`, so raw claims would only forward what another signer over the same keys added, and `authenticatedAt` means when a person authenticated, which a renewal is not.
- **`Authorization: Visitor <token>`, not a custom header.** Shared caches and log pipelines treat `Authorization` as private and a custom header as not, so a custom header can leak one visitor's responses to another. A scheme of its own, not `Bearer`, keeps the host's `Bearer` entry from taking the token and keeps it out of protected-resource metadata. No request needs both a visitor and a host credential in headers, since claiming reads the visitor token from the body.
- **`Issue` judges the presented token itself.** A token judged by the access check before the route runs cannot be recovered from by that route: an expired one would answer 401 on the very call meant to replace it. Rejected: a `principal` input from a verifier on the issuing route, with a client rule to discard the token on 401.
- **No `issuer` published, and the issuer is the set's `name`.** That key means an authorization server clients would try to discover; a `urn:` or invented scheme would claim a namespace nobody registered.
- **The throttle is a required slot, charged only by a fresh mint.** An issuer anyone can call without a limit mints unbounded identities, and only `Issue` knows, after checking the token, whether a call creates one; charging renewals locks new visitors out behind a shared address. Rejected: a mount guard, which cannot tell a mint from a renewal.
- **One code for an outage, failing closed.** A caller has one answer to a key-set and a throttle-store failure, "try later"; which one failed is the `cause`'s. Rejected: passing `jose`'s codes through, which ties every issuing route's `catches:` to `jose`'s vocabulary, while `RateLimit.Guard` has no code to pass; and a fail-open throttle, which mints unbounded identities during an outage.
- **Signing lives in `jose`.** Building a JWS is `jose`'s concept. Rejected: `Issue` dispatching a hidden `Jose.Sign` instance, which the analyzer never sees; and a template body over `Jose.Sign` / `Jose.Verify`, which writes the verification policy twice.
- **`lifetime + cacheTtl` beyond `retireAfter` is refused.** Both values are declared, and the failure is silent re-identification of every visitor at every rotation; `cacheTtl` is in the sum because a stale replica signs with the replaced key for up to that long, as `jose`'s own key-set guide says. Rejected: deriving one from the other, since one key set serves many signers with their own lifetimes; comparing `lifetime` alone, which passes a configuration `jose`'s guide calls too short.
- **`settings()` is a required key-set member.** The check-time rule sees only literals, so values from `variables:`, a `base:` child of `Jose.KeySet` and a set from another repository are judged at creation or not at all. Rejected: an optional member, under which a set that forgets it is silently unjudged; dropping the creation-time half, which leaves exactly those cases unguarded. A static set answers the member with `rotation: null`, so "never retires" stays distinct from "did not say".
- **Renewal keeps the subject.** Otherwise every renewal orphans the visitor's data.

Bookkeeping:
- `modules/auth-visitor/docs/`: `visitors.md` (the token, keys and rotation, the `lifetime + cacheTtl` rule), `issuing.md` (renewal before expiry, what the throttle bounds, shared addresses, its shared store and `trustProxy`, both codes), `verifier.md` (the principal's every member, the two layouts for listing the verifier, audit mappings), `claiming.md`, `embedding.md` (CORS, storage partitioning); README.
- `auth`'s `principal.md` states the general rule, naming no module's value: `acr` is the assurance the accepting verifier vouches for, a verifier whose credential is weaker than a sign-in states that with an absolute URI it owns, and "no principal" still means null. `verifier.md` in `auth-visitor` defines the URI and both forms of the `isVisitor` check.
- `jose`: `signToken` in its code exports and docs; `settings()` on `JoseKeySet` and in `isJoseKeySet`, answered by the managed and static sets and documented in the normative key-set contract, with a fragment stating the break for key sets implemented elsewhere; `Jose.Sign` rebuilt on `signToken` with its output unchanged.
- Tests in `modules/auth-visitor/tests/*.yaml`, fixtures in `__fixtures__/`, the rule pinned refused at check and at creation.
- `modules/CLAUDE.md` gains a visitors paragraph beside sessions; the primer; a ledger entry under Standard library, "Visitors without sign-in"; the hub description naming "anonymous" and "guest".
- `telo release add` fragments for `auth-visitor`, `auth` and `jose`; module `license: MIT` and `LICENSE`; `telo release floor`.

## Verify

- Two first calls to the issuing route get different subjects. Renewing with a valid visitor token keeps its subject, moves `expiresAt` and leaves the throttle's remaining count unchanged.
- Renewing across a rotation, with the old key not yet retired, keeps the subject; so does renewing after the set's `algorithm` changed from ES256 to EdDSA and the set rotated.
- An expired, forged or other-set token on the issuing route gets a new subject; a token whose header names HS256 against an ES256 set is a new subject at `Issue` and a refusal at `Verifier`.
- With the key set's store failing, `Issue` raises `ERR_AUTH_VISITOR_UNAVAILABLE` with `cause.code` `ERR_JOSE_KEYSET_UNAVAILABLE`, returns no token and leaves the throttle's count unchanged. With the throttle's store failing and no `fallback`, a fresh mint raises `ERR_AUTH_VISITOR_UNAVAILABLE`, while a renewal succeeds with the same subject.
- `telo check` of the issuing route with only the throttle catch reports `UNCOVERED_THROW_CODE` for `ERR_AUTH_VISITOR_UNAVAILABLE`; with both catches it reports nothing.
- A host user calling the issuing route gets a visitor token, with no refusal.
- On the support mount, listing the host verifier from `Authorization` `[Bearer]` then the visitor verifier from `Authorization` `[Visitor]`:
  - `Authorization: Visitor <t>` reads a principal that `Assert.Equals` the whole visitor principal Surface lists, from a token minted with an `acr` claim of its own;
  - `Authorization: Bearer <t>` reads the host user;
  - a tampered visitor token is 401 and never reaches the host verifier.
- On the host mount, a visitor-only request is 401; a route overriding `verifiers` with both admits it.
- On `/support`, a host token carrying `acr: "0"` and one with `acr` null both read `signedIn: true`; a visitor reads `signedIn: false`. An `Authz.CelPolicy` rule `principal != null && !AuthVisitor.isVisitor(principal)` admits both host users and refuses a visitor and an anonymous caller.
- `telo check` refuses `AuthVisitor.isVisitor(principal)` over an unguarded nullable principal, and a misspelt function name.
- No file under `modules/auth/` names the visitor `acr` value.
- A token from another `Visitors` set (another `name`) over the same keys is refused, and an `AuthBearer.Jwt` with an `https://` issuer over the visitor key set refuses a visitor token.
- The After application passes `telo check` with no diagnostics: `request.principal` is non-null on the `/support` and `/account` routes.
- A mount declaring `protectedResource:` and listing the visitor verifier serves a document naming no authorization server and no bearer method for it.
- Past the throttle's limit for one `throttleKey`, a fresh mint raises `ERR_AUTH_VISITOR_THROTTLED` and signs nothing.
- At `telo check` and, with the values computed from `variables:`, at creation: `lifetime: 720h` beside a managed set's `retireAfter: 720h` is refused; beside `720h30s` with `cacheTtl` omitted it passes; with `cacheTtl: 0s` beside `720h` it passes; beside `24h` it is refused; a static set is not judged.
- A static set's `settings()` answers `rotation: null, cacheTtl: 0`; an object with `signingKey`, `rotate`, `verificationKeys` and `publicKeys` but no `settings` is refused at a `keys` slot.
- A static key set holding only public keys: the first fresh mint raises `ERR_AUTH_VISITOR_UNAVAILABLE` with `cause.code` `ERR_JOSE_KEYSET_UNAVAILABLE`.
- A cancellation during `Issue`'s throttle charge surfaces as the cancellation, not `ERR_AUTH_VISITOR_UNAVAILABLE`.
- A cross-origin preflight from a listed widget origin carrying `authorization` is allowed, and a cross-origin 429 exposes `Retry-After`.
- Claiming: the claim route re-keys a visitor's rows to the signed-in user; an expired visitor token answers `claimed: false` and changes nothing.
- `jose`'s sign/verify tests pass unchanged with `Jose.Sign` running on `signToken`.

## Example

Before, an application wires the credential by hand, writing the issuer twice, minting with no limit and advertising itself as an authorization server:

```yaml
kind: Telo.Application
metadata: { name: SupportDesk, version: 1.0.0 }
imports:
  Http: oci://ghcr.io/telorun/http-server@0.49.0
  AuthBearer: oci://ghcr.io/telorun/auth-bearer@0.5.0
  Jose: oci://ghcr.io/telorun/jose@0.3.4
  KvStoreRedis: oci://ghcr.io/telorun/kv-store-redis@0.9.6
variables:
  redisUrl: { env: REDIS_URL, type: string, default: "redis://127.0.0.1:6379" }
secrets:
  keyWrap: { env: VISITOR_KEY_WRAP, type: string, minLength: 16 }
ports:
  http: { env: PORT, protocol: tcp, default: 8080 }
targets:
  - !ref server
---
kind: Jose.KeySet
metadata: { name: visitorKeys }
store: { kind: KvStoreRedis.Store, url: !cel "variables.redisUrl" }
name: visitors
wrapKey: !cel "secrets.keyWrap"
rotation: { every: 168h, retireAfter: 744h }
---
kind: AuthBearer.Jwt
metadata: { name: visitorTokens }
keys: !ref visitorKeys
issuer: https://support.acme.test
algorithms: [ES256]
---
kind: Http.Api
metadata: { name: visitorApi }
routes:
  - request: { path: /visitor, method: POST }
    handler: { kind: Jose.Sign, keys: !ref visitorKeys, issuer: https://support.acme.test, expiresIn: 720h }
    inputs: { subject: !cel "uuidv4()" }
    returns:
      - { status: 200, content: { application/json: { body: !cel "result" } } }
---
kind: Http.Api
metadata: { name: supportApi }
routes:
  - request: { path: /whoami, method: GET }
    returns:
      - { status: 200, content: { application/json: { body: { subject: !cel "request.principal.subject" } } } }
---
kind: Http.Server
metadata: { name: server }
listen: { port: !cel "ports.http" }
mounts:
  - path: /issue
    mount: !ref visitorApi
    authentication: { anonymous: allow }
  - path: /support
    mount: !ref supportApi
    authentication:
      verifiers:
        - { verifier: !ref visitorTokens, from: { kind: Http.FromAuthorization, schemes: [Bearer] } }
```

After:

```yaml
kind: Telo.Application
metadata: { name: SupportDesk, version: 1.0.0 }
imports:
  Http: oci://ghcr.io/telorun/http-server@0.49.0
  AuthBearer: oci://ghcr.io/telorun/auth-bearer@0.5.0
  AuthVisitor: oci://ghcr.io/telorun/auth-visitor@0.1.0
  Authz: oci://ghcr.io/telorun/authz@0.3.1
  Jose: oci://ghcr.io/telorun/jose@0.4.0
  RateLimit: oci://ghcr.io/telorun/rate-limit@0.15.2
  CacheRedis: oci://ghcr.io/telorun/cache-redis@0.14.2
  KvStoreRedis: oci://ghcr.io/telorun/kv-store-redis@0.9.6
  Scheduler: oci://ghcr.io/telorun/scheduler@0.12.5
  Sql: oci://ghcr.io/telorun/sql@0.32.0
  SQLite: oci://ghcr.io/telorun/sqlite@0.17.0
variables:
  redisUrl: { env: REDIS_URL, type: string, default: "redis://127.0.0.1:6379" }
  widgetOrigins: { env: WIDGET_ORIGINS, type: array, items: { type: string }, default: ["https://shop.example.org"] }
  dbFile: { env: DB_FILE, type: string, x-telo-type: { name: Telo.HostPath, entry: file }, default: support.db }
secrets:
  keyWrap: { env: VISITOR_KEY_WRAP, type: string, minLength: 16 }
ports:
  http: { env: PORT, protocol: tcp, default: 8080 }
targets:
  - !ref migrate
  - !ref rotation
  - !ref server
---
kind: SQLite.Connection
metadata: { name: db }
file: !cel "variables.dbFile"
---
kind: SQLite.Schema
metadata: { name: migrate }
connection: !ref db
tables:
  - kind: SQLite.Table
    table: conversations
    columns:
      id: { type: integer, primaryKey: true, identity: always }
      owner: { type: text, nullable: false }
      topic: { type: text, nullable: false }
---
kind: Jose.KeySet
metadata: { name: visitorKeys }
store: { kind: KvStoreRedis.Store, url: !cel "variables.redisUrl" }
name: visitors
wrapKey: !cel "secrets.keyWrap"
rotation: { every: 168h, retireAfter: 744h }
---
kind: Scheduler.Cron
metadata: { name: rotation }
cron: "0 3 * * *"
invoke: { kind: Jose.Rotate, keys: !ref visitorKeys }
---
kind: AuthVisitor.Visitors
metadata: { name: visitors }
name: support
keys: !ref visitorKeys
lifetime: 720h
---
kind: AuthVisitor.Verifier
metadata: { name: visitorVerifier }
visitors: !ref visitors
---
kind: AuthBearer.Jwt
metadata: { name: hostTokens }
keys: { kind: Jose.RemoteKeySet, url: https://login.acme.test/.well-known/jwks.json }
issuer: https://login.acme.test
algorithms: [ES256]
audience: https://support.acme.test/
---
kind: Http.Api
metadata: { name: visitorApi }
routes:
  - request:
      path: /visitor
      method: POST
      schema: { body: { type: object, additionalProperties: false, properties: { token: { type: [string, "null"] } } } }
    handler:
      kind: AuthVisitor.Issue
      visitors: !ref visitors
      throttle:
        kind: RateLimit.Guard
        store: { kind: CacheRedis.Store, url: !cel "variables.redisUrl" }
        limit: 20
        window: 1h
    inputs:
      throttleKey: !cel "request.ip"
      token: !cel "has(request.body.token) ? request.body.token : null"
    returns:
      - { status: 200, content: { application/json: { body: !cel "result" } } }
    catches:
      - when: !cel "error.code == 'ERR_AUTH_VISITOR_THROTTLED'"
        status: 429
        headers: { Retry-After: !cel "string(error.data.retryAfter)" }
        content: { application/json: { body: { code: !cel "error.code" } } }
      - when: !cel "error.code == 'ERR_AUTH_VISITOR_UNAVAILABLE'"
        status: 503
        headers: { Retry-After: "5" }
        content: { application/json: { body: { code: !cel "error.code" } } }
---
kind: Http.Api
metadata: { name: supportApi }
routes:
  - request:
      path: /conversations
      method: POST
      schema: { body: { type: object, additionalProperties: false, required: [topic], properties: { topic: { type: string, minLength: 1 } } } }
    handler: { kind: Sql.Query, connection: !ref db }
    inputs:
      sql: "INSERT INTO conversations (owner, topic) VALUES (?, ?) RETURNING id, topic"
      bindings: [!cel "request.principal.subject", !cel "request.body.topic"]
    returns:
      - { status: 201, content: { application/json: { body: !cel "result.rows[0]" } } }
  - request: { path: /conversations, method: GET }
    handler: { kind: Sql.Query, connection: !ref db }
    inputs:
      sql: "SELECT id, topic FROM conversations WHERE owner = ? ORDER BY id"
      bindings: [!cel "request.principal.subject"]
    returns:
      - status: 200
        content:
          application/json:
            body: { conversations: !cel "result.rows", signedIn: !cel "!AuthVisitor.isVisitor(request.principal)" }
  - request: { path: /conversations/{id}/export, method: GET }
    authorization:
      policy:
        kind: Authz.CelPolicy
        rules:
          - { when: !cel "principal != null && !AuthVisitor.isVisitor(principal)", allow: true }
          - { when: !cel "true", allow: false, reason: sign in to export a conversation }
      inputs: { action: export }
    returns:
      - { status: 200, content: { application/json: { body: { conversation: !cel "request.params.id" } } } }
---
kind: Http.Api
metadata: { name: accountApi }
routes:
  - request: { path: /billing, method: GET }
    returns:
      - { status: 200, content: { application/json: { body: { owner: !cel "request.principal.subject" } } } }
  - request: { path: /articles, method: GET }
    authentication:
      verifiers:
        - { verifier: !ref hostTokens, from: { kind: Http.FromAuthorization, schemes: [Bearer] } }
        - { verifier: !ref visitorVerifier, from: { kind: Http.FromAuthorization, schemes: [Visitor] } }
    returns:
      - { status: 200, content: { application/json: { body: { reader: !cel "request.principal.subject" } } } }
  - request:
      path: /claim
      method: POST
      schema: { body: { type: object, additionalProperties: false, required: [visitorToken], properties: { visitorToken: { type: string } } } }
    handler:
      kind: Telo.Sequence
      inputType:
        kind: Telo.JsonSchema
        schema:
          type: object
          required: [visitorToken, user]
          properties: { visitorToken: { type: string, x-telo-sensitive: true }, user: { type: string } }
      steps:
        - name: visitor
          invoke: !ref visitorVerifier
          inputs:
            presentation: { type: token, token: !cel "inputs.visitorToken", scheme: Visitor }
            confirmation: {}
            resource: null
        - name: move
          if: !cel "has(steps.visitor.result.principal)"
          then:
            - name: rekey
              invoke: { kind: Sql.Command, connection: !ref db }
              inputs:
                sql: "UPDATE conversations SET owner = ? WHERE owner = ?"
                bindings: [!cel "inputs.user", !cel "steps.visitor.result.principal.subject"]
      outputs:
        claimed: !cel "has(steps.visitor.result.principal)"
    inputs:
      visitorToken: !cel "request.body.visitorToken"
      user: !cel "request.principal.subject"
    returns:
      - { status: 200, content: { application/json: { body: { claimed: !cel "result.claimed" } } } }
    catches:
      - when: !cel "error.code == 'ERR_AUTH_VISITOR_UNAVAILABLE'"
        status: 503
        content: { application/json: { body: { code: !cel "error.code" } } }
---
kind: Http.Server
metadata: { name: server }
listen: { port: !cel "ports.http" }
trustProxy: 1
cors:
  origin: !cel "variables.widgetOrigins"
  methods: [GET, POST]
  allowedHeaders: [authorization, content-type]
  exposedHeaders: [retry-after]
mounts:
  - path: /issue
    mount: !ref visitorApi
    authentication: { anonymous: allow }
  - path: /support
    mount: !ref supportApi
    authentication:
      verifiers:
        - { verifier: !ref hostTokens, from: { kind: Http.FromAuthorization, schemes: [Bearer] } }
        - { verifier: !ref visitorVerifier, from: { kind: Http.FromAuthorization, schemes: [Visitor] } }
  - path: /account
    mount: !ref accountApi
    authentication:
      verifiers:
        - { verifier: !ref hostTokens, from: { kind: Http.FromAuthorization, schemes: [Bearer] } }
```

A `Visitors` set whose lifetime outlives its keys is refused before the app runs. With the After application's key set changed to `rotation: { every: 168h, retireAfter: 720h }`:

```console
$ telo check ./telo.yaml
error AUTH_VISITOR_LIFETIME_OUTLIVES_KEYS at AuthVisitor.Visitors/visitors lifetime
  lifetime 720h plus cacheTtl 30s of key set visitorKeys is longer than its retireAfter 720h: a token signed just after a rotation would outlive the key that signed it, and its visitor would become a new one at renewal. Raise rotation.retireAfter to at least 720h30s, or shorten lifetime.
```

The same values read from variables (`retireAfter: !cel "variables.retireAfter"`, `RETIRE_AFTER=24h`) pass `telo check` and are refused at creation:

```console
$ RETIRE_AFTER=24h telo run ./telo.yaml
error ERR_AUTH_VISITOR_LIFETIME_OUTLIVES_KEYS at AuthVisitor.Visitors/visitors
  lifetime 720h plus cacheTtl 30s of key set visitorKeys is longer than its retireAfter 24h: a token signed just after a rotation would outlive the key that signed it, and its visitor would become a new one at renewal. Raise rotation.retireAfter to at least 720h30s, or shorten lifetime.
```

An issuing route that catches only the throttle code, and a visitor check over a nullable principal, are refused by `telo check`. In the After application, delete the `/visitor` route's second `catches` entry (the `ERR_AUTH_VISITOR_UNAVAILABLE` one) and change that route's `returns` body to `{ visitor: !cel "result", signedIn: !cel "!AuthVisitor.isVisitor(request.principal)" }` — the `/issue` mount allows anonymous callers, so `request.principal` may be null there:

```console
$ telo check ./telo.yaml
error UNCOVERED_THROW_CODE at Http.Api/visitorApi routes[0].catches
  AuthVisitor.Issue can throw ERR_AUTH_VISITOR_UNAVAILABLE, which no catch covers.
error FUNCTION_ARGUMENT_MISMATCH at Http.Api/visitorApi routes[0].returns[0].content.application/json.body.signedIn
  AuthVisitor.isVisitor takes a non-null Auth.Principal; request.principal may be null here. Guard it with request.principal != null.
```

A key set implemented in another module that does not answer `settings()` is no `Jose.KeySet` any more; with the After application's `visitorKeys` replaced by such a set (`kind: AcmeKeys.Vault`, extending `Jose.KeySet`), boot refuses it at the slot:

```console
$ telo run ./telo.yaml
error ERR_REF_UNRESOLVED at AuthVisitor.Visitors/visitors keys
  AuthVisitor.Visitors/visitors: 'keys' does not reference a Jose.KeySet: AcmeKeys.Vault/visitorKeys does not implement settings().
```

A static key set holding only public keys (`keys: { kind: Jose.KeySet, keys: [{ kty: EC, crv: P-256, x: "f83OJ3D2xF1Bg8vub9tLe1gHMzV76e8Tus9uPHvRVEU", y: "x_FEzRu9m36HLN_tue659LNpXW6pCyStikYjKIWI5a0", kid: k1, alg: ES256 }] }` in place of `!ref visitorKeys`) passes `telo check` and boots; the first fresh mint answers through the route's `ERR_AUTH_VISITOR_UNAVAILABLE` catch, and the log names the cause:

```console
$ curl -s -i -X POST localhost:8080/issue/visitor -H 'content-type: application/json' -d '{"token":null}'
HTTP/1.1 503 Service Unavailable
Retry-After: 5
content-type: application/json

{"code":"ERR_AUTH_VISITOR_UNAVAILABLE"}
```

```console
error AuthVisitor.Issue failed: ERR_AUTH_VISITOR_UNAVAILABLE: the visitor key set could not be read
  cause: ERR_JOSE_KEYSET_UNAVAILABLE: the static key set holds no private key to sign with
```

On the wire (`$V` holds the token the first call returned, `$E` an expired visitor token, `$H` a host user's access token):

```console
$ curl -s -X POST localhost:8080/issue/visitor -H 'content-type: application/json' -d '{"token":null}'
{"token":"eyJhbGciOiJFUzI1NiIsImtpZCI6Ims3In0.eyJpc3MiOiJzdXBwb3J0Iiwic3ViIjoiOGYzYzJhMWU5YjRkNDc2MGE1ZTFjMmQzYjRhNTk2ODciLCJpYXQiOjE3OTUyNTUyMDAsImV4cCI6MTc5Nzg0NzIwMH0.Jx0H6AbyFyBskWbh-412etIpjBickWOu2O5Uc0ao-KKaKJLh7WkNHvfNsCJsgvsm0h2qtK3FxGG3Y9N_oZV3iA","subject":"8f3c2a1e9b4d4760a5e1c2d3b4a59687","expiresAt":"2026-12-21T10:00:00Z"}

$ curl -s -X POST localhost:8080/issue/visitor -H 'content-type: application/json' -d "{\"token\":\"$V\"}"
{"token":"eyJhbGciOiJFUzI1NiIsImtpZCI6Ims3In0.eyJpc3MiOiJzdXBwb3J0Iiwic3ViIjoiOGYzYzJhMWU5YjRkNDc2MGE1ZTFjMmQzYjRhNTk2ODciLCJpYXQiOjE3OTUzMzgwMDAsImV4cCI6MTc5NzkzMDAwMH0.meQ1fh8yycnlkYijV6baP7mqlwB0DPTZiOxu4RzLgE-bCaWGG3lf37fPfHtZMH2JKlXS-ZNY7ouqf6FWJcCcEQ","subject":"8f3c2a1e9b4d4760a5e1c2d3b4a59687","expiresAt":"2026-12-22T09:00:00Z"}

$ curl -s -X POST localhost:8080/issue/visitor -H 'content-type: application/json' -d "{\"token\":\"$E\"}"
{"token":"eyJhbGciOiJFUzI1NiIsImtpZCI6Ims3In0.eyJpc3MiOiJzdXBwb3J0Iiwic3ViIjoiMmQ5MWU0YjdjMzBhNDFmOGE2YjVlMGMxZDJmMzQ1NjciLCJpYXQiOjE3OTUzMzgwNjAsImV4cCI6MTc5NzkzMDA2MH0.p1v6cQzr0xYb2mI7tHq8KXwUe3sZ9oLdNfJgRAyBhCkE4uWTVaD5nGjP7lMx0SQiOtF2rYk9e8HcuvB3z6aw1A","subject":"2d91e4b7c30a41f8a6b5e0c1d2f34567","expiresAt":"2026-12-22T09:01:00Z"}

$ curl -s -X POST localhost:8080/support/conversations -H "authorization: Visitor $V" -H 'content-type: application/json' -d '{"topic":"Where is my order?"}'
{"id":1,"topic":"Where is my order?"}

$ curl -s localhost:8080/support/conversations -H "authorization: Visitor $V"
{"conversations":[{"id":1,"topic":"Where is my order?"}],"signedIn":false}

$ curl -s -o /dev/null -w '%{http_code}\n' localhost:8080/support/conversations -H "authorization: Visitor ${V}x"
401

$ curl -s -o /dev/null -w '%{http_code}\n' localhost:8080/account/billing -H "authorization: Visitor $V"
401

$ curl -s localhost:8080/account/articles -H "authorization: Visitor $V"
{"reader":"8f3c2a1e9b4d4760a5e1c2d3b4a59687"}

$ curl -s -o /dev/null -w '%{http_code}\n' localhost:8080/support/conversations/1/export -H "authorization: Visitor $V"
403

$ curl -s localhost:8080/support/conversations/1/export -H "authorization: Bearer $H"
{"conversation":"1"}

$ curl -s -X POST localhost:8080/account/claim -H "authorization: Bearer $H" -H 'content-type: application/json' -d "{\"visitorToken\":\"$V\"}"
{"claimed":true}

$ curl -s localhost:8080/support/conversations -H "authorization: Bearer $H"
{"conversations":[{"id":1,"topic":"Where is my order?"}],"signedIn":true}

$ curl -s -X POST localhost:8080/account/claim -H "authorization: Bearer $H" -H 'content-type: application/json' -d "{\"visitorToken\":\"$E\"}"
{"claimed":false}

$ curl -s -i -X POST localhost:8080/issue/visitor -H 'content-type: application/json' -d '{"token":null}'
HTTP/1.1 429 Too Many Requests
Retry-After: 1260
content-type: application/json

{"code":"ERR_AUTH_VISITOR_THROTTLED"}

$ # with Redis down
$ curl -s -i -X POST localhost:8080/issue/visitor -H 'content-type: application/json' -d '{"token":null}'
HTTP/1.1 503 Service Unavailable
Retry-After: 5
content-type: application/json

{"code":"ERR_AUTH_VISITOR_UNAVAILABLE"}
```

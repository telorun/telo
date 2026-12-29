---
status: done
priority: high
depends-on: []
packages: [modules/visitor-token, modules/auth, modules/jose, docs]
refinement: ready
---

# Visitor credentials

## Problem

A chat embedded on someone else's site, or a support widget, serves people who are not signed in, and each must still get back their own conversations. Today every such caller is the same caller: a mount with `authentication: { anonymous: allow }` serves them all with `request.principal` null, so anything keyed by the caller is one shared bucket. A `Session.Sessions` set started for a random subject would work, but it writes a session record and an index entry per visitor, and an anonymous population is unbounded. An application can hand-build a route that signs a JWT with `Jose.Sign` and accept it with `AuthBearer.Jwt`. But nothing ties the claims the route mints to what the verifier accepts, the verifier's `issuer` advertises the application as an OAuth authorization server on any mount declaring `protectedResource:`, and nothing limits how many identities one address can mint.

## Constraints

None.

## Surface

**Added**
- `visitor-token` module (`VisitorToken`): pseudonymous credentials for people who are not signed in.
- `VisitorToken.Verifier`: an `Auth.Verifier` that accepts visitor tokens and reads token presentations only. Both keys required: `name` (the credential's durable identity, and the issuer of its principals; pattern `^[A-Za-z0-9_.-]{1,64}$`, so it holds no colon) and `keys` (a `Jose.Keys`: the signing set itself, or a `Jose.RemoteKeySet` where another application issues). It publishes `challenges: []` and no `issuer`.
- `VisitorToken.Issue`: an operation that mints or renews a token its `verifier` accepts. All keys required: `verifier` (an `VisitorToken.Verifier` whose `keys` are a `Jose.KeySet`), `budget` (a `RateLimit.Budget`) and `expiresIn` (a `Telo.Duration` above `0s`). Inputs `budgetKey` (the budget's bucket) and `token` (string or null, sensitive); output `{ token, subject, expiresAt }`, `token` sensitive.
- Visitor principal: `kind: user`, `subject` the token's `sub`, `issuer` the verifier's `name`, `via` the verifier's resource name, `acr: https://telo.run/acr/visitor`, `amr: []`, `claims: {}`, `scopes` / `roles` / `permissions` `[]`, `org`, `sessionId` and `authenticatedAt` null.
- `VisitorToken.isVisitor(principal)`: an exported function, true when a non-null `Auth.Principal` is a visitor's.
- `Visitor` credential scheme: visitor tokens travel as `Authorization: Visitor <token>`, read with `Http.FromAuthorization` (`schemes: [Visitor]`).
- `ERR_VISITOR_TOKEN_THROTTLED` (`data.retryAfter`, the budget's whole window in seconds): `Issue` refused a fresh mint because the key's budget is spent.
- `ERR_VISITOR_TOKEN_UNAVAILABLE` (no `data`; the message names what failed and why, the original failure its `cause`): on `Issue` and `Verifier`, the keys or the budget's store could not be read. Repeating the call is safe.
- `VISITOR_TOKEN_OUTLIVES_KEY` / `ERR_VISITOR_TOKEN_OUTLIVES_KEY`: `Issue`'s `expiresIn` plus its managed key set's `cacheTtl` is longer than the key set's `rotation.retireAfter`, refused by `telo check` (a `RESOURCE_RULE_VIOLATED` rule) and at creation.
- `VISITOR_TOKEN_KEYS_CANNOT_SIGN`: an `Issue` whose verifier's `keys` are not a `Jose.KeySet`, refused by `telo check` (a `RESOURCE_RULE_VIOLATED` rule) and at creation (`ERR_REF_UNRESOLVED`).
- `signToken` in `@telorun/jose`'s code exports: signs a JWS with a signing key the caller has already read, beside `verifyToken`.
- `settings()` on `@telorun/jose`'s key-set contract (`JoseKeySet`): a member stating how long a replaced key keeps verifying, for a consumer that bounds a token's lifetime against rotation. It answers `{ retireAfterMs: number | null, cacheTtlMs: number }` with defaults applied and no I/O; a static set answers `{ retireAfterMs: null, cacheTtlMs: 0 }`.

**Changed**
- None.

**Removed**
- None.

## Vocabulary

None. Every name is module surface (`VisitorToken.*` kinds, a module function, codes, `@telorun/jose` code exports); the two rules on `Issue` are existing `x-telo-resource-rules` rules with `resolve:` and `kinds:`, and the nullable-argument and uncovered-catch refusals come from existing function typing and `throws:` coverage.

## Impact

**Performance**: one JWS verification per visitor request against a key record cached for `cacheTtl`, so no store read on the hot path; a renewal adds one signature, a fresh mint one signature and one budget charge. The init loop is unchanged.

**Complexity**: one module of two kinds, one function and four codes; in `jose`, `signToken` extracted with `Jose.Sign` rebuilt on it and a `settings()` member that both sets answer; four doc pages.

## Solution

An `VisitorToken.Verifier` is the one place the visitor credential is declared. `Issue` references it, so the name and keys the minting side uses are the ones the accepting side checks, and nothing restates them. A visitor token is a JWT signed with the key set's current key, with `iss` set to the verifier's `name`, a random 128-bit `sub`, `iat`, `exp` at `expiresIn` and no `aud`, so it is accepted on every mount of the application that lists the verifier. The name pattern admits no colon, so it never equals an `https://` issuer, and an `AuthBearer.Jwt` over the same key set refuses a visitor token. Two verifiers with one `name` over one key set accept each other's tokens, so `verifier.md` says a second visitor credential takes its own `name`.

**Keys.** The application that issues points its verifier at the `Jose.KeySet` that signs. A separate application that only accepts points a verifier of the same `name` at a `Jose.RemoteKeySet` over the issuer's `Jose.PublicKeys` route, and holds nothing it could mint with. That needs an asymmetric set, as the default ES256 is: an HS256 set publishes no keys, so every token would be refused there. Just after a rotation such an application may briefly answer 401 to a token signed with the new key, until the published keys and its copy catch up; nobody loses their identity. `verifier.md` says both. An `Issue` whose verifier's `keys` are not a `Jose.KeySet` is refused, `VISITOR_TOKEN_KEYS_CANNOT_SIGN` at check and `ERR_REF_UNRESOLVED` at creation.

`Issue` and `Verifier` accept every algorithm a `Jose.KeySet` can sign with (ES256, RS256, EdDSA, HS256, never `none`), and `jose`'s key lookup already refuses a header algorithm the key its `kid` selects does not hold, so a set whose `algorithm` changed at a rotation still verifies the tokens it signed before, with no change to `verifyToken`. The key set rotates when the application dispatches `Jose.Rotate`, usually on a schedule. A replaced key keeps verifying for `rotation.retireAfter`, and a replica holding a stale key record may sign with the replaced key for up to `cacheTtl` after a rotation. An `Issue` whose `expiresIn + cacheTtl` exceeds `retireAfter` is therefore refused, because otherwise every visitor whose token outlives its key becomes a new person:
- at check, `VISITOR_TOKEN_OUTLIVES_KEY`, through a resource rule on `Issue` resolving `/verifier` and `/verifier/keys`; it judges keys declaring `rotation` only and takes `cacheTtl` as 30s when omitted;
- at `Issue`'s creation, `ERR_VISITOR_TOKEN_OUTLIVES_KEY`, against the `settings()` of the key set its verifier names. This covers what the rule cannot see: durations read from `variables:`, a key set a library takes under `resources:` and a kind extending `Jose.KeySet` with `base:`.

A static key set never retires a key and is not judged; one holding no private key raises `ERR_VISITOR_TOKEN_UNAVAILABLE` at the first mint, jose's reason in its message and jose's error its `cause`. Signing goes through `jose`'s own `signToken`, which `Jose.Sign` is rebuilt on, so `jose` keeps one JWS signer.

**Issuing.** `Issue` is transport-neutral. The application declares the issuing route itself, with `authentication: { anonymous: allow }` and no verifier, and passes the stored token from the request body as `token`. `Issue` checks the token itself, by the same verification the `Verifier` runs:
- a valid token is renewed with the **same** subject and a later `expiresAt`, and charges nothing;
- an absent, forged, expired, differently named or retired-key token gets a fresh subject: `Issue` reads the signing key, then reserves 1 from `budget` under `budgetKey`, then signs; a spent budget raises `ERR_VISITOR_TOKEN_THROTTLED` and nothing is signed;
- a key set or a budget store that cannot be read raises `ERR_VISITOR_TOKEN_UNAVAILABLE`, never falling back to a fresh mint or to an uncharged one; a cancellation or a durable suspension passes through unchanged. A key-set outage never spends budget, and a renewal keeps working while the budget's store is down.

The budget bounds how fast one key mints new identities, which is what makes a per-visitor quota downstream meaningful; it does not bound renewals. Its window is fixed, so up to twice the limit can pass across a window boundary, and `retryAfter` is the whole window, an upper bound rather than the time left; `issuing.md` states both and advises a short window where a long wait matters. The route passes `request.ip` as `budgetKey`, so behind a proxy the server sets `trustProxy`, or every visitor shares the proxy's bucket; `issuing.md` says that an office or carrier NAT shares one key, so the limit is sized for the busiest shared address. With several replicas the budget's `Cache.Store` is shared; a store `fallback` makes the limit per replica for the length of an outage. The client renews before `expiresAt`; after expiry the visitor gets a new subject. A signed-in user calling the issuing route gets a visitor token like anyone else, since no verifier runs there.

**Accepting.** `Verifier` accepts a valid token as the visitor principal, every member set as Surface lists: the token's other claims are never read, so a token carrying an `acr` claim of its own still reads the visitor `acr`, and `authenticatedAt` is null because renewing a token authenticates nobody. A forged, expired or differently named token is a refusal; unreadable keys, a remote set's address included, raise `ERR_VISITOR_TOKEN_UNAVAILABLE`, which an HTTP mount answers 503 as for every verifier. The verifier declares no `issuer`, because the application is not an OAuth authorization server, so a mount's protected-resource metadata never lists one for it. The source's `Visitor` scheme is not `Bearer`, so the host's `Bearer` entry never takes a visitor token.

**Where the visitor verifier is listed.** A visitor is a person, so it is `kind: user`; that it is weakly identified is assurance, so its `acr` is `https://telo.run/acr/visitor`, an absolute URI in a namespace Telo owns, as OpenID Connect asks of a defined `acr` value. The visitor verifier goes only on a mount whose routes all serve visitors, or in one route's `authentication:` override on a host mount. The host mount lists only the host verifier, so a route nobody thought about answers a visitor 401. A rule that needs a signed-in person inside a visitor-facing route reads `!VisitorToken.isVisitor(request.principal)` where the principal cannot be null, and `principal != null && !VisitorToken.isVisitor(principal)` in a policy or under `anonymous: allow`; the function's parameter is non-null, so an unguarded nullable principal is refused by `telo check`, as is a misspelt name. An audit mapping that records `kind == 'user'` as a user records a visitor as a user, which it is.

**Claiming.** Moving a visitor's data to a user at sign-in is the application's own job and needs no kind: on a host-authenticated route, the application invokes the visitor `Verifier` as a step with the visitor token from the request body, and re-keys its own rows from the returned `subject`. A refused token, expired before sign-in, has nothing to claim, and the route answers so. A claimed token stays valid until it expires, so on a shared device a second person signing in could claim what the first did as a visitor afterwards; the widget therefore deletes its stored token after a successful claim and asks for a fresh one when it next needs it.

**Calling from another origin.** A widget on another origin sends `Authorization`, so the server's `cors` lists the widget's origins, `authorization` in `allowedHeaders` and `retry-after` in `exposedHeaders`, so the widget can back off after a 429 or 503. The widget keeps its token in its own storage, which a browser partitions per embedding site; a visitor on two host sites is two visitors.

## Decisions

- **Stateless tokens, not sessions.** A visitor costs no store write. Rejected: `Session.Sessions` started for a random subject, whose storage grows with every anonymous caller. Accepted: a visitor token cannot be revoked or listed before it expires, and since renewal keeps the subject, a token renewed before each expiry keeps its identity indefinitely.
- **A module, not the stateless-session recipe.** The `Jose.Sign`-into-a-cookie recipe stays right for a signed-in user's stateless session, whose login route already authenticated the caller. A visitor's minting route is open to everyone, so it needs a limit charged only on a fresh mint and a renewal judged by the route itself, which a recipe cannot express.
- **The verifier is the declaration, and `Issue` names it.** Rejected: an application-composed `Jose.Sign` route, where the minted claims and the verifier's checks can drift and nothing catches it; a separate set kind that both reference, whose only other reader would be a verifier holding nothing but that reference — `Session.Sessions` earns one with a store, lifetimes and six readers.
- **`expiresIn` sits on `Issue`.** Verifying never reads it, so on the verifier an application that only accepts visitor tokens would write a value that does nothing.
- **`kind: user` with a visitor `acr`, not a new `kind` or a flag.** `kind` answers person or service, and a visitor is a person; assurance is `acr`'s axis. Reading `kind == 'user'` or `principal != null` as "signed in" is the same mistake either way, and where the verifier is listed is what closes it. Rejected: a `kind: visitor`, which puts assurance into the person/service axis of the closed `Auth.Principal` contract and breaks every exhaustive `kind` mapping (audit mappings would record a visitor as the system); a flag, which would be a second spelling of what `acr` says; a check-time warning on policies reading `principal.kind`, a heuristic over CEL text that misses the same mistake spelt `principal != null`.
- **A Telo-owned `acr` URI behind `isVisitor`.** Rejected: OpenID Connect's `"0"`, which identity providers emit for signed-in users (an SSO session reuse), so a real user would read as a visitor; comparing the issuer or `via`, which makes the check per-deployment text that every added verifier or a rename breaks; and the URI written as a literal in each rule, where a typo silently admits every visitor.
- **A fixed principal, not the token's claims.** `claims` is `{}` and `authenticatedAt` null: `Issue` writes only `iss`, `sub`, `iat` and `exp`, so raw claims would only forward what another signer over the same keys added, and `authenticatedAt` means when a person authenticated, which a renewal is not.
- **`Authorization: Visitor <token>`, not a custom header.** Shared caches and log pipelines treat `Authorization` as private and a custom header as not, so a custom header can leak one visitor's responses to another. A scheme of its own, not `Bearer`, keeps the host's `Bearer` entry from taking the token and keeps it out of protected-resource metadata. No request needs both a visitor and a host credential in headers, since claiming reads the visitor token from the body.
- **`Issue` judges the presented token itself.** A token judged by the access check before the route runs cannot be recovered from by that route: an expired one would answer 401 on the very call meant to replace it. Rejected: a `principal` input from a verifier on the issuing route, with a client rule to discard the token on 401.
- **No `issuer` published, and the principal's issuer is the verifier's `name`.** That key means an authorization server clients would try to discover; a `urn:` or invented scheme would claim a namespace nobody registered.
- **The budget is a required slot, charged only by a fresh mint.** An issuer anyone can call without a limit mints unbounded identities, and only `Issue` knows, after checking the token, whether a call creates one; charging renewals locks new visitors out behind a shared address. Rejected: a mount guard, which cannot tell a mint from a renewal.
- **A `RateLimit.Budget`, not a `RateLimit.Guard`.** A budget reserves in one atomic step, so parallel mints and replicas sharing its store never pass the limit within a window; it is also what a mount's `authentication.throttle` takes. Rejected: `Guard`, which reads its log and writes it back, so a burst from one address all passes; making `Guard` atomic, which asks every cache store for a new operation.
- **One code for an outage, failing closed.** A caller has one answer to a key-set and a budget-store failure, "try later"; the message and the `cause` say which one failed. Rejected: passing `jose`'s codes through, which ties every issuing route's `catches:` to `jose`'s vocabulary and still leaves the budget's failure without one; and failing open, which mints unbounded identities during an outage.
- **Signing lives in `jose`.** Building a JWS is `jose`'s concept. Rejected: `Issue` dispatching a hidden `Jose.Sign` instance, which the analyzer never sees; and a template body over `Jose.Sign` / `Jose.Verify`, which writes the verification policy twice.
- **`expiresIn + cacheTtl` beyond `retireAfter` is refused.** Both values are declared, and the failure is silent re-identification of every visitor at every rotation; `cacheTtl` is in the sum because a stale replica signs with the replaced key for up to that long, as `jose`'s own key-set guide says. Rejected: deriving one from the other, since one key set serves many signers with their own lifetimes; comparing `expiresIn` alone, which passes a configuration `jose`'s guide calls too short.
- **The verifier takes any keys, and `Issue` needs a signing set behind it.** Accepting must not require the power to mint. Rejected: a signing set on every verifier, which hands an accept-only application the store and `wrapKey`, or a static list of public keys that breaks at the next rotation; a second key slot on `Issue`, which lets it sign with one set while its verifier checks another.
- **`settings()` is a member of the key-set contract.** The check-time rule sees only literals in one module, so a value changed at deployment is judged at creation or not at all. Rejected: dropping the creation-time half, which leaves exactly those cases unguarded. A static set answers `retireAfterMs: null`, meaning "never retires".
- **Renewal keeps the subject.** Otherwise every renewal orphans the visitor's data.

Bookkeeping:
- `modules/visitor-token/docs/`: `verifier.md` (the token, `name`, the principal's every member, the `acr` URI, both forms of the `isVisitor` check, accepting in a separate application, that the mount logs an outage's reason as `error.message` on `http.server.access_check.unavailable`, the two layouts for listing the verifier, audit mappings), `issuing.md` (renewal before expiry, keys and rotation with the `expiresIn + cacheTtl` rule, what the budget bounds, its fixed window and `retryAfter`, shared addresses, its shared store and `trustProxy`, both codes, and where an outage's reason is read: the error's `message`, since a route catching the code logs nothing and a trace names only the code), `claiming.md`, `cross-origin.md` (CORS, storage partitioning); README.
- `auth`'s `principal.md` states the general rule, naming no module's value: `acr` is the assurance the accepting verifier vouches for, a verifier whose credential is weaker than a sign-in states that with an absolute URI it owns, and "no principal" still means null.
- `jose`: `signToken` in its code exports and docs; `settings()` on `JoseKeySet`, answered by the managed and static sets and documented in `key-sets.md`; `Jose.Sign` rebuilt on `signToken` with its output unchanged.
- Tests in `modules/visitor-token/tests/*.yaml`, fixtures in `__fixtures__/`, both rules pinned refused at check and at creation.
- `modules/CLAUDE.md` gains a visitors paragraph beside sessions; the primer; a ledger entry under Standard library, "Visitors without sign-in"; the hub description naming "anonymous", "guest" and "not signed in".
- `telo release add` fragments for `visitor-token`, `auth` and `jose`; module `license: MIT` and `LICENSE`; `telo release floor`.

## Verify

- Two first calls to the issuing route get different subjects. Renewing with a valid visitor token keeps its subject, moves `expiresAt` and leaves the budget's total unchanged.
- 100 parallel fresh mints for one `budgetKey` with `limit: 20` sign exactly 20 tokens, also when split over two processes sharing one store; the rest raise `ERR_VISITOR_TOKEN_THROTTLED` with `data.retryAfter` the window in seconds.
- Renewing across a rotation, with the old key not yet retired, keeps the subject; so does renewing after the set's `algorithm` changed from ES256 to EdDSA and the set rotated.
- An expired, forged or differently named token on the issuing route gets a new subject; a token whose header names HS256 against an ES256 set is a new subject at `Issue` and a refusal at `Verifier`.
- With the key set's store failing, `Issue` raises `ERR_VISITOR_TOKEN_UNAVAILABLE` with `cause.code` `ERR_JOSE_KEYSET_UNAVAILABLE`, returns no token and leaves the budget's total unchanged. With the budget's store failing and no `fallback`, a fresh mint raises `ERR_VISITOR_TOKEN_UNAVAILABLE`, while a renewal succeeds with the same subject.
- `telo check` of the issuing route with only the throttle catch reports `UNCOVERED_THROW_CODE` for `ERR_VISITOR_TOKEN_UNAVAILABLE`; with both catches it reports nothing.
- An application holding only a `Verifier` over a `Jose.RemoteKeySet`, with no store, `wrapKey` or expiry, passes `telo check` and accepts a token the issuing application minted, before and after a rotation. With the keys' address down and nothing cached, it raises `ERR_VISITOR_TOKEN_UNAVAILABLE` with `cause.code` `ERR_JOSE_REMOTE_KEYS_UNREACHABLE`.
- A verifier kind extending `VisitorToken.Verifier` with `base:` and no `keys` field of its own passes `telo check` with no defect reported against either rule.
- An `Issue` whose verifier holds a `Jose.RemoteKeySet` is refused by `telo check`, and at creation when the keys come through a library's `resources:`; the expiry rule does not report beside it.
- A host user calling the issuing route gets a visitor token, with no refusal.
- On the support mount, listing the host verifier from `Authorization` `[Bearer]` then the visitor verifier from `Authorization` `[Visitor]`:
  - `Authorization: Visitor <t>` reads a principal that `Assert.Equals` the whole visitor principal Surface lists, from a token minted with an `acr` claim of its own;
  - `Authorization: Bearer <t>` reads the host user;
  - a tampered visitor token is 401 and never reaches the host verifier.
- On the host mount, a visitor-only request is 401; a route overriding `verifiers` with both admits it.
- On `/support`, a host token carrying `acr: "0"` and one with `acr` null both read `signedIn: true`; a visitor reads `signedIn: false`. An `Authz.CelPolicy` rule `principal != null && !VisitorToken.isVisitor(principal)` admits both host users and refuses a visitor and an anonymous caller.
- `telo check` refuses `VisitorToken.isVisitor(principal)` over an unguarded nullable principal, and a misspelt function name.
- No file under `modules/auth/` names the visitor `acr` value.
- A token minted for a verifier with another `name` over the same keys is refused, and an `AuthBearer.Jwt` with an `https://` issuer over the visitor key set refuses a visitor token.
- The After application passes `telo check` with no diagnostics: `request.principal` is non-null on the `/support` and `/account` routes.
- A mount declaring `protectedResource:` and listing the visitor verifier serves a document naming no authorization server and no bearer method for it.
- At `telo check` and, with the values computed from `variables:`, at creation: `expiresIn: 720h` beside a managed set's `retireAfter: 720h` is refused; beside `720h30s` with `cacheTtl` omitted it passes; with `cacheTtl: 0s` beside `720h` it passes; beside `24h` it is refused; a static set is not judged. A key set supplied through a library's `resources:` with a short `retireAfter` passes `telo check` and is refused at creation.
- A static set's `settings()` answers `retireAfterMs: null, cacheTtlMs: 0`.
- A static key set holding only public keys: the first fresh mint raises `ERR_VISITOR_TOKEN_UNAVAILABLE` with `cause.code` `ERR_JOSE_KEYSET_UNAVAILABLE` and a message containing `holds no private key to sign with`. With the budget's store failing the message contains `the budget's store failed`, and with the keys unreachable on a mount `http.server.access_check.unavailable` carries jose's reason in `error.message`.
- A cancellation during `Issue`'s budget charge surfaces as the cancellation, not `ERR_VISITOR_TOKEN_UNAVAILABLE`.
- A cross-origin preflight from a listed widget origin carrying `authorization` is allowed, and a cross-origin 429 exposes `Retry-After`.
- Claiming: the claim route re-keys a visitor's rows to the signed-in user; an expired visitor token answers `claimed: false` and changes nothing.
- `jose`'s sign/verify tests pass unchanged with `Jose.Sign` running on `signToken`.

## Example

Before, an application wires the credential by hand, writing the issuer and audience twice and minting with no limit:

```yaml
kind: Telo.Application
metadata: { name: SupportDesk, version: 1.0.0 }
imports:
  Http: oci://ghcr.io/telorun/http-server@0.52.0
  AuthBearer: oci://ghcr.io/telorun/auth-bearer@0.9.0
  Jose: oci://ghcr.io/telorun/jose@0.5.0
  KvStoreRedis: oci://ghcr.io/telorun/kv-store-redis@0.11.0
variables:
  redisUrl: { env: REDIS_URL, type: string, default: "redis://127.0.0.1:6379" }
secrets:
  keyWrap: { env: VISITOR_KEY_WRAP, type: string, minLength: 16 }
ports:
  http: { env: PORT, protocol: http, default: 8080 }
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
kind: Http.Api
metadata: { name: visitorApi }
routes:
  - request: { path: /visitor, method: POST }
    handler:
      kind: Jose.Sign
      keys: !ref visitorKeys
      type: at+jwt
      issuer: https://support.acme.test
      audience: https://support.acme.test/
      expiresIn: 720h
    inputs: { subject: !cel "uuidv4()" }
    returns:
      - { status: 200, content: { application/json: { body: !cel "result" } } }
    catches:
      - when: !cel "error.code == 'ERR_JOSE_KEYSET_UNAVAILABLE'"
        status: 503
        content: { application/json: { body: { code: !cel "error.code" } } }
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
        - from: { kind: Http.FromAuthorization, schemes: [Bearer] }
          verifier:
            kind: AuthBearer.Jwt
            keys: !ref visitorKeys
            issuer: https://support.acme.test
            audience: https://support.acme.test/
            algorithms: [ES256]
```

After:

```yaml
kind: Telo.Application
metadata: { name: SupportDesk, version: 1.0.0 }
imports:
  Http: oci://ghcr.io/telorun/http-server@0.52.0
  AuthBearer: oci://ghcr.io/telorun/auth-bearer@0.9.0
  VisitorToken: oci://ghcr.io/telorun/visitor-token@0.1.0
  Authz: oci://ghcr.io/telorun/authz@0.5.0
  Jose: oci://ghcr.io/telorun/jose@0.6.0
  RateLimit: oci://ghcr.io/telorun/rate-limit@0.16.0
  CacheRedis: oci://ghcr.io/telorun/cache-redis@0.16.0
  KvStoreRedis: oci://ghcr.io/telorun/kv-store-redis@0.11.0
  Scheduler: oci://ghcr.io/telorun/scheduler@0.14.0
  Sql: oci://ghcr.io/telorun/sql@0.35.1
  SQLite: oci://ghcr.io/telorun/sqlite@0.20.1
variables:
  redisUrl: { env: REDIS_URL, type: string, default: "redis://127.0.0.1:6379" }
  widgetOrigins: { env: WIDGET_ORIGINS, type: array, items: { type: string }, default: ["https://shop.example.org"] }
  dbFile: { env: DB_FILE, type: string, x-telo-type: { name: Telo.HostPath, entry: file }, default: support.db }
secrets:
  keyWrap: { env: VISITOR_KEY_WRAP, type: string, minLength: 16 }
ports:
  http: { env: PORT, protocol: http, default: 8080 }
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
kind: VisitorToken.Verifier
metadata: { name: visitorVerifier }
name: support
keys: !ref visitorKeys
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
      kind: VisitorToken.Issue
      verifier: !ref visitorVerifier
      expiresIn: 720h
      budget:
        kind: RateLimit.Budget
        store: { kind: CacheRedis.Store, url: !cel "variables.redisUrl" }
        limit: 20
        window: 1h
    inputs:
      budgetKey: !cel "request.ip"
      token: !cel "has(request.body.token) ? request.body.token : null"
    returns:
      - { status: 200, content: { application/json: { body: !cel "result" } } }
    catches:
      - when: !cel "error.code == 'ERR_VISITOR_TOKEN_THROTTLED'"
        status: 429
        headers: { Retry-After: !cel "string(error.data.retryAfter)" }
        content: { application/json: { body: { code: !cel "error.code" } } }
      - when: !cel "error.code == 'ERR_VISITOR_TOKEN_UNAVAILABLE'"
        status: 503
        headers: { Retry-After: "5" }
        content: { application/json: { body: { code: !cel "error.code" } } }
  - request: { path: /jwks.json, method: GET }
    handler: { kind: Jose.PublicKeys, keys: !ref visitorKeys }
    returns:
      - { status: 200, content: { application/json: { body: !cel "result" } } }
    catches:
      - { status: 503, content: { application/problem+json: {} } }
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
            body: { conversations: !cel "result.rows", signedIn: !cel "!VisitorToken.isVisitor(request.principal)" }
  - request: { path: "/conversations/{id}/export", method: GET, schema: { params: { type: object, required: [id], properties: { id: { type: string } } } } }
    authorization:
      policy:
        kind: Authz.CelPolicy
        rules:
          - { when: !cel "principal != null && !VisitorToken.isVisitor(principal)", allow: true }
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
      - when: !cel "error.code == 'ERR_VISITOR_TOKEN_UNAVAILABLE'"
        status: 503
        content: { application/json: { body: { code: !cel "error.code" } } }
---
kind: Http.Server
metadata: { name: server }
listen: { port: !cel "ports.http" }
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

A separate application that serves the same visitors accepts their tokens from the published keys, and cannot mint one:

```yaml
kind: Telo.Application
metadata: { name: OrderTracking, version: 1.0.0 }
imports:
  Http: oci://ghcr.io/telorun/http-server@0.52.0
  VisitorToken: oci://ghcr.io/telorun/visitor-token@0.1.0
  Jose: oci://ghcr.io/telorun/jose@0.6.0
variables:
  visitorKeysUrl: { env: VISITOR_KEYS_URL, type: string, default: "https://support.acme.test/issue/jwks.json" }
ports:
  http: { env: PORT, protocol: http, default: 8090 }
targets:
  - !ref server
---
kind: Http.Api
metadata: { name: trackingApi }
routes:
  - request: { path: /whoami, method: GET }
    returns:
      - { status: 200, content: { application/json: { body: { subject: !cel "request.principal.subject" } } } }
---
kind: Http.Server
metadata: { name: server }
listen: { port: !cel "ports.http" }
mounts:
  - path: /tracking
    mount: !ref trackingApi
    authentication:
      verifiers:
        - from: { kind: Http.FromAuthorization, schemes: [Visitor] }
          verifier:
            kind: VisitorToken.Verifier
            name: support
            keys: { kind: Jose.RemoteKeySet, url: !cel "variables.visitorKeysUrl" }
```

An `Issue` over such keys is refused. With the After application's `visitorVerifier` given `keys: { kind: Jose.RemoteKeySet, url: https://support.acme.test/issue/jwks.json }`:

```console
$ telo check ./telo.yaml
telo.yaml:75:7  error  Http.Api (HttpServer.Api)/visitorApi: its verifier's 'keys' only verify tokens and cannot sign one. Point the verifier at a Jose.KeySet.  RESOURCE_RULE_VIOLATED

1 error
```

Keys a library takes from its importer are known only when the application runs, so there the same mistake is refused at creation. The library, in `visitors/telo.yaml`:

```yaml
kind: Telo.Library
metadata: { name: SupportVisitors, version: 1.0.0 }
imports:
  VisitorToken: oci://ghcr.io/telorun/visitor-token@0.1.0
  CacheMemory: oci://ghcr.io/telorun/cache-memory@0.14.0
  Jose: oci://ghcr.io/telorun/jose@0.6.0
  RateLimit: oci://ghcr.io/telorun/rate-limit@0.16.0
resources:
  issuerKeys: { kind: Jose.Keys, description: The keys visitor tokens are signed and checked with. }
exports: { resources: [issueVisitor, visitorVerifier] }
---
kind: VisitorToken.Verifier
metadata: { name: visitorVerifier }
name: support
keys: !ref issuerKeys
---
kind: VisitorToken.Issue
metadata: { name: issueVisitor }
verifier: !ref visitorVerifier
expiresIn: 720h
budget: { kind: RateLimit.Budget, store: { kind: CacheMemory.Store }, limit: 20, window: 1h }
```

And the application supplying keys that only verify:

```yaml
kind: Telo.Application
metadata: { name: MintOne, version: 1.0.0 }
imports:
  Jose: oci://ghcr.io/telorun/jose@0.6.0
  Visitors: { source: ./visitors, resources: { issuerKeys: !ref publishedKeys } }
targets:
  - name: mint
    invoke: !ref Visitors.issueVisitor
    inputs: { budgetKey: console, token: null }
---
kind: Jose.RemoteKeySet
metadata: { name: publishedKeys }
url: https://support.acme.test/issue/jwks.json
```

```console
$ telo run ./telo.yaml
  error  Telo.Import Visitors: 1 resource failed to initialize  ERR_RESOURCE_INITIALIZATION_FAILED
      error  VisitorToken.Issue issueVisitor: RuntimeError: VisitorToken.Issue "issueVisitor": the keys of its verifier "visitorVerifier", Jose.RemoteKeySet "publishedKeys", only verify tokens and cannot sign one. Point the verifier at a Jose.KeySet.  ERR_REF_UNRESOLVED
         1 resource blocked by Visitors: MintOne

1 error
```

An `Issue` whose token outlives its keys is refused before the app runs. With the After application's key set changed to `rotation: { every: 168h, retireAfter: 720h }`:

```console
$ telo check ./telo.yaml
telo.yaml:75:7  error  Http.Api (HttpServer.Api)/visitorApi: must have an 'expiresIn' that, added to the key set's 'cacheTtl', is at most its 'rotation.retireAfter': a token signed just after a rotation would outlive the key that signed it, and its visitor would become a new one. Raise 'retireAfter' or shorten 'expiresIn'.  RESOURCE_RULE_VIOLATED

1 error
```

Read from the environment instead, the same mistake passes `telo check` and is refused at creation. With `retireAfter: { env: RETIRE_AFTER, type: string, x-telo-type: Telo.Duration, default: 744h }` added under `variables:` and the key set's `rotation` changed to `{ every: 168h, retireAfter: !cel "variables.retireAfter" }`:

```console
$ RETIRE_AFTER=24h telo run ./telo.yaml
  error  VisitorToken.Issue visitorApi_routes_0_handler: RuntimeError: VisitorToken.Issue "visitorApi_routes_0_handler": 'expiresIn' (720h) plus the key set's 'cacheTtl' (30s) is longer than its 'retireAfter' (24h): a token signed just after a rotation would outlive the key that signed it, and its visitor would become a new one. Raise 'retireAfter' or shorten 'expiresIn'.  ERR_VISITOR_TOKEN_OUTLIVES_KEY
         3 resources blocked by visitorApi_routes_0_handler: visitorApi, server, SupportDesk

1 error
```

An issuing route that catches only the throttle code, and a visitor check over a nullable principal, are refused by `telo check`. In the After application, delete the `/visitor` route's second `catches` entry (the `ERR_VISITOR_TOKEN_UNAVAILABLE` one) and change that route's `returns` body to `{ visitor: !cel "result", signedIn: !cel "!VisitorToken.isVisitor(request.principal)" }` — the `/issue` mount allows anonymous callers, so `request.principal` may be null there:

```console
$ telo check ./telo.yaml
telo.yaml:87:97  error  Http.Api (HttpServer.Api)/visitorApi: CEL at 'routes[0].returns[0].content.application/json.body.signedIn' calls 'VisitorToken.isVisitor' passing a 'map|null' for parameter 'principal', which expects 'object'.  FUNCTION_ARGUMENT_MISMATCH
telo.yaml:89:7  error  handler the inline VisitorToken.Issue can throw 1 code that no catches: entry handles — at this list or any enclosing scope: 'ERR_VISITOR_TOKEN_UNAVAILABLE'. Give each a matching `when:` (e.g. `when: !cel "error.code == 'ERR_VISITOR_TOKEN_UNAVAILABLE'"`), or add a catch-all entry — one with no `when:`, placed last.  UNCOVERED_THROW_CODE

2 errors
```

A static key set holding only public keys (`keys: { kind: Jose.KeySet, keys: [{ kty: EC, crv: P-256, x: "f83OJ3D2xF1Bg8vub9tLe1gHMzV76e8Tus9uPHvRVEU", y: "x_FEzRu9m36HLN_tue659LNpXW6pCyStikYjKIWI5a0", kid: k1, alg: ES256 }] }` in place of `!ref visitorKeys`) passes `telo check` and boots; the first fresh mint answers through the route's `ERR_VISITOR_TOKEN_UNAVAILABLE` catch:

```console
$ curl -s -i -X POST localhost:8080/issue/visitor -H 'content-type: application/json' -d '{"token":null}'
HTTP/1.1 503 Service Unavailable
Retry-After: 5
content-type: application/json

{"code":"ERR_VISITOR_TOKEN_UNAVAILABLE"}
```

The error's message ends with jose's own reason: `… holds no private key to sign with; its keys only verify.`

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

$ # after 18 more fresh mints from this address within the hour
$ curl -s -i -X POST localhost:8080/issue/visitor -H 'content-type: application/json' -d '{"token":null}'
HTTP/1.1 429 Too Many Requests
Retry-After: 3600
content-type: application/json

{"code":"ERR_VISITOR_TOKEN_THROTTLED"}

$ # with Redis down
$ curl -s -i -X POST localhost:8080/issue/visitor -H 'content-type: application/json' -d '{"token":null}'
HTTP/1.1 503 Service Unavailable
Retry-After: 5
content-type: application/json

{"code":"ERR_VISITOR_TOKEN_UNAVAILABLE"}

$ # with Redis down for longer than the key set's cacheTtl, on a mount listing the verifier
$ curl -s -i localhost:8080/support/conversations -H "authorization: Visitor $V"
HTTP/1.1 503 Service Unavailable
content-type: application/problem+json; charset=utf-8

{"type":"about:blank","title":"Service Unavailable","status":503,"detail":"The access check could not be completed. Try again later.","code":"ERR_HTTP_ACCESS_CHECK_UNAVAILABLE","data":{"stage":"verifier"}}
```

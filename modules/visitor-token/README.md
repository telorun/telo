# Visitor tokens

Credentials for people who are not signed in: an anonymous or guest visitor of a chat widget, a support form or a shop embedded on someone else's site. Each visitor gets a random subject in a signed token, so each one gets back their own conversations or cart. Nothing is stored per visitor, and a budget limits how many new identities one address can obtain.

A token cannot be revoked or listed before it expires. Renewing it keeps its subject, so a visitor who renews in time stays the same visitor indefinitely.

## Kinds and functions

| Name | What it is |
| --- | --- |
| `VisitorToken.Verifier` | Extends `Auth.Verifier`. Holds the credential's `name` and `keys` and accepts its tokens, sent as `Authorization: Visitor <token>`. See [verifier](./docs/verifier.md). |
| `VisitorToken.Issue` | Mints a token for a new visitor, or renews a valid one with the same subject. See [issuing](./docs/issuing.md). |
| `VisitorToken.isVisitor(principal)` | Function: true when a non-null `Auth.Principal` is a visitor's. |

## Example

The application declares the issuing route itself, open to anonymous callers, and lists the verifier on the mount that serves visitors.

```yaml
kind: Telo.Application
metadata: { name: SupportDesk, version: 1.0.0 }
imports:
  Http: oci://ghcr.io/telorun/http-server@<version>
  VisitorToken: oci://ghcr.io/telorun/visitor-token@<version>
  Jose: oci://ghcr.io/telorun/jose@<version>
  RateLimit: oci://ghcr.io/telorun/rate-limit@<version>
  CacheRedis: oci://ghcr.io/telorun/cache-redis@<version>
  KvStoreRedis: oci://ghcr.io/telorun/kv-store-redis@<version>
  Scheduler: oci://ghcr.io/telorun/scheduler@<version>
variables:
  redisUrl: { env: REDIS_URL, type: string, default: "redis://127.0.0.1:6379" }
secrets:
  keyWrap: { env: VISITOR_KEY_WRAP, type: string, minLength: 16 }
ports:
  http: { env: PORT, protocol: http, default: 8080 }
targets:
  - !ref rotation
  - !ref server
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
        - { verifier: !ref visitorVerifier, from: { kind: Http.FromAuthorization, schemes: [Visitor] } }
```

`POST /issue/visitor` with `{}` answers `{ token, subject, expiresAt }`. The client keeps the token, sends it as `Authorization: Visitor <token>`, and posts it back to the same route before it expires to renew it.

Docs: [verifier](./docs/verifier.md) · [issuing](./docs/issuing.md) · [claiming at sign-in](./docs/claiming.md) · [calling from another origin](./docs/cross-origin.md)

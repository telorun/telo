# VisitorToken.Verifier

Extends `Auth.Verifier`. It is the one place a visitor credential is declared: [`VisitorToken.Issue`](./issuing.md) references it, so the name and keys that mint a token are the ones that accept it.

| Key | Meaning |
| --- | --- |
| `name` | The credential's durable identity and the `issuer` of its principals: `^[A-Za-z0-9_.-]{1,64}$`, so it holds no colon and never equals an `https://` issuer. |
| `keys` | A `Jose.Keys`: the `Jose.KeySet` that signs, or a `Jose.RemoteKeySet` where another application issues. |

Both are required.

```yaml
kind: VisitorToken.Verifier
metadata: { name: visitorVerifier }
name: support
keys: !ref visitorKeys
```

## The token

A JWT signed with the key set's current key, holding `iss` (the verifier's `name`), a random 128-bit `sub`, `iat` and `exp`. It has no `aud`, so it is accepted on every mount of the application that lists the verifier. A key set of any algorithm `Jose.KeySet` can sign with works (ES256, RS256, EdDSA, HS256), and a set whose `algorithm` changed at a rotation still verifies the tokens it signed before.

A token minted under another `name` over the same keys is refused. Two verifiers with one `name` over one key set accept each other's tokens, so give a second visitor credential its own `name`. An `AuthBearer.Jwt` over the same keys with an `https://` issuer refuses a visitor token.

## Accepting

The verifier takes `token` presentations only. Visitor tokens travel as `Authorization: Visitor <token>`, read with `from: { kind: Http.FromAuthorization, schemes: [Visitor] }`. The scheme is not `Bearer`, so an entry reading a host application's `Bearer` tokens never takes a visitor token. Shared caches and log pipelines also treat `Authorization` as private.

A forged, expired or differently named token is a refusal. Keys that cannot be read, a remote set's address included, throw `ERR_VISITOR_TOKEN_UNAVAILABLE`, which a mount answers 503. The reason is logged as `error.message` on `http.server.access_check.unavailable`.

The verifier publishes `challenges: []` and no `issuer`: the application is not an OAuth authorization server, so a mount declaring `protectedResource:` names none for it.

## The principal

Every member is fixed. The token's other claims are never read, so a token carrying its own `acr` claim still reads the visitor `acr`.

| Member | Value |
| --- | --- |
| `subject` | The token's `sub`. |
| `issuer` | The verifier's `name`. |
| `kind` | `user`: a visitor is a person. |
| `via` | The verifier's resource name. |
| `acr` | `https://telo.run/acr/visitor` |
| `amr` | `[]` |
| `claims` | `{}` |
| `scopes`, `roles`, `permissions` | `[]` |
| `org`, `sessionId` | `null` |
| `authenticatedAt` | `null`: renewing a token authenticates nobody. |

`acr` is how strongly the caller was identified, and `https://telo.run/acr/visitor` says not by a sign-in. An audit mapping that records `kind == 'user'` as a user records a visitor as a user.

## Telling a visitor from a signed-in user

`kind == 'user'` and `principal != null` are true for a visitor too. Where a rule needs a signed-in person, use `VisitorToken.isVisitor`:

| Where the principal | Write |
| --- | --- |
| cannot be null (a route that denies anonymous callers) | `!VisitorToken.isVisitor(request.principal)` |
| can be null (a policy, or `anonymous: allow`) | `principal != null && !VisitorToken.isVisitor(principal)` |

In a route, the second form reads `request.principal`. The function takes a non-null principal, so `telo check` refuses an unguarded nullable one, as it refuses a misspelt function name.

```yaml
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
```

## Where to list the verifier

List it only where visitors belong. A host mount that lists only the host's verifier answers a visitor 401, so a route nobody thought about stays closed to them.

A mount whose routes all serve visitors lists it, beside the host's verifier if signed-in users use the same routes:

```yaml
mounts:
  - path: /support
    mount: !ref supportApi
    authentication:
      verifiers:
        - { verifier: !ref hostTokens, from: { kind: Http.FromAuthorization, schemes: [Bearer] } }
        - { verifier: !ref visitorVerifier, from: { kind: Http.FromAuthorization, schemes: [Visitor] } }
```

A single route on a host mount overrides `authentication:` instead. The route's `verifiers` replace the mount's, so list both:

```yaml
- request: { path: /articles, method: GET }
  authentication:
    verifiers:
      - { verifier: !ref hostTokens, from: { kind: Http.FromAuthorization, schemes: [Bearer] } }
      - { verifier: !ref visitorVerifier, from: { kind: Http.FromAuthorization, schemes: [Visitor] } }
  returns:
    - { status: 200, content: { application/json: { body: { reader: !cel "request.principal.subject" } } } }
```

## Accepting in a separate application

Another application accepts the same visitors with a verifier of the same `name` over a `Jose.RemoteKeySet` naming the issuing application's `Jose.PublicKeys` route. It holds no store, `wrapKey` or expiry, and cannot mint a token.

```yaml
kind: Telo.Application
metadata: { name: OrderTracking, version: 1.0.0 }
imports:
  Http: oci://ghcr.io/telorun/http-server@<version>
  VisitorToken: oci://ghcr.io/telorun/visitor-token@<version>
  Jose: oci://ghcr.io/telorun/jose@<version>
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

The issuing application serves the keys from a route on its open mount:

```yaml
- request: { path: /jwks.json, method: GET }
  handler: { kind: Jose.PublicKeys, keys: !ref visitorKeys }
  returns:
    - { status: 200, content: { application/json: { body: !cel "result" } } }
  catches:
    - { status: 503, content: { application/problem+json: {} } }
```

This needs an asymmetric key set, as the default ES256 is. An HS256 set publishes no keys, so every token would be refused here. Just after a rotation the accepting application may briefly answer 401 to a token signed with the new key, until the published keys and its copy catch up; the visitor keeps their identity.

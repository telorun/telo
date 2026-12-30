# VisitorToken.Issue

Mints a token its `verifier` accepts, or renews one. It knows no transport: the application declares the issuing route.

| Key | Meaning |
| --- | --- |
| `verifier` | A [`VisitorToken.Verifier`](./verifier.md) whose `keys` are a `Jose.KeySet`. |
| `budget` | A `RateLimit.Budget` that limits how many new identities one key can mint. |
| `expiresIn` | How long a token lives, above `0s`. |

All three are required.

| Input | Meaning |
| --- | --- |
| `budgetKey` | The budget's bucket, usually the client's address. |
| `token` | The visitor's stored token, or null. Sensitive. |

The output is `{ token, subject, expiresAt }`, with `token` sensitive.

A verifier whose `keys` cannot sign (a `Jose.RemoteKeySet`) is refused: `telo check` reports `VISITOR_TOKEN_KEYS_CANNOT_SIGN` under `RESOURCE_RULE_VIOLATED`, and creation fails with `ERR_REF_UNRESOLVED`.

## The issuing route

Declare the route on a mount with `authentication: { anonymous: allow }` and no verifier, and pass the stored token from the request body. `Issue` judges the token itself: an access check in front of the route would answer 401 to an expired token on the very call meant to replace it. A signed-in user who calls the route gets a visitor token like anyone else.

```yaml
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
```

## Renewal and new identities

- A valid token is renewed with the **same** subject and a later `expiresAt`. It charges nothing.
- An absent, forged, expired, differently named or retired-key token gets a fresh subject. `Issue` reads the signing key, reserves 1 from the budget under `budgetKey`, then signs.

The client renews before `expiresAt`. After expiry the visitor gets a new subject, and data keyed on the old one is no longer theirs.

## Keys and rotation

The key set rotates when the application runs `Jose.Rotate`, usually on a `Scheduler.Cron`. A replaced key keeps verifying for `rotation.retireAfter`, and a replica holding a stale key record may sign with it for up to the set's `cacheTtl` (30s by default) after a rotation. So `expiresIn` plus `cacheTtl` must not exceed `retireAfter`; otherwise a visitor whose token outlives its key becomes a new person. `expiresIn: 720h` beside `retireAfter: 720h` is refused, and beside `720h30s` it passes.

| When | Refusal |
| --- | --- |
| `telo check` | `VISITOR_TOKEN_OUTLIVES_KEY`, under `RESOURCE_RULE_VIOLATED`. It judges durations written in the manifest, on a key set declaring `rotation`. |
| Creation | `ERR_VISITOR_TOKEN_OUTLIVES_KEY`. It also judges durations read from `variables:`, a key set a library takes under `resources:` and a kind extending `Jose.KeySet`. |

A static key set never retires a key and is not judged. One holding no private key cannot sign: the first mint raises `ERR_VISITOR_TOKEN_UNAVAILABLE`, whose message says so.

## The budget

The budget bounds how fast one key mints new identities, which is what makes a per-visitor quota elsewhere meaningful. It does not bound renewals.

- Its window is fixed, so up to twice `limit` can pass across a window boundary.
- `data.retryAfter` is the whole window in seconds, an upper bound rather than the time left. Use a short window where a long wait matters.
- One address can be many people: an office or a carrier NAT shares one key. Size `limit` for the busiest shared address.
- Behind a proxy, set the server's `trustProxy`, or `request.ip` is the proxy's address and every visitor shares one bucket.
- With several replicas, give the budget a `Cache.Store` they share. A store `fallback` makes the limit per replica for the length of an outage.

## Codes

| Code | Meaning |
| --- | --- |
| `ERR_VISITOR_TOKEN_THROTTLED` | The key's budget is spent; nothing was signed. `data.retryAfter` is the window in seconds. |
| `ERR_VISITOR_TOKEN_UNAVAILABLE` | The keys or the budget's store could not be read. No `data`; the message says which and why, and `cause` is the original failure. Repeating the call is safe. |

`Issue` fails closed: an outage never yields a fresh subject for a token it could not judge, nor an uncharged mint. A key-set outage spends no budget, and renewal keeps working while the budget's store is down. A cancellation or a durable suspension passes through unchanged.

An outage's reason is in the error's `message`. A route that catches the code logs nothing and a trace names only the code, so record `error.message` where you need the reason.

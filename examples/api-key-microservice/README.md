# I want a microservice that accepts both access tokens and API keys

## What you'll see

An orders API with no login screen. A caller proves who it is with either a bearer token signed by an issuer, or an API key this service handed out, and gets only what its scopes allow. Telo opens the generated API reference at `/docs/`. A stand-in token issuer ships beside it and starts with it, so there is a token to call the API with from the first run.

## Run it

```
telo run https://raw.githubusercontent.com/telorun/telo/stable/examples/api-key-microservice/telo.yaml
```

The service listens on port 8080 and the stand-in issuer on 9100 (`PORT`, `ISSUER_PORT`); the data is kept in `./tmp/orders-api.db` (`DB_FILE`). To verify against a real issuer's keys, set `JWKS_URL`.

## Try this

1. Mint a token and read orders with it. The stand-in issuer signs whatever subject, audience and scope it is asked for, and the handler sees a typed principal naming the verifier that accepted it. Issue an API key through the admin mount and read orders with it too:

   ```
   curl -s localhost:9100/token -H 'content-type: application/json' \
     -d '{"subject":"alice","audience":"http://localhost:8080/api","scope":"orders:read"}'
   curl -s localhost:8080/api/orders -H "Authorization: Bearer $TOKEN"
   ```

   [The test](tests/accepts-token-and-key.yaml) does both.
2. Call with a token that only has `orders:read` and try to create an order: a 403 with an `insufficient_scope` challenge naming `orders:write`. The same holds for an API key. [The test](tests/refuses-missing-scope.yaml).
3. Present a tampered token, a token for another audience, a token whose id was revoked, or a revoked API key: each is a 401 with a challenge naming the credential, while the same token and key were accepted before the revocation. [The test](tests/refuses-bad-credentials.yaml).

## How it works

Follow one request to `/api/orders`. The server's `/api` mount lists two verifiers. A bearer token goes to `AuthBearer.Jwt`, which checks its signature against the issuer's keys (a `Jose.RemoteKeySet` fetching `/.well-known/jwks.json`), the issuer, the algorithm and the audience, and then asks a revocation store whether the token's id was revoked. An `x-api-key` header goes to `ApiKey.Verifier`, which looks the key up in `Keys.Store` over SQLite. Whichever accepts, the route receives `request.principal` typed with the subject, the scopes and `via`.

Authorization is one `Authz.CelPolicy`: the action a route names is the scope it needs, one rule allows when the principal holds it, and one denial per scope names what was missing in the 403's challenge. The `/admin` mount accepts tokens only and needs `keys:admin`: it issues a key (`ApiKey.Issue`, for a service and scopes the store declares, with a 24 hour retention limit), revokes one (`ApiKey.Revoke`) and revokes a token by its id (`AuthBearer.Revoke`). Revoked token ids sit in a `KvStoreSql.Store` beside the keys, so they outlive a restart. Every thrown error code has a `catches:` mapping to a problem document.

`issuer.yaml` is the stand-in login service, started with `App.Instance`. It authenticates nobody, so it is for a developer's machine only; run it alone with `telo run https://raw.githubusercontent.com/telorun/telo/stable/examples/api-key-microservice/issuer.yaml`.

## Change it

- Add a scope to the store's `scopes:` and a route that needs it.
- Shorten `retention` and see an issue request for a longer lifetime refused.
- Point `JWKS_URL` at a real issuer.
- Add a second `ApiKey` store with another prefix for a different service.

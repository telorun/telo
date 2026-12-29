# I want to call somebody else's API as a user, from a terminal

`api-integration` signs in to GitHub with the OAuth device grant and asks the API who you are. The device grant is the flow for a machine with no browser: the redirect flow needs a callback address the provider can reach, which a terminal, a container and a CI job all lack.

## What you'll see

The first run prints a short code and a URL. Open the URL on your phone or laptop, type the code, and the terminal prints that you are signed in and who GitHub says you are. The second run prints that it is reusing the stored grant and goes straight to the call.

## Run it

Create an OAuth app (Settings → Developer settings → OAuth Apps) with device flow enabled, then give its client id, the one credential it needs:

```sh
OAUTH_CLIENT_ID=Ov23li... telo run https://raw.githubusercontent.com/telorun/telo/stable/examples/api-integration/telo.yaml
```

A device-flow app is a public client, so there is no secret. The grant is stored in `grants.db` in the working directory. A `404 without a device_code` from the start step means GitHub does not know that client id, or the app has device flow switched off: it answers 404 rather than naming either.

## Try this

1. Run it with no stored grant. It prints `Sign in: open <url> and enter <code>` and waits for you to approve. [Test](tests/signs-in-once-and-reuses-the-grant.yaml)
2. Approve on the other device. It prints `signed in` with the granted scopes, then `authenticated as <login>`. No step in the manifest read a token or set a header. [Test](tests/signs-in-once-and-reuses-the-grant.yaml)
3. Run it again. It prints `reusing the stored grant` and goes straight to the call, without a sign-in. [Test](tests/signs-in-once-and-reuses-the-grant.yaml)

The test runs the example twice over one grants file against a stand-in provider, reached through the example's `OAUTH_ISSUER`, `OAUTH_*_ENDPOINT` and `API_BASE_URL` variables, so it needs no account.

## How it works

`signInIfNeeded` reads the stored grant through `OAuth.GrantRead`. With none stored it starts the device grant (`OAuth.DeviceAuthorization`), prints the code, then `OAuth.DeviceToken` polls at the rate the server asked for and backs off when told to slow down. A refusal or an expired code comes back as an outcome rather than an exception: the user changing their mind is not an error.

The point worth copying is where the token is not. `OAuth.Credential` is a resource on the `HttpClient.Client`: it is asked for headers per request and refreshes on a 401, so `whoAmI` is an ordinary request with no `Authorization` header. The 401-refresh-and-retry lives in the request controller, not in this manifest. `hasRefreshToken` decides what an expiry means: with one, the credential renews it without the user; without one, the user approves again.

Grants live in a SQLite-backed `KvStoreSql.Store`, keyed by `cli-user`: one grant per user, tenant or anything else you keep separate. GitHub publishes no discovery document, so its three endpoints are variables with GitHub's values; a provider that publishes one needs only `issuer:`.

## Change it

- Point `API_BASE_URL` at another endpoint and request a different path in `whoAmI`.
- Use another provider: set `OAUTH_ISSUER` and drop the three endpoint variables so discovery fills them in.
- Swap the device grant for client credentials. Nothing below the client changes.
- Key the grant by something else than `cli-user` to keep several users apart.

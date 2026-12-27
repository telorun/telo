# How a call is sent

> Examples assume this module is imported as `Pw`.

Each call is one HTTP request to the server, described on `playwright-server`'s page about
[the wire](https://hub.telo.run/module/oci/ghcr.io/telorun/playwright-server/).

## Sent once

An operation that changes the page is sent exactly once, whatever `retry` the `Http.Client`
sets, because the server may have carried it out although its answer was lost. Reading,
opening and closing are safe to repeat and are sent as repeatable requests, so the client's policy applies to them in full.

A `retry:` written on a step performs the step again. Whether that is safe depends on the
code; which ones say that nothing ran, and the plain `retry:` that re-attempts a step written
`replay: false` after those alone, are on the `playwright` module's page about
[failures and retries](https://hub.telo.run/module/oci/ghcr.io/telorun/playwright/).

## When the request itself fails

| Code | When | Again? |
|---|---|---|
| `ERR_PLAYWRIGHT_HOST_UNREACHABLE` | no connection to the server was made | yes, nothing ran; where the client has no `baseUrl` or its own `egress` does not admit the server, it stays so until that is changed |
| `ERR_PLAYWRIGHT_HOST_REFUSED` | the server turned the request away (`data.status`) | nothing ran, but it stays so until the credential, the address or the size of the upload is changed |
| `ERR_PLAYWRIGHT_OUTCOME_UNKNOWN` | the connection was lost once the request may have been sent, the answer did not come in time or was no browser server's | only a step that may happen twice |

Every other failure is the server's, raised with its code and `data`.

## Time limits

`timeout` bounds one request, waiting in the session's queue and a replay included, and the
operation's own `timeout` is added to it:

```yaml
kind: Pw.Host
metadata: { name: browser }
client: { kind: Http.Client, baseUrl: https://browsers.acme.example/playwright }
timeout: 90s
```

- **The client's own `timeout` does not apply.** Its default of ten seconds would cut a slow
  page off.
- **Five minutes without an answer end a request** under Node.js, whatever `timeout` says.
  Split a longer wait into several.
- **Cancelling a call aborts its request**, and the server cancels the operation. A close
  that has begun is finished.

## Addresses and logs

- **A redirect is not followed.** Give the client the address the API is really at.
- **Logs and paths hold only a session's digest**, never its id.
- **Several servers behind one address** need calls routed by session, which
  `playwright-server`'s page about serving browsers describes.

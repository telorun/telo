# AlertingHttp.Manager

An `Alerting.Manager` that reaches a server over the Alertmanager v2 API, so
the operations of `alerting` (`PostAlerts`, `Silence`, `ListAlerts`, …) work
against a real Alertmanager or against another Telo application serving
[`AlertingHttp.Api`](api.md).

```yaml
kind: HttpClient.Client
metadata: { name: remote }
baseUrl: http://alertmanager.internal:9093
---
kind: AlertingHttp.Manager
metadata: { name: manager }
client: !ref remote
url: /
```

Every request is sent through the client, so its address, credential (re-asked
once on a `401`), headers, TLS, proxy, timeout, redirect limit and retry policy
apply; `url` is an absolute URL or a path joined to the client's `baseUrl`.

- Posting alerts answers each alert's id as its fingerprint.
- `Acknowledge` and `Unacknowledge` need the acknowledgements extension: a server without it (`404`, `405`, `501`) gives `ACKNOWLEDGEMENT_UNSUPPORTED`. The acknowledging actor is the one the server derives from the request, not the one the caller names.
- A refused silence (`400`) is an invalid-silence outcome; an unknown silence or alert is not-found.

Failures that are the transport's are `ERR_ALERTING_HTTP_UNAVAILABLE` (the
server cannot be reached); a status the API does not map is
`ERR_ALERTING_HTTP_REFUSED`, with `data.status`.

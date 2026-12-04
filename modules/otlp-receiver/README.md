# otlp-receiver

Receive metrics another application, or an OpenTelemetry collector, exports over
OTLP/HTTP and keep them in this application's metric store.

- `OTLPReceiver.HttpEndpoint` — a mount serving `POST /v1/metrics`: see
  [docs/http-endpoint.md](docs/http-endpoint.md).

```yaml
kind: Telo.Application
metadata:
  name: collector
imports:
  OTLPReceiver: oci://ghcr.io/telorun/otlp-receiver@<version>
  Http: oci://ghcr.io/telorun/http-server@<version>
  # a metric store, such as the SQLite one
```

Mount it on an `Http.Server` and point `store` at any `Metrics.Store`.

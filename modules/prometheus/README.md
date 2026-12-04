# prometheus

Serve an application's metrics over the Prometheus HTTP API, and read metrics
from any server that speaks it.

- `Prometheus.QueryApi` — a mount serving the query API: see
  [docs/query-api.md](docs/query-api.md).
- `Prometheus.Source` — a metric source reading a Prometheus-compatible server:
  see [docs/source.md](docs/source.md).

One import also gives the instruments, `Record` and every query kind of
[`metrics`](https://hub.telo.run/module/oci/ghcr.io/telorun/metrics/), so a
metrics front end needs one import.

```yaml
imports:
  Prometheus: oci://ghcr.io/telorun/prometheus@<version>
  Http: oci://ghcr.io/telorun/http-server@<version>
```

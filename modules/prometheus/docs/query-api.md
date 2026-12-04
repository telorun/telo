# `Prometheus.QueryApi`

> Examples assume the alias `Prometheus` for this module.

A `Telo.Mount` serving the [Prometheus HTTP API](https://prometheus.io/docs/prometheus/latest/querying/api/)
over a `Metrics.Source` (a store is one). Add it as a data source of type
Prometheus in Grafana, or query it with `promtool`.

```yaml
kind: Http.Server
metadata: { name: server }
listen: { address: 0.0.0.0, port: 9090 }
mounts:
  - path: /
    mount: { kind: Prometheus.QueryApi, source: !ref store }
```

## Endpoints

Each is served below the mount's path, as `GET` and as a form `POST`.

| Endpoint | Parameters |
| --- | --- |
| `/api/v1/query` | `query`, `time`, `lookback_delta` |
| `/api/v1/query_range` | `query`, `start`, `end`, `step`, `lookback_delta` |
| `/api/v1/series` | `match[]` (required), `start`, `end`, `limit` |
| `/api/v1/labels` | `match[]`, `start`, `end`, `limit` |
| `/api/v1/label/<name>/values` | `match[]`, `start`, `end`, `limit` |
| `/api/v1/metadata` | `metric`, `limit`, `limit_per_metric` |
| `/api/v1/query_exemplars` | `query`, `start`, `end` |
| `/api/v1/status/buildinfo` | none; the version is `0.0.0` |

Times are RFC 3339 or unix seconds; `step` is seconds or a PromQL duration. A
range query is limited to 11,000 points per series, as in Prometheus. `timeout`
is accepted and not enforced.

## Responses

The envelope is Prometheus': `{ "status": "success", "data": … }`, or
`{ "status": "error", "errorType", "error" }` with `400 bad_data` for a
parameter or PromQL syntax error, `422 execution` for an evaluation failure or a
query reading more than the source's `maxSeries` / `maxSamples`, and `500
internal`. Sample values are strings (`"NaN"`, `"+Inf"`), a label holding the
empty string is left out, and a result holding native histograms is refused.

## Names with dots

A metric recorded as `shop.orders` is written in PromQL with the quoted form,
`{"shop.orders"}`, as in Prometheus 3. Every series carries `otel_scope_name`
(and `otel_scope_version`) labels naming the module that declared it, and the
`job` and `instance` of the target that sent it (`service.namespace/service.name`
and `service.instance.id`, each absent when the sender named none). The target's
other resource attributes are the series `target_info`, which a PromQL join reads
as in Prometheus' own OpenTelemetry support.

Authentication is the mount's: write `authentication:` on the server's mount
entry.

# `Prometheus.Source`

> Examples assume the alias `Prometheus` for this module.

A `Metrics.Source` reading any server that speaks the Prometheus HTTP API — a
Prometheus, a Mimir or Thanos query front end, or another Telo application
serving `Prometheus.QueryApi`. Every `Metrics.Query`, `Evaluate`, `EvaluateRange`,
`Series`, `LabelNames`, `LabelValues`, `Metadata` and `Exemplars` takes it as
`source`.

```yaml
kind: HttpClient.Client
metadata: { name: remote }
baseUrl: https://prometheus.example.com
credential: !ref token
---
kind: Prometheus.Source
metadata: { name: remoteMetrics }
client: !ref remote
url: /
```

## Fields

- `client` — the `HttpClient.Client` every request is sent through; its headers,
  credential (re-asked once on a `401`), TLS, proxy, timeout, redirect limit and
  retry policy apply.
- `url` — where the server is reached: a path joined to the client's `baseUrl`, or
  an absolute URL. `/api/v1/…` is appended. The client's credential and headers go to
  an absolute URL only on its `baseUrl`'s origin or one of its `credentialOrigins`.
- `maxSeries`, `maxSamples` — the bounds of every metric source.

## How it reads

The raw samples of a selector come over `/api/v1/query` as a range vector, and
this application's engine evaluates the PromQL on them, so a query answers as it
does over a local store — which also means a query reads every sample of its
window from the remote.

- A remote series is read as a gauge: the API does not say a series' OTLP type,
  so `Metadata` reports `gauge` and no help or unit.
- A remote series' `otel_scope_name` and `otel_scope_version` labels are its
  instrumentation scope; a series with none has the empty scope. Its `job` and
  `instance` labels are its target, `""` when it has none; every other label is
  an attribute. A Telo query API's series therefore come back with the same
  `job`, `instance` and series digest as the store holds.
- A series holding native histograms is refused. A failed request, an answer
  that is not the API's or an error answer is `ERR_PROMETHEUS_SOURCE_UNAVAILABLE`.

# `OTLPReceiver.HttpEndpoint`

> Examples assume the alias `OTLPReceiver` for this module.

A `Telo.Mount` that accepts OTLP/HTTP metric exports and writes every data point
to a `Metrics.Store`. Mounted at `/otlp`, it serves `POST /otlp/v1/metrics`.

```yaml
kind: Http.Server
metadata: { name: server }
listen: { address: 0.0.0.0, port: 4318 }
mounts:
  - path: /otlp
    mount: { kind: OTLPReceiver.HttpEndpoint, store: !ref store, maxBodyBytes: 4194304 }
```

## Fields

- `store` — required. The `Metrics.Store` every data point is written to.
- `maxBodyBytes` — the most bytes one request may carry after decompression.
  `4194304` when omitted.

## What a request is

- The body is `application/x-protobuf` or `application/json`, optionally with
  `Content-Encoding: gzip`. JSON follows the OTLP mapping: 64-bit integers as
  strings, enumerations as integers, trace and span ids as hex.
- Gauges, sums (delta or cumulative, monotonic or not), explicit-bucket and
  exponential histograms and summaries are stored with their exemplars.
- A series belongs to the target its resource names, as Prometheus' `job` and
  `instance`: `job` is `service.namespace/service.name` (or `service.name` alone),
  `instance` is `service.instance.id`; a store identifies a series by its name, scope,
  `job`, `instance` and attributes, so two replicas reporting one metric with equal
  attributes are two series. The resource's other attributes are stored as one
  `target_info` series per target, one point per request (a retried request stores it
  once). A sender without a unique `service.instance.id` merges its replicas into one
  series, which breaks the OpenTelemetry convention — give every replica its own. A
  point attribute named `job`, `instance` or like another label the query view fills
  reads as `exported_<name>`. A series over the store's `maxSeriesPerMetric` counts only
  active series, those with a point in the last hour.

## What it answers

| Status | When |
| --- | --- |
| `200` | Everything was stored. With `partial_success.rejected_data_points` when a store refused points for its series limit per metric. |
| `400` | The body is not a valid export — an unreadable message, a sum with no temporality, a histogram whose counts do not fit its bounds. |
| `413` | The body, once decompressed, is past `maxBodyBytes`. |
| `415` | The content type is neither protobuf nor JSON. |
| `503` with `Retry-After: 1` | The store failed. The sender retries; the store keeps each point once by series and instant, so a retried request stores nothing twice. |

A failure carries a `google.rpc.Status` body in the encoding of the request.

Authentication is the mount's: write `authentication:` and `authorization:` on
the server's mount entry.

# `Otlp.MetricSink`

> Examples assume the alias `Otlp` for this module.

Exports the application's metrics to an OpenTelemetry collector's metrics
endpoint — or to another Telo application serving
[`OTLPReceiver.HttpEndpoint`](https://hub.telo.run/module/oci/ghcr.io/telorun/otlp-receiver/) — over
OTLP/HTTP. It extends the kernel's `Telo.MetricSink`, so it is listed in the root
Application's `metrics.sinks`; only a listed sink is attached.

```yaml
kind: Telo.Application
metadata:
  name: worker
imports:
  Otlp: oci://ghcr.io/telorun/otlp@<version>
metrics:
  sinks:
    - kind: Otlp.MetricSink
      endpoint: https://collector.example.com/v1/metrics
      interval: 10s
      temporalityPreference: delta
      resourceAttributes: { deployment.environment: production }
```

## Fields

| Field | Meaning |
| --- | --- |
| `endpoint` | Required. The full metrics URL, `…/v1/metrics`. |
| `headers` | Extra request headers, such as an `Authorization` token. |
| `resourceAttributes` | Attributes of the sending application, added to the ones the runtime already reports. |
| `timeout` | How long one request may take. `10s` when omitted. |
| `protocol` | `http/protobuf` (default) or `http/json`. |
| `compression` | `none` (default) or `gzip`. |
| `buffer` | How many data points wait for export. `10000` when omitted. |
| `maxExportBatchSize` | The most data points one request carries. `512` when omitted. |
| `interval`, `temporalityPreference` | The collection settings every metric sink has. |

## Delivery

- A request is retried with exponential backoff (1 s growing to 30 s, with
  jitter) after a network error or a `429`, `502`, `503` or `504`. A
  `Retry-After` header longer than the backoff is honoured.
- A request answered with another error status, or a point the receiver reports
  as rejected, is dropped and logged, never retried.
- When `buffer` is full the oldest waiting batch is dropped. Every dropped point
  is counted in `telo.sink.dropped` with its cause (`buffer_full`, `sink_error`).
- `flush` waits until everything buffered has been sent or the first batch
  fails; `close` makes one last attempt and drops what remains.
- A retried request carries the same points and instants, so a receiver that
  stores each point once by series and instant stores it once.

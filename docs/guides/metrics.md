---
slug: /build/metrics
description: "Metrics in Telo: turning metric export on with metric sinks, the dispatch and process metrics every application gets, shaping streams with views, delta or cumulative export, and recording your own counters and histograms from a controller."
---

# Metrics

Every Telo application can report how often each resource is called, how long
each call takes, how many are in flight and what the process is using — with no
SDK to install and no code. The runtime aggregates measurements in the process
and hands a batch to each metric sink at that sink's own interval.

Metrics are **off** until a metric sink is listed, and cost nothing while they
are.

## Turning it on

Add a `metrics:` block to the root Application and list its sinks — inline, or by
`!ref`, as in `logging.sinks` and `tracing.sinks`:

```yaml
kind: Telo.Application
metadata:
  name: Orders
  version: 2.1.0
metrics:
  sinks:
    - kind: Telo.LogMetricSink
      interval: 30s
```

`Telo.LogMetricSink` is built in. Every exported point becomes one log record
(event name `telo.metric`) through the logging pipeline, so metrics appear
wherever your logs already go:

```
{"msg":"telo.dispatch.duration","event_name":"telo.metric","attributes":{"telo.resource.kind":"Telo.Sequence","telo.resource.name":"placeOrder","telo.dispatch.outcome":"ok","telo.metric.type":"histogram","telo.metric.unit":"s","telo.metric.count":42,"telo.metric.sum":3.71,"telo.metric.min":0.02,"telo.metric.max":0.41,…}}
```

`interval:` is how often the sink is collected (60 seconds when omitted), and
each sink keeps its own: a console sink every minute and a collector every ten
seconds is two entries. `level:` sets the record's severity (default `info`).

`metrics:` belongs to the root Application only — `telo check` refuses it on a
library. Only the sinks the list names are attached; a metric sink declared
anywhere else receives nothing, and `telo check` warns `SINK_UNATTACHED` at it.
`{ sink, when }` attaches a sink only when `when` is true, decided at load.

## What you get without writing anything

| Metric | What it measures |
|---|---|
| `telo.dispatch.duration` | seconds per `invoke` / `run`, by resource kind, resource name and outcome (`ok`, `rejected`, `failed`, `cancelled`, `parked`), with the error code of a failed call |
| `telo.dispatch.active` | calls in flight, by resource |
| `telo.sink.dropped` | log records, spans and metric points a sink lost, by sink and cause |
| `process.cpu.time`, `process.memory.usage`, `process.memory.virtual`, `process.thread.count`, `process.open_file_descriptor.count`, `process.uptime` | the process, as OpenTelemetry names them |

Every batch names the application: `service.name` and `service.version` from its
`metadata`, and `service.instance.id`, unique to the running instance.

While [tracing](./tracing.md) is on, a measurement made inside a span carries that
span as an exemplar, so a slow `telo.dispatch.duration` bucket leads straight to
a trace of one of the calls in it.

## Delta or cumulative

A backend that sums deltas (Datadog, most push gateways) wants each export to hold
only what happened since the last; one that computes rates from totals
(Prometheus) wants running totals. Each sink says which:

```yaml
metrics:
  sinks:
    - kind: Telo.LogMetricSink
      temporalityPreference: delta
```

Under `delta`, counters and histograms report what was recorded since that sink's
previous export; an up-down counter (calls in flight) stays a running total and a
gauge is a current value either way. Two sinks never disturb each other's
numbers.

## Shaping streams with views

A view selects instruments by name — `*` and `?` as wildcards, optionally limited
to one `scope` (the module that recorded it) — and reshapes what is exported:

```yaml
metrics:
  sinks:
    - kind: Telo.LogMetricSink
  views:
    # Fewer series: keep only the resource name and the outcome.
    - instrument: telo.dispatch.duration
      attributes: [telo.resource.name, telo.dispatch.outcome]
      aggregation:
        explicitBucketHistogram: { boundaries: [0.01, 0.1, 0.5, 1, 5] }
    # A shorter name for one instrument.
    - instrument: acme.orders.placed
      name: orders
    # Nothing from this family.
    - instrument: process.*
      aggregation: { drop: {} }
```

| Key | Effect |
|---|---|
| `name`, `description` | rename one instrument's stream (not beside a wildcard) |
| `attributes` | the attribute keys kept; the rest are dropped from the series and kept on its exemplars |
| `aggregation` | exactly one of `drop`, `sum`, `lastValue`, `explicitBucketHistogram: { boundaries }`, `base2ExponentialBucketHistogram: { maxSize, maxScale }` |
| `cardinalityLimit` | the most series the stream holds (default 2000) |

A view the runtime cannot apply — two aggregations, boundaries that do not
increase, a `sum` of a gauge — is refused by `telo check` and again at start, so
a mistake never silently drops a metric.

Beyond `cardinalityLimit` distinct attribute sets, further measurements land in
one series marked `otel.metric.overflow: true`: nothing is lost, and a
user id accidentally put on an attribute cannot exhaust memory.

## Recording your own

A controller records through `ctx.meter`; its instruments are reported under the
module that declares the resource, at that module's version:

```ts
const placed = ctx.meter.createCounter("acme.orders.placed", { unit: "{order}" });
placed.add(1, { channel: "web" });

const latency = ctx.meter.createHistogram("acme.payment.duration", { unit: "s" });
latency.record(0.231);
```

Observable instruments are read once per export instead —
`ctx.meter.createObservableGauge("acme.queue.depth", (result) => result.observe(queue.size))`
— and return a registration whose `remove()` belongs in the effect chain that
registered it. Names under `telo.` are the runtime's; an instrument created twice
with a different kind or unit is refused at the second creation.

What a controller records about its own behaviour, whoever declares its resources,
goes through `ctx.controllerMeter` instead, reported under the module that declares
the kind.

A Rust controller records the same way through `ctx.meter()` and
`ctx.controller_meter()` from `telorun-sdk`
(`create_counter`, `create_histogram`, `create_observable_gauge`, …). The Rust
kernel does not export metrics yet and refuses `metrics:` at start.

From a manifest, with no controller at all, the `metrics` module declares the
same instruments (`Metrics.Counter`, `Metrics.Histogram`, `Metrics.Gauge`, …) with
a name, a unit and a closed set of attributes, and `Metrics.Record` records to
them with its inputs checked by `telo check` against the instrument. Each
instrument belongs to the module that declares it: two of one module may not share
a name, refused by `telo check` and at start, while two libraries may each declare
`cache.hits` and export two streams, one per library. A
`Metrics.StoreSink` listed under `metrics.sinks` writes the application's metrics
into a store in the same application, and `Metrics.Write` writes gauge samples
`{ labels, value }` there directly — the `samples` a `Metrics.Query` answers with, so
a query's answer recorded into a gauge has its labels checked against the gauge's
attributes before the app runs.

## Moving metrics between applications

Three modules carry metrics over the wire; none changes how an app records them.

- **Send over OTLP.** List `Otlp.MetricSink` (module `otlp`) under `metrics.sinks`
  with an `endpoint` to export to a collector, or to another Telo application.
  It batches, retries with backoff and counts what a full buffer drops in
  `telo.sink.dropped`. See [`otlp`](../../modules/otlp/docs/otlp-metric-sink.md).
- **Receive over OTLP.** Mount `OTLPReceiver.HttpEndpoint` (module `otlp-receiver`)
  on an `Http.Server` with a `store`; it serves `POST /v1/metrics` as protobuf or
  JSON and answers `503` with `Retry-After` while the store fails, so a retried
  export stores each point once. See
  [`otlp-receiver`](../../modules/otlp-receiver/docs/http-endpoint.md).
- **Read and serve over the Prometheus API.** Mount `Prometheus.QueryApi` (module
  `prometheus`) over a store so Grafana reads the app's metrics as a Prometheus
  data source, and use `Prometheus.Source` to query any Prometheus-compatible
  server with the same PromQL kinds. See
  [`prometheus`](../../modules/prometheus/docs/query-api.md).

## Series, targets and replicas

A stored series is identified by its name, scope, **target** and attributes, the
OpenTelemetry → Prometheus mapping: `job` is the resource's `service.namespace/service.name`
(or `service.name`), `instance` its `service.instance.id`. The runtime exports its own
metrics with the application as `job` and the kernel instance as `instance`, so two
replicas of one service are two series and `sum(rate(...))` adds them up. Queries
read `job` and `instance` as labels (empty when absent); the resource's other attributes
(`service.version`, `host.name`) are the series `target_info`. A sender that gives no unique
`service.instance.id` merges its replicas, and an instrument may not declare an attribute
named `job`, `instance`, `le` or one of the other labels a query adds.

## Reference

The normative contract is [`kernel/specs/metrics.md`](../../kernel/specs/metrics.md).

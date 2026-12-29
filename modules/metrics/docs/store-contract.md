# Stores, `StoreSink` and `Write`

A metrics store keeps points in the OpenTelemetry data model and answers queries
([queries.md](queries.md)). `Metrics.Source` is the read side — `maxSeries` and `maxSamples` bound what one
query may touch — and `Metrics.Store` extends it with writes: `retention` (how long
raw points are kept), `downsampling` (`[{ resolution, after, retention }]` — points
older than `after` roll up to one per `resolution` and are kept for `retention`)
and `maxSeriesPerMetric` (the most **active** series one metric may hold — series
with a point in the last hour on the store's clock; `0` is no limit).

A storage backend extends `Metrics.Store`. The module supplies no storage of its
own.

## StoreSink

`Metrics.StoreSink` is a `Telo.MetricSink` that writes the application's own
metrics into a store of the same application. List it under `metrics.sinks`:

```yaml
metrics:
  sinks:
    - { kind: Metrics.StoreSink, store: !ref metricsStore, interval: 15s }
```

It takes the sink contract's `interval` and `temporalityPreference`. Each export
batch is handed to the store in order, one at a time. If the store is slow, up to
16 batches wait and the oldest is dropped beyond that; a failed or refused write
is logged and counted in `telo.sink.dropped` (`sink_error`, `buffer_full`). The
sink never raises into the application.

## Write

`Metrics.Write` writes timestamped samples of a gauge into a store, which is what
recorded results use:

```yaml
kind: Metrics.Write
metadata: { name: writeFailureRate }
store: !ref metricsStore
instrument: !ref failureRate
```

Input `{ time, samples }`; each sample is `{ labels, value }`. `labels` is the gauge's
attributes plus an optional string `job` and `instance`, held to that set by `telo
check` as declared — a label is never converted, so text where the gauge declares an
integer is refused. `samples` is a list or a stream (`Telo.Stream`) of samples: a
listed sample is checked when the call is validated, a streamed one as `Write`
reads it, each refusal `ERR_INPUT_INVALID` naming the sample. `value` is a number, or
`NaN`, `+Inf` or `-Inf` for a non-finite one — the form a query answers with.

`Write` lifts `job` and `instance` out of the labels: they name the target the sample
is recorded under; omitted or empty, the series has none, never the writing replica's
own. It groups the samples by target into resources (`service.name` = `job`,
`service.instance.id` = `instance`, each only when non-empty), so the series it
stores round-trips exactly through the derivation below and reads back with those
`job` and `instance` labels. Output `{ accepted, duplicates, rejected }`. The same
series and instant written twice stores one point (`duplicates`); a series over the
store's `maxSeriesPerMetric` counts in `rejected`. A storage failure is
`ERR_METRICS_STORE_UNAVAILABLE`.

```yaml
- name: write
  invoke: !ref writeFailureRate
  inputs:
    time: "2026-01-01T00:00:00Z"
    samples:
      - { labels: { job: shop/api, instance: a, reason: payment }, value: 0.5 }
      - { labels: { reason: stock }, value: 0.25 }
```

**Recording a query.** A query's answer is a stream of `{ labels, value }`, the same
shape, so a kind that runs a query and writes what it answers declares its two
slots with [`outputTo`](https://telo.run/docs/extend/reference-slot-outputs): the query's
slot hands its output to the write's `samples`. `telo
check` then holds the query's labels to the gauge where the query is named — a
label the gauge does not declare, or text the gauge declares as an integer, is
refused there. A query keeping only labels the gauge declares (`by:` its
attributes, plus `job` / `instance`) is one the gauge can take; a bare selector
also carries `otel_scope_name` and `otel_scope_version`, which a gauge does not
declare.

Points written by `Write` are under the gauge's scope — the module declaring it.

## The store contract

A backend implements the TypeScript contract the module exports as
`@telorun/metrics` (`exports.code`). A store is recognised by its methods, never by
having imported the module.

```ts
interface MetricsSource {
  limits(): SourceLimits;
  readPoints(request: ReadPointsRequest, ctx?: InvokeContext): Promise<ReadPointsResult>;
  listSeries(request: ListSeriesRequest, ctx?: InvokeContext): Promise<ListSeriesResult>;
}
interface MetricsStore extends MetricsSource {
  settings(): StoreSettings;
  ingest(request: IngestRequest, ctx?: InvokeContext): Promise<IngestOutcome>;
}
```

- **`seriesToStore(request)`** is the one function that turns an `IngestRequest` into
  the series to store: the points grouped by series, each as
  `{ digest, descriptor, points }`, then the target's `target_info`. Every store MUST
  store exactly what it returns, so no two stores identify a series differently.
- **The target.** A series belongs to the target its resource names, as Prometheus'
  `job` and `instance`: `job` is `service.namespace` + `/` + `service.name` when the
  namespace is non-empty, else `service.name` (empty when there is no `service.name`);
  `instance` is `service.instance.id` (or empty); other value types are read as text.
  `targetOf(resource.attributes)` derives both. A sender without a unique
  `service.instance.id` merges its replicas into one series.
- **`target_info`.** The resource's other attributes — everything but `service.name`,
  `service.namespace` and `service.instance.id` — are stored as one gauge series named
  `target_info` per target, with the empty scope: one point of value `1` per ingest, at
  the latest `timeUnixNano` among that resource's points in the request, so a retried
  request stores it once. It is written only when the target has a `job` or an
  `instance` and the resource has at least one other attribute.
- **`IngestRequest`** is an OTLP export: `{ resource: { attributes }, scopes: [{ scope: { name, version? }, metrics }] }`.
  A metric is a sum (cumulative or delta, monotonic or not), a gauge, an explicit
  or exponential histogram, or a summary; each point carries its attributes, its
  start and end time in nanoseconds, and its exemplars. The runtime's own
  `MetricBatch` is an `IngestRequest`.
- **Idempotent ingest.** A series is identified by `seriesDigest(name, scope, target,
  attributes)` — a digest of the lower-cased name, the scope, the derived `job` and
  `instance` (never the raw resource attributes) and the attributes in canonical
  order — and a point by `pointKey(digest, timeUnixNano)`. `ingest` MUST
  store a point once however often it is sent, and report it under `duplicates`.
- **Points are stored as received.** No temporality is converted on ingest.
- **Limits.** A series that would exceed `maxSeriesPerMetric` is reported in
  `rejected` (with its `job`, `instance` and dropped point count), never stored. Only
  **active** series count: a series with a point in the last hour on the store's clock,
  so a restarted replica's series are accepted once the old instance has been silent
  for an hour. A series the store already holds is never refused.
- **Failures.** A storage failure rejects; a coded `InvokeError` passes through.
- `storeSettingsOf(resource)` and `sourceLimitsOf(resource)` read a declaration's
  settings (durations in milliseconds); `isMetricsStore` and `isMetricsSource` are
  the guards.

`Metrics.PointsPurged` is the domain event (`DomainEvents`) a backend announces
when it purges points: `{ tier, points, before }`, announced once per tier per
transaction; `points` is what that transaction removed, and a pass may announce
several per tier. The `metrics` library is
`lifecycle: shared`, so the event is one event for the whole application: a
backend announces it from the template body of its maintenance kind, inside the
purge's transaction, and an application handles it with a `Domain.Handler`
without declaring any emit. A store, being a provider, never announces.

### Reads

The query engine reads through `readPoints`; the series lookups' `Metadata` through
`listSeries`.

- **The selection.** `{ names?, matchers, startUnixNano, endUnixNano }`: the
  window is `(start, end]` in nanoseconds; `names` limits the metrics (absent: all),
  and `matchers` (`{ label, op, value }`, `op` one of `=`, `!=`, `=~`, `!~`, a regex
  being RE2 matched against the whole value) run over a series' **label view**,
  `seriesLabelView(series)` — every attribute as text, plus `job`, `instance`,
  `otel_scope_name` and `otel_scope_version`; a label with no text is absent and reads as
  the empty string. A point attribute named like a label the view fills (`__name__`,
  `job`, `instance`, `otel_scope_name`, `otel_scope_version`, and `le` on a histogram)
  appears as `exported_<name>`; instruments may not declare such an attribute
  (`METRICS_ATTRIBUTE_RESERVED`).
  A source may return more series than the matchers admit (the engine filters
  again) but never fewer. `matcherMatches` is exported for a backend filtering in
  memory.
- **What comes back.** Each series with at least one point in the window, as a
  descriptor — `name`, `scope`, `job`, `instance`, `attributes`, `unit`, `description`, `type`,
  `temporality` and `isMonotonic` as ingested — and, from `readPoints`, its points
  in the window ascending by time, exactly as ingested. No temporality is converted
  by the store.
- **Bounds.** `readPoints` takes `maxSeries` / `maxPoints` and `listSeries`
  `maxSeries`; a source that would exceed one stops and answers
  `{ series, exceeded: "series" | "points" }`, which the query raises as
  `ERR_METRICS_QUERY_TOO_LARGE`. The engine passes the source's own `limits()`.
- `toRawSeries(series)` and `sourceReader(source)` are the conversion the engine
  applies and its reader over a source, exported for a front end evaluating
  elsewhere.
- **Reads with a time limit.** A source may also implement
  `readPointsWithin(request, timeoutMs, ctx)` and `listSeriesWithin(request, timeoutMs, ctx)`
  (`MetricsBoundedReadSource`): they answer as `readPoints` and `listSeries` do, or
  `exceeded: "duration"` once `timeoutMs` has passed. By then the read has ended where it
  runs, and it ends too when the caller leaves. A source that cannot end a running read
  leaves both out. `boundsSourceReads(source)` is true where both exist; a reader that
  promises a time limit of its own refuses a source without them.

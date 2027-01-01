---
description: "v1.0 spec: the metrics signal — how a root Application turns metrics on with metric sinks, the instruments a controller records through, in-process aggregation, views, temporality, cardinality, exemplars, the runtime's own instruments and the built-in log metric sink"
---

# Telo Metrics Specification (v1.0)

## 0. Status, scope, and how to read this

This is a **runtime conformance specification**. It defines when a Telo runtime
records measurements, how it aggregates them in process, and how the aggregated
points reach the destinations an application declares. The key words **MUST**,
**MUST NOT**, **SHOULD** and **MAY** are to be interpreted as described in
RFC 2119.

**In scope:** the `metrics:` block, the instrument model a controller records
through, the aggregations, views, temporality, cardinality limits, exemplars, the
instruments the runtime records itself, the `Telo.MetricSink` contract and the
`Telo.LogMetricSink` built-in.

**Out of scope:** an OTLP exporter (a module implementing `Telo.MetricSink`),
alerting, and how a backend stores points.

**Relationship to OpenTelemetry.** The instrument kinds, the aggregations, the
point shapes and the temporalities are OpenTelemetry's metrics data model, so a
sink translates a batch to OTLP field for field. Telo departs in one place: the
instrumentation scope of an instrument is a module chosen by the runtime, never by
the controller (§9).

**Relationship to tracing and logging.** An exemplar names its span with the
identifier formats of `logging.md` §7.1, rendered as the span's exported record
renders them (`tracing.md` §3), so the two join by string equality. A metric sink
that drops points counts them as every sink counts drops (`logging.md` §10.3).

The Rust kernel does not implement the metrics signal. It MUST refuse a module
doc declaring `metrics:` with `ERR_UNSUPPORTED_MANIFEST_FEATURE` naming the field
("exporting metrics"), never run it with the points silently absent.

---

## 1. Turning metrics on

```yaml
kind: Telo.Application
metadata:
  name: Orders
  version: 2.1.0
metrics:
  sinks:
    - kind: Telo.LogMetricSink
      interval: 30s
    - sink: !ref collector
      when: !cel "variables.exportMetrics"
  views:
    - instrument: telo.dispatch.duration
      attributes: [telo.resource.name, telo.dispatch.outcome]
    - instrument: acme.queue.*
      aggregation: { drop: {} }
```

`metrics.sinks` is a list of entries of the shape `logging.sinks` and
`tracing.sinks` share (`logging.md` §12.1): a metric sink, inline or by `!ref`, or
`{ sink, when }` with `when` a boolean evaluated at load (any other result refused
as `ERR_MANIFEST_VALIDATION_FAILED`). The block is evaluated once at load with
`variables`, `secrets`, `ports` and `needs` in scope; a module call there is
`FUNCTION_CALL_UNBOUND`.

- The runtime attaches **exactly the sinks the list names** whose entry holds,
  each right after it is created (an instance an import exports once the graph is
  up). A metric sink declared and not listed receives nothing, and `telo check`
  warns `SINK_UNATTACHED` at it.
- Metrics are **on** while at least one metric sink is attached. Otherwise they
  are **off**: a recording returns before reading its arguments, and no series,
  timer or callback run exists. An application whose listed sinks are all
  unattached records exactly as one with no `metrics:` block.
- `metrics:` is a **root-Application** key. A `Telo.Library` declaring it is
  refused by `telo check` and by the runtime, as a schema violation of the
  library document.

## 2. Instruments

A controller creates instruments through `ctx.meter` or `ctx.controllerMeter` (§9). The seven kinds are
OpenTelemetry's:

| Kind | Records | Default aggregation |
|---|---|---|
| counter | `add(v)`, `v ≥ 0` | sum, monotonic |
| up-down counter | `add(v)` | sum, non-monotonic |
| histogram | `record(v)` | explicit bucket histogram |
| gauge | `record(v)` | last value |
| observable counter | a callback observing the cumulative total | sum, monotonic |
| observable up-down counter | a callback observing the current total | sum, non-monotonic |
| observable gauge | a callback observing the current value | last value |

Every measurement carries an attribute set, a map of string keys to scalars or
homogeneous lists of scalars.

**Identity.** An instrument is identified by its scope, its name (compared
case-insensitively) and its kind and unit. Creating one a second time with the
same identity returns the same instrument. A name already held — by any scope —
with another kind or unit MUST be refused with `ERR_METRIC_INSTRUMENT_CONFLICT`,
naming both scopes, kinds and units, when the second is created, whether metrics
are on or off: turning metrics on never uncovers a conflict.

**The `telo.` prefix is reserved** for the runtime's own instruments (§6); a
controller creating an instrument under it is refused with
`ERR_METRIC_INSTRUMENT_CONFLICT`.

**A measurement no aggregation can take** — a non-finite value, a negative value
added to a counter — is dropped, and the runtime logs one warning per instrument
(`telo.metric.measurement_refused`, `telo.metric.name`). It is never thrown into
the controller.

**Observable callbacks** run once per collection (§5), each collection running
every callback once whatever the number of sinks collecting. A callback that
throws or rejects contributes nothing to that collection and is logged as an
error (`telo.metric.callback_failed`). A registration's `remove()` is its inverse:
a controller places it in the chain of the effect that registered the callback.

## 3. Aggregations

The `telo://manifest#/$defs/MetricAggregation` fragment names exactly one of:

- `drop: {}` — the stream records nothing and exports nothing.
- `sum: {}` — the sum of the measurements (an observable's observed totals).
- `lastValue: {}` — the latest measurement (observation).
- `explicitBucketHistogram: { boundaries }` — count, sum, min, max and one count
  per bucket; bucket *i* holds values in `(boundaries[i-1], boundaries[i]]`, the
  first `(-∞, boundaries[0]]`, the last `(boundaries[n-1], +∞)`. Without a view,
  a histogram's boundaries are its `advice.explicitBucketBoundaries`, else
  OpenTelemetry's defaults `[0, 5, 10, 25, 50, 75, 100, 250, 500, 750, 1000, 2500,
  5000, 7500, 10000]`.
- `base2ExponentialBucketHistogram: { maxSize, maxScale }` — count, sum, min,
  max, a zero count and positive and negative buckets at a scale; bucket *i* at
  scale *s* holds `(2^(i·2^-s), 2^((i+1)·2^-s)]`. Recording starts at `maxScale`
  (default 20) and the scale is lowered whenever one sign's buckets would exceed
  `maxSize` (default 160), merging neighbouring buckets.

An aggregation applies to the instrument kinds OpenTelemetry allows: `drop` to
all; `sum` to counters, up-down counters, histograms and the two observable sums;
`lastValue` to gauges and observable gauges; both histograms to counters and
histograms.

## 4. Views

`metrics.views` is a list; each entry selects instruments and says how each
selected instrument's stream is shaped.

| Key | Meaning |
|---|---|
| `instrument` | required; an instrument name, `*` matching any run and `?` one character |
| `scope` | the instrumentation scope's name the instrument must have |
| `name` | the stream's name; only beside an `instrument` without wildcards |
| `description` | the stream's description |
| `attributes` | the attribute keys the stream keeps; every other key is dropped from the series (and kept on its exemplar, §7) |
| `aggregation` | one aggregation (§3) |
| `cardinalityLimit` | the most series the stream holds (§8), default 2000 |

An instrument no view selects has one stream with its defaults. Every view
selecting an instrument makes one stream of it, so two views make two; a view
whose aggregation is `drop` makes none.

A runtime MUST refuse a view it cannot apply — `METRIC_VIEW_INVALID` from
`telo check`, `ERR_METRIC_VIEW_INVALID` at load — for:

- an `aggregation` naming no aggregation or more than one;
- explicit bucket boundaries that are not strictly increasing;
- `name` beside an `instrument` with a wildcard;
- an aggregation one of the runtime's own instruments (§6) the view selects
  cannot take (§3).

`telo check` judges literal values; a value an expression computes is judged at
load. An instrument a controller creates is judged against the views when it is
created, and an aggregation its kind cannot take is refused there with
`ERR_METRIC_VIEW_INVALID`.

## 5. Export

### 5.1 `Telo.MetricSink`

The abstract every metric sink extends, itself extending `Telo.Sink`. Its schema adds:

- `interval` — a `Telo.Duration` greater than zero: how often the runtime collects
  for this sink. Absent, 60 seconds.
- `temporalityPreference` — `cumulative` (default) or `delta`.

The instance IS the sink: `write(batch)`, `flush()`, `flushSync()`, `close()`. A
batch is `{ resource: { attributes }, scopes: [{ scope: { name, version? },
metrics }] }`, each metric `{ name, description, unit, type, points }` with `type`
one of `sum` (with `isMonotonic` and `temporality`), `gauge`, `histogram` and
`exponentialHistogram` (each with `temporality`). Every point carries its
attributes, `startTimeUnixNano`, `timeUnixNano` and its exemplars.

**Timestamps.** Every `startTimeUnixNano`, `timeUnixNano` and exemplar `timeUnixNano` is read from the kernel instance's clock — the instant `clock.now` and a controller's current instant read, so it is shifted by `TELO_HOST_CLOCK_START` like everything else a controller reads (logs and spans keep the host's real time, `logging.md`, `tracing.md`). A runtime MUST NOT stamp a point later than that clock's current reading at collection, except that its stamps never decrease: while the clock's wall reading has stepped backwards they hold at the last stamp issued. Each collection's `timeUnixNano` MUST be greater than the previous collection's on the same runtime, so two collections never share a point identity, and a point's `startTimeUnixNano` is never later than its `timeUnixNano`. A runtime MUST refuse to attach a metric sink while its clock reads before 1970-01-01T00:00:00Z, with `ERR_CLOCK_START_INVALID` naming `TELO_HOST_CLOCK_START`, since a point's time is unsigned nanoseconds since the Unix epoch.

- Each attached sink is collected **at its own interval**, by a timer on the
  kernel instance's clock that never keeps the process alive. A collection still running when the next is due is not
  overlapped. A batch holding no point is not written.
- **Temporality.** For a `delta` sink, the points of counters, observable
  counters and histograms are what was recorded since that sink's previous
  collection, and a series that recorded nothing has no point. Up-down counters
  and their observable twin stay cumulative, and a gauge has no temporality. For a
  `cumulative` sink every point is the total since its series started. One sink's
  collections never change another's points.
- **Detaching** a sink — at teardown, or a reconcile — collects for it once more
  before it is flushed, so the last interval reaches it. At teardown every
  metric sink is collected and flushed before any resource is unwound, so a
  sink unwound last still writes into what it holds (a store's connection).
- `write` MUST NOT throw. If it does, the runtime logs the failure and counts the
  batch's points as dropped with cause `sink_error` (§6).

### 5.2 `Telo.LogMetricSink`

The built-in metric sink every runtime can offer with no collector. Each point of
each batch becomes one log record through the logging pipeline at the sink's
`level` (default `info`), with `event_name` `telo.metric`, the metric's name as
the message, and as attributes the point's own attributes plus `telo.metric.name`,
`telo.metric.type`, `telo.metric.unit`, `telo.metric.scope`,
`telo.metric.temporality` (when the type has one) and the value: `telo.metric.value`
for a sum or gauge; `telo.metric.count`, `telo.metric.sum`, `telo.metric.min`,
`telo.metric.max` and the buckets (`telo.metric.bucket_counts` +
`telo.metric.bounds`, or `telo.metric.scale`, `telo.metric.zero_count`,
`telo.metric.positive`, `telo.metric.negative`) for a histogram; and
`telo.metric.exemplar_trace_ids` when the point has exemplars.

## 6. The runtime's instruments and the resource

Every batch's resource carries `service.name` (the root Application's
`metadata.name`), `service.version` (its `metadata.version`, when declared) and
`service.instance.id` (the kernel instance's id).

The runtime records, under the scope `telo`:

| Instrument | Kind | Unit | Attributes |
|---|---|---|---|
| `telo.dispatch.duration` | histogram, boundaries `[0.005, 0.01, 0.025, 0.05, 0.075, 0.1, 0.25, 0.5, 0.75, 1, 2.5, 5, 7.5, 10]` | `s` | `telo.resource.kind`, `telo.resource.name`, `telo.dispatch.outcome` (`ok`, `rejected`, `failed`, `cancelled`, `parked`), `error.type` when it failed, by the rule of `tracing.md` §3 |
| `telo.dispatch.active` | up-down counter | `{dispatch}` | `telo.resource.kind`, `telo.resource.name` |
| `telo.sink.dropped` | counter | `{record}` | `telo.sink.id`, `telo.sink.drop_cause` (`logging.md` §10.3's causes) |
| `process.cpu.time` | observable counter | `s` | `cpu.mode` (`user`, `system`) |
| `process.memory.usage` | observable up-down counter | `By` | |
| `process.memory.virtual` | observable up-down counter | `By` | |
| `process.thread.count` | observable up-down counter | `{thread}` | |
| `process.open_file_descriptor.count` | observable up-down counter | `{file_descriptor}` | |
| `process.uptime` | observable gauge | `s` | |

A dispatch is every `invoke` and `run` the runtime dispatches (`tracing.md` §2),
its duration measured from the dispatch gate to its end on the kernel instance's
clock, along its monotonic timeline. A process value the
platform does not expose is left out of the batch, never reported as zero.

## 7. Exemplars

While tracing is on, a measurement made inside a span carries that span as an
exemplar: `{ value, timeUnixNano, traceId, spanId, filteredAttributes? }`, the ids
rendered as the span's exported record renders them and `filteredAttributes`
holding what a view's `attributes` dropped. A `telo.dispatch.duration`
measurement is exemplified by its own dispatch's span. A sum or last value keeps
the latest exemplar per point, an explicit histogram the latest per bucket, an
exponential histogram the latest. With tracing off no exemplar is recorded.

## 8. Cardinality

A stream holds at most its `cardinalityLimit` series (default 2000). A
measurement whose attribute set would add a series beyond the limit is recorded
into one overflow series whose only attribute is `otel.metric.overflow: true`, so
no measurement is lost and the stream's memory is bounded.

## 9. The controller surface

**The scope rule.** An instrument belongs to a module: its scope is that module's
`metadata.name`, with its `metadata.version` when declared. `ctx.meter` creates
instruments under the scope of the module that declares the RESOURCE — what the
resource's author declared it to measure, so two libraries each declaring an
instrument of one name export two streams, one per library, and a library imported
twice exports one. `ctx.controllerMeter` creates them under the scope of the module
that declares the resource's KIND — what a controller records about its own
behaviour, whoever declares its resources. The meter's `scope` is the scope it
creates under. Two instruments one module declares may not share a name (the
module's own concern: a module refusing it statically and at creation does so with
its own code); two modules may.

Both meters offer `createCounter`, `createUpDownCounter`, `createHistogram`, `createGauge` (each
`(name, { unit?, description?, advice? })`) and `createObservableCounter`,
`createObservableUpDownCounter`, `createObservableGauge` (each `(name, callback,
options?)`, returning a registration whose `remove()` is its inverse). Recording
costs nothing while metrics are off. The types are exported from `@telorun/sdk`
together with the batch shapes and `MetricSinkInstance`.

Across the controller protocol the meter is the six `Meter.*` messages of
generation `telo-11` (`kernel/specs/controller-protocol.md` §9.5): an instrument's
identity is checked at `Meter.Create` whether metrics are on or not, a measurement
is the notification `Meter.Record`, `Meter.Create`'s `scope` (`module` |
`controller`) names which of the two meters creates it, and `Meter.Enabled` tells
the session whether any metric sink is attached, so a host sends no measurement
while none is. A Rust controller reaches the meters as `ResourceContext::meter()` /
`controller_meter()` (`telorun-sdk`): over napi they are the Node kernel's
`ctx.meter` / `ctx.controllerMeter`, a refusal reaching the controller under
its own code. Under the Rust kernel, which refuses `metrics:` (§0), each is a meter
whose instruments record nothing and which checks no identity.

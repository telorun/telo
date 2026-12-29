# Metrics

`metrics` — application metrics as declarations. An author declares an instrument
(a counter, an up-down counter, a histogram or a gauge) with a name, a unit and a
closed set of attributes, records measurements to it from any workflow, and
declares observable instruments the runtime reads on every collection. The same
application's metrics can flow into a store, written to it by `Metrics.StoreSink`,
and be queried there with PromQL written as a tree.

The module is named `Metrics` and imported as `Metrics`. The runtime's
metrics signal itself — `metrics:` on the Application, `Telo.MetricSink`, the
dispatch and process instruments — is described in the
[metrics guide](https://telo.run/docs/guides/metrics).

```yaml
imports:
  Metrics: oci://ghcr.io/telorun/metrics@0.1.0
```

## Why use this

- **A measurement is checked before the app runs.** `Metrics.Record` takes
  `{ value, attributes }` typed from its instrument: an attribute the instrument
  does not declare, a value outside an attribute's allowed set and a negative
  value for a counter or histogram are refused by `telo check`.
- **A name is an identity.** An instrument's `name` is what stores and exporters
  see, independent of the resource's own name; the `telo.` prefix belongs to the
  runtime.
- **Observable values need no loop.** A queue depth or a pool size is an
  `observe` operation the runtime calls once per collection, answering `{ measurements }`.
- **One path into a store.** `Metrics.StoreSink` hands each export batch to a
  store in the same application; `Metrics.Write` writes timestamped gauge samples,
  each `{ labels, value }`, as a list or a stream — the `samples` a query
  answers with, so a query's answer can be recorded into a gauge whose attributes
  `telo check` holds its labels to.
- **Every PromQL query, as data.** `Metrics.Query` declares a query as its syntax
  tree, naming instruments by `!ref`; every Prometheus function, operator and
  modifier is evaluated over the stored points, cumulative and delta alike, and a
  query reading past the store's bounds is refused rather than answered partially.

## Kinds

| Name | What it is |
| --- | --- |
| [`Metrics.Counter`](docs/instruments.md#counter) | Monotonic count; values are never negative. |
| [`Metrics.UpDownCounter`](docs/instruments.md#updowncounter) | A count that rises and falls. |
| [`Metrics.Histogram`](docs/instruments.md#histogram) | Distribution of non-negative values; `boundaries` is advisory. |
| [`Metrics.Gauge`](docs/instruments.md#gauge) | Latest value per attribute set. |
| [`Metrics.ObservableCounter`, `Metrics.ObservableUpDownCounter`, `Metrics.ObservableGauge`](docs/instruments.md#observable-instruments) | Instruments the runtime reads through an `observe` operation. |
| [`Metrics.Record`](docs/instruments.md#recording) | Records one `{ value, attributes }` to a synchronous instrument. |
| `Metrics.Instrument`, `Metrics.SynchronousInstrument`, `Metrics.ObservableInstrument` | Abstracts the instruments specialize. |
| [`Metrics.Source`, `Metrics.Store`](docs/store-contract.md) | Abstracts: the read side, and a store that also accepts points. A backend extends them. |
| [`Metrics.StoreSink`](docs/store-contract.md#storesink) | A `Telo.MetricSink` writing the application's metrics into a store. |
| [`Metrics.Write`](docs/store-contract.md#write) | Writes gauge samples `{ labels, value }` at an instant into a store, `job` / `instance` labels naming the target. |
| [`Metrics.Query`](docs/queries.md) | A declared query, evaluated at the instant each call names. |
| [`Metrics.Evaluate`, `Metrics.EvaluateRange`](docs/queries.md#kinds) | Evaluate a query given per call, at an instant or over a range. |
| [`Metrics.Series`, `Metrics.LabelNames`, `Metrics.LabelValues`, `Metrics.Metadata`, `Metrics.Exemplars`](docs/queries.md#kinds) | The series lookups, answering as the Prometheus API does. |
| `Metrics.RuntimeCounter`, `Metrics.RuntimeUpDownCounter`, `Metrics.RuntimeHistogram` | The kinds of the runtime's own instruments, whose `name` starts with `telo.`. Declaring one records nothing: a query normally references `Metrics.dispatchDuration`, `Metrics.dispatchActive` or `Metrics.sinkDropped`. |

Exported instances: `Metrics.dispatchDuration` (a histogram),
`Metrics.dispatchActive` (an up-down counter) and `Metrics.sinkDropped` (a counter)
describe the runtime's own instruments so queries can name them;
`Metrics.Expression` is the query tree's shape; and `Metrics.PointsPurged` is the
domain event a store's maintenance announces when it purges points. The library is
`lifecycle: shared`: every import reaches one instance, so that event is one event
whichever backend announces it.

## Example

```yaml
imports:
  Metrics: ../../modules/metrics
---
kind: Metrics.Counter
metadata: { name: ordersFailed }
name: shop.orders.failed
unit: "{order}"
description: Orders whose checkout failed.
attributes:
  kind: Telo.JsonSchema
  schema:
    type: object
    additionalProperties: false
    required: [reason]
    properties: { reason: { enum: [payment, stock, timeout] } }
---
kind: Telo.Sequence
metadata: { name: recordCheckoutFailure }
inputType:
  kind: Telo.JsonSchema
  schema:
    type: object
    required: [reason]
    properties: { reason: { enum: [payment, stock, timeout] } }
steps:
  - name: count
    invoke: { kind: Metrics.Record, instrument: !ref ordersFailed }
    inputs: { value: 1, attributes: { reason: !cel "inputs.reason" } }
```

## Diagnostics

`METRICS_INSTRUMENT_RESERVED` (a `RESOURCE_RULE_VIOLATED` rule) and its runtime
twins `ERR_METRICS_INSTRUMENT_RESERVED`, `ERR_METRICS_INSTRUMENT_NAME_DUPLICATE`,
`ERR_METRICS_STORE_UNAVAILABLE`, `ERR_METRICS_QUERY_TOO_LARGE`,
`ERR_METRICS_EXPRESSION_INVALID` and `ERR_METRICS_COMPONENT_INVALID` are listed in the
[diagnostics reference](https://telo.run/docs/reference/diagnostics).

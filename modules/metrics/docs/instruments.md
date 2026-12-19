# Instruments and recording

An instrument is a declaration of something an application measures. It has a
`name`, the identity every store and exporter knows it by (independent of the
resource's own name), a `unit` in UCUM, a `description`, and `attributes`: the
JSON Schema of the labels a measurement carries.

```yaml
kind: Metrics.Counter
metadata: { name: ordersFailed }
name: shop.orders.failed
unit: "{order}"
attributes:
  kind: Telo.JsonSchema
  schema:
    type: object
    additionalProperties: false
    required: [reason]
    properties: { reason: { enum: [payment, stock, timeout] } }
```

`attributes` is a `Telo.JsonSchema`, inline as above or a `!ref` to a named one.
Write it closed (`additionalProperties: false`) so that an attribute nobody
declared is refused; each property is a string, number or boolean, or a list of
one of them. Omitted, a measurement carries no attributes.

An instrument is created on the application's meter when the resource
initializes, under the scope of the module that declares it — its name, and its
version when declared. Two libraries each declaring `cache.hits` therefore export
two streams, one per library, and a library imported twice exports one. Recording
costs nothing while the application lists no metric sink under `metrics.sinks`.

## Names

- `name` starts with a letter and holds letters, digits and `_ . / -`; dotted
  lower-case (`shop.orders.failed`) is the convention.
- Names compare case-insensitively. Two instruments one module declares with one
  name — its own documents, `include:` partials and `with:` members — are refused:
  `telo check` reports `METRICS_INSTRUMENT_NAME_DUPLICATE` at both, and the
  controller refuses the second created (`ERR_METRICS_INSTRUMENT_NAME_DUPLICATE`),
  which also covers what `telo check` cannot see: a kind extending an instrument
  through `base:` and a computed name. Two modules may each declare a name.
- The same name with another type or unit is refused by the runtime across the
  whole application (`ERR_METRIC_INSTRUMENT_CONFLICT`).
- The `telo.` prefix is the runtime's own: `telo check` reports
  `METRICS_INSTRUMENT_RESERVED` and the controller `ERR_METRICS_INSTRUMENT_RESERVED`.

## Synchronous instruments

Recorded as things happen, with `Metrics.Record`.

### Counter

A monotonic sum. A recorded value is never negative: a negative literal is refused
by `telo check`, a computed one is dropped by the runtime with one warning.

### UpDownCounter

A sum that rises and falls; each recorded value is added, positive or negative.

### Histogram

A distribution of non-negative values kept as bucket counts, sum, minimum and
maximum. `boundaries` is an advisory list of strictly increasing upper bounds; an
application's `metrics.views` can override it.

### Gauge

The latest value per attribute set.

## Observable instruments

`ObservableCounter`, `ObservableUpDownCounter` and `ObservableGauge` name an
`observe` operation: any `Telo.Operation` answering `{ measurements }` (a task is refused), so a `Telo.Sequence`
over a SQL query can report a queue depth. The runtime calls it with no inputs once
per collection, and `measurements` is `[{ attributes, value }]`, one entry per
attribute set. An observable counter and up-down counter report their total, an
observable gauge its current value.

```yaml
kind: Metrics.ObservableGauge
metadata: { name: queueDepth }
name: shop.queue.depth
unit: "{message}"
attributes:
  kind: Telo.JsonSchema
  schema:
    type: object
    additionalProperties: false
    required: [queue]
    properties: { queue: { type: string } }
observe: !ref depths
```

where `depths` answers `{ measurements: [{ attributes: { queue: orders }, value: 3 }] }`.

`observe` is called by the runtime outside any request. A failure is logged by the
runtime and the collection's observations from it dropped.

## Recording

`Metrics.Record` takes `{ value, attributes }` and records them to the
`instrument` it names:

```yaml
- name: count
  invoke: { kind: Metrics.Record, instrument: !ref ordersFailed }
  inputs: { value: 1, attributes: { reason: payment } }
```

Its inputs are typed from the instrument, so `telo check` refuses, at the line that
writes them:

- an attribute the instrument does not declare;
- a value outside an attribute's declared `enum` (or any other keyword);
- a negative literal for a counter or histogram.

A value a step computes is held to the same contract when the call is made. Record
returns `null`.

## The runtime's own instruments

`Metrics.dispatchDuration`, `Metrics.dispatchActive` and `Metrics.sinkDropped` are
exported instances describing `telo.dispatch.duration`, `telo.dispatch.active` and
`telo.sink.dropped`: their names, units and attributes. The runtime records them;
the instances record nothing, so that a query can reference them with `!ref`.

## What it does not do

- A duplicate name through a `base:` child or a computed name is caught when the
  application starts, not by `telo check`.
- `attributes` closed-ness is the author's: an open schema accepts any attribute.
- Within an `observe` answer, attribute values are not checked against the
  instrument's attribute schema.

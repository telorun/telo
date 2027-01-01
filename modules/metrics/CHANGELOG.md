# Changelog

## 0.4.0 - 2026-12-31
### Added
* Metrics can be read over a span of the caller's own and under a time limit, and a query reading a histogram whole is now refused.

  - `range: window` in a `Metrics.Expression` is the caller's window; `Metrics.Query` refuses it (`METRICS_RANGE_INVALID`).
  - `evaluateInstant` takes a `window`, and `windowSelections` answers what an expression reads over one.
  - `Metrics.RuntimeCounter`, `RuntimeUpDownCounter` and `RuntimeHistogram` are exported, and their `name` must start with `telo.`.
  - A source may implement `readPointsWithin` and `listSeriesWithin`, which end at a time limit; `boundsSourceReads` tells a source that has both.
  - A cumulative sample whose series started after the previous sample counts in full, as after a reset.
  - A histogram nothing reduces is refused (`METRICS_HISTOGRAM_NOT_REDUCED`): read a `component` or use `histogram_quantile`.

## 0.3.1 - 2026-12-29
### Fixed
* The controller holds no comment and is ASCII, so Node keeps it in memory at one byte per character; the license notices of the code it inlines ship as `<path>.LEGAL.txt` beside it.

## 0.3.0 - 2026-12-21
### Added
* Observable instruments take an operation as what they observe.

  - Breaking: an observable instrument's `observe` takes a `Telo.Operation` and refuses a task; point it at an operation.

  - Requires the telo release that reads a kind's role from `extends:`; an older runtime refuses it with MODULE_REQUIRES_NEWER_RUNTIME.

## 0.2.0 - 2026-12-07
### Added
* A new metrics module: Metrics.Counter, UpDownCounter, Histogram and Gauge declare an instrument by a durable name, unit and closed attribute set, and Metrics.Record records to it with inputs typed from the instrument, so telo check refuses an undeclared attribute, a value outside an attribute's allowed set and a negative count. ObservableCounter, ObservableUpDownCounter and ObservableGauge are read through an observe invocable on every collection. A telo.-prefixed name is refused. Metrics.Store and Metrics.Source are the abstracts a storage backend extends, with the store write contract exported as @telorun/metrics; Metrics.StoreSink writes the application's own metrics into a store and Metrics.Write writes gauge samples.
* A query's labels are known from its tree: every label name in it (by, without, on, ignoring, group labels, a matcher, a { label } argument inside a call's args) must be one its operand carries, refused by telo check and when the query is created (ERR_PROPERTY_NAME_UNDECLARED); a Metrics.Query's output labels are typed from the tree, so a reader of a label the query drops is refused; component on a non-histogram is refused by telo check too, and a counter function over a gauge (or the reverse) warns.
* A query's labels are typed as text, whatever an instrument's attributes declare, and `Metrics.Query` gives each sample every label its type requires, as `""` when it was recorded empty; an optional label may be absent.
* A stored series is identified by its name, scope, target and attributes: job (service.namespace/service.name) and instance (service.instance.id) are labels of every series, so two replicas of one service are two series and sum(rate(...)) adds them up, and the resource's other attributes are one target_info series per target. A point attribute named like a label the view fills reads as exported_<name>, and an instrument declaring one is refused. maxSeriesPerMetric counts only series with a point in the last hour, and a Metrics.Write sample's optional job and instance labels name the target it is stored under.
* Every metrics read operation answers an object that can grow: Metrics.Query and Evaluate answer { samples } (the stream), EvaluateRange, Series and Exemplars answer { series }, LabelNames { names } and LabelValues { values }, and an observable instrument's observe answers { measurements: [{ attributes, value }] } from any executable, so a Telo.Sequence over SQL can report a queue depth. Breaking: read steps.<name>.result.samples (and .series, .names, .values) instead of the bare list or stream, and wrap an observe value in { measurements }.
* Instruments belong to the module that declares them: two instruments one module declares with one name are refused by `telo check` (`METRICS_INSTRUMENT_NAME_DUPLICATE`) as well as at start, while two libraries may each declare one name and export a stream each. A query naming an instrument by `!ref` matches only that instrument's scope, and `Metrics.Write` writes under the gauge's scope rather than `Metrics`. Breaking for a query or dashboard reading these series by `otel_scope_name: Metrics`.
* Metrics can be queried with PromQL written as its syntax tree, Metrics.Expression, naming instruments by reference: Metrics.Query evaluates a declared query at an instant, Metrics.Evaluate and Metrics.EvaluateRange evaluate one given per call, and Metrics.Series, LabelNames, LabelValues, Metadata and Exemplars answer as the Prometheus API does. Every Prometheus 3.5 function, operator, modifier and subquery is supported, native histograms included, over points stored as received in either temporality, held to Prometheus' own test data. A query past the source's maxSeries or maxSamples raises ERR_METRICS_QUERY_TOO_LARGE, one failing at evaluation ERR_METRICS_EXPRESSION_INVALID, and a component of a non-histogram ERR_METRICS_COMPONENT_INVALID. The store contract gains readPoints and listSeries, and @telorun/metrics exports the PromQL parser, printer and evaluator. The runtime's own instruments are now Metrics.RuntimeCounter, RuntimeUpDownCounter and RuntimeHistogram under the Metrics.RuntimeInstrument abstract, and an instrument's attributes default to the closed empty set.
* Metrics.PointsPurged is announced once per tier per purge transaction: points is what that transaction removed, and one maintenance pass may announce several events for a tier.
* Metrics.Write takes { time, samples } where each sample is { labels, value }: labels are the gauge's attributes plus an optional job and instance naming the target, and value is a number or NaN, +Inf or -Inf, so a query's answer is written as it is answered. samples is a list or a stream, a streamed sample checked as it is read (ERR_INPUT_INVALID). A kind handing a query's answer to Write through outputTo has the query's labels held to the gauge by telo check. Breaking: a sample's job, instance and attributes keys are gone; write { labels: { job, instance, <attribute>: ... }, value } instead.
* The metrics library is lifecycle: shared, so PointsPurged is one event for the whole application whichever store backend announces it and wherever it is handled.
* The package exports metadataOf, exemplarsOf, seriesInWindow, selectorsOf and parsePromDuration, so a query front end reuses the engine's series, metadata and exemplar answers.

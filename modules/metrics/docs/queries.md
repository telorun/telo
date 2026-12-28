# Queries

A metrics query is PromQL, the Prometheus query language — every function,
operator, modifier and subquery of Prometheus 3.5, native histograms included —
written in a manifest as its syntax tree, `Metrics.Expression`. PromQL text exists
only where a person types it (an HTTP query API, a UI's text mode); the module's
parser and printer turn one into the other.

```yaml
kind: Metrics.Query
metadata: { name: checkoutErrorRate }
source: !ref metricsStore
expr:
  binary: /
  left:
    aggregate: sum
    expr: { call: rate, args: [{ range: 5m, selector: { metric: !ref ordersFailed } }] }
  right:
    aggregate: sum
    expr: { call: rate, args: [{ range: 5m, selector: { metric: !ref ordersPlaced } }] }
```

is `sum(rate({"shop.orders.failed"}[5m])) / sum(rate({"shop.orders.placed"}[5m]))` — a dotted name is quoted, as in Prometheus 3.

## The tree

A node is one of these shapes; each follows the Prometheus parser's node of the
same role.

| Node | Shape | PromQL |
| --- | --- | --- |
| number | `0.5`, or `{ number: Inf \| -Inf \| NaN }` | `0.5`, `Inf` |
| string | `{ string: "text" }` | `"text"` |
| label name | `{ label: "name" }`, a call argument only | `"name"` as `label_replace`'s source, `label_join`'s sources, `sort_by_label`'s labels |
| selector | `{ metric?, matchers?, component?, offset?, at? }` | `metric{a="b"} offset 5m @ 100` |
| range | `{ range, selector }` | `metric[5m]` |
| call | `{ call, args }` | `rate(…)` |
| aggregation | `{ aggregate, by? \| without?, param?, expr }` | `topk by (a) (3, …)` |
| binary | `{ binary, left, right, bool?, on? \| ignoring?, group? }` | `a / on (x) group_left (y) b` |
| negation | `{ negate }` | `-…` |
| subquery | `{ subquery, range, step?, offset?, at? }` | `…[1h:5m]` |

- **`metric`** is an instrument (`!ref ordersFailed`) or a metric's name as stores
  hold it (`shop.orders.failed`). An instrument reference also matches the
  instrument's scope — the module declaring it, by name and version — so two
  libraries' `cache.hits` stay apart; a name matches every scope. `Metrics.Evaluate`,
  `EvaluateRange` and `Exemplars` take the tree as input, where `metric` is a name.
- **`matchers`** are `{ label, op, value }` with `op` one of `=`, `!=`, `=~`, `!~`;
  a regex is RE2 and matches the whole value. A selector holds a `metric`, matchers
  or both.
- **`component`** (`bucket`, `count`, `sum`) reads an explicit histogram's or a
  summary's classic series: `{ metric: !ref latency, component: bucket }` is
  `latency_bucket`. Only a histogram has them: on any other instrument the query is
  refused by `telo check` and when created (`ERR_METRICS_COMPONENT_INVALID`).
- **A histogram read whole** (no `component`) answers histograms, not numbers, so
  something above its selector must reduce it: `histogram_quantile`, `_fraction`,
  `_count`, `_sum`, `_avg`, `_stddev`, `_stdvar`; `count_over_time`,
  `present_over_time`, `changes`, `resets`, `absent`, `absent_over_time`,
  `timestamp`, `ts_of_last_over_time`; the aggregations `count`, `group`,
  `count_values`; or standing on the right of `and` / `unless`. Anything else is
  refused by `telo check` (`METRICS_HISTOGRAM_NOT_REDUCED`) and when created
  (`ERR_METRICS_HISTOGRAM_NOT_REDUCED`). Where `metric` is a name, the query fails
  at evaluation instead (`ERR_METRICS_EXPRESSION_INVALID`).
- Durations (`range`, `offset`, `step`) are `Telo.Duration` values: written in a
  manifest as a duration's text (`300s`) or integer milliseconds and decoded where
  written, on a wire as text, which the receiving route decodes by its declared
  schema. A query reads a duration only as a duration value; anything else is
  `ERR_METRICS_EXPRESSION_INVALID` naming the node (`expr.args[0].range`). An
  `offset` may be negative. `at` is Unix seconds, `start` or `end`.
- **`group`** is `{ side: left | right, labels }` — `group_left (labels)` /
  `group_right (labels)`.
- A label-name argument is `{ label }`, a destination label or any other text
  `{ string }`: `label_replace(v, "dst", "$1", "src", "(.*)")` is
  `{ call: label_replace, args: [v, { string: dst }, { string: $1 }, { label: src }, { string: "(.*)" }] }`.

## Ranges written `window`

A range may be written `window` instead of a duration: `{ range: window, selector }`.
It stands for the span of whoever evaluates the query, such as a dataset's time
bucket. A query evaluated at one instant has none: `Metrics.Query` refuses it
(`METRICS_RANGE_INVALID`), and `Evaluate`, `EvaluateRange`, `Exemplars` and the
text printer answer `ERR_METRICS_EXPRESSION_INVALID`.

A front end that does have a window asks for it (`readExpression` with
`{ window: true }`, `evaluateInstant` with `window: { from, until, period? }`,
half-open, in milliseconds; `period` is the whole span the windows are part of,
and the window itself when left out). There a sample is a record at its instant,
and a counter's sample stands for the growth since the sample before it:

- The previous sample is the last one before among those read, which reach 5
  minutes before the period. Staleness markers are passed over. A sample the
  caller leaves out is not counted and still stands before the next.
- A cumulative series' first sample, with nothing before it in that reach,
  counts in full if the series started no earlier than 5 minutes before the
  period, and is otherwise only a baseline. Where the period has no start, each
  series is judged by its own first sample: in full if it started within the 5
  minutes before it.
- A cumulative sample whose series started after the previous sample counts in
  full, as after a reset, however high its value has climbed since.
- Every point of a delta series counts in full at its own instant.
- `increase` is the growth of the window's samples, with no extrapolation.
  `rate` divides it by the window's width, or by the time the counted growth
  covers where that is longer.
- `delta`, `irate`, `idelta`, `changes` and `resets` read the same previous
  sample. Every other function reads the window's samples alone.
- A selector outside a range answers its level at the last sample in the window
  of the selectors sharing its `offset` and `@`, looking back 5 minutes from it.
- A subquery's own range may be `window`; its steps are evaluated as written, so
  a range inside it is a duration.
- `offset` moves the window and the period back. A numeric `@` reads a window of
  the same width ending there, a period of its own.

## Labels

What labels a node's result carries is declared on each shape of
`Metrics.Expression` (`x-telo-synthesized-schema`), so it is known from the tree
before anything runs:

- a selector carries its instrument's `attributes`, plus `job` and `instance`
  (always present, `""` for a series with none), plus `otel_scope_name` and
  `otel_scope_version` (optional), plus `le` with `component: bucket`; a metric
  named by its stored text, or an instrument with no attributes, has open labels;
  `info` adds the labels of its info metric, all text;
- `by` keeps only the labels it names, `without` drops them, an aggregation with
  neither keeps none (`topk`, `bottomk`, `limitk`, `limit_ratio` keep their
  operand's, `count_values` adds its label);
- a function keeps its operand's (`histogram_quantile` drops `le`,
  `label_replace` / `label_join` add their destination, `vector`, `time`, `scalar`
  and the like carry none);
- a binary operation keeps both sides' labels, narrowed by `on` / `ignoring`, the
  `group` side plus the `labels` it copies from the other; `and` / `unless` keep
  the left's, `or` either side's.

Every label NAME in the tree — `by`, `without`, `on`, `ignoring`, `group.labels`, a
matcher's `label`, a `{ label }` argument — must be one its operand carries:
`sum by [reasn]` over an instrument declaring `reason` is refused by `telo check`
(`PROPERTY_NAME_UNDECLARED`, naming the labels that exist) and when the query is
created (`ERR_PROPERTY_NAME_UNDECLARED`), a library's query included. An open
operand checks nothing.

A `Metrics.Query`'s output is typed from its tree, so a resource reading its
samples through a reference (`x-telo-context-ref-from: source/outputType/samples/*`) is
refused for reading a label the query does not keep (`CEL_UNKNOWN_FIELD`), and a
text placeholder naming one is refused where the text is written.

Labels are text, whatever an attribute declares: an integer attribute `code`
reads as a string, so `sample.labels.code + 1` is refused and
`int(sample.labels.code)` converts it, while a string `enum` keeps its values
(`sample.labels.reason == 'payment'`). A label the type requires is always
present on a `Metrics.Query` sample, as `""` when it was recorded empty (a
stored series holds no empty attribute); an optional label may be absent. A
metric named by its stored text has text labels of any name.

`telo check` also warns when a counter function (`rate`, `irate`, `increase`,
`resets`) reads an instrument that is not monotonic, or a gauge function
(`delta`, `deriv`, `predict_linear`, `holt_winters`,
`double_exponential_smoothing`) reads one that is.

The printer writes a tree as canonical PromQL (matchers in their written order, a
name that is not a legacy identifier quoted inside the braces, parentheses only
where precedence needs them); parsing that text gives the tree back.

## What series a store holds

The engine reads the points a store keeps exactly as OpenTelemetry sent them and
presents them as Prometheus series:

| Instrument data | Series |
| --- | --- |
| sum, gauge | one float series per attribute set |
| explicit histogram | a native histogram with custom buckets, plus `<name>_bucket{le}`, `<name>_count`, `<name>_sum` |
| exponential histogram | a native histogram (scale = schema) |
| summary | `<name>{quantile}`, `<name>_count`, `<name>_sum` |

Each series is labelled with its attributes as text, `job` and `instance` (the
target that sent it: `service.namespace/service.name` and `service.instance.id`),
`otel_scope_name` and `otel_scope_version` (the instrumentation scope), and
`__name__`, the metric name as stored. A label with no text is absent: a `Metrics.Query`
sample holds `""` for its required `job` and `instance`, an `Evaluate` result and
`Metrics.Series` leave them out. A point attribute named like one of these appears as
`exported_<name>`. The resource's other attributes are the series `target_info`
(`target_info{job, instance, host.name="…"} 1`), which a binary operation on `job`
and `instance` joins to another metric.

**Both temporalities read alike.** A delta sum or histogram is summed into a running
total, starting at the first point of the window the query reads, so `rate`,
`increase`, `irate`, `delta` and `resets` answer as for the cumulative series; a
delta series' raw value is relative to the window's start. A cumulative histogram
whose start time moves is marked as a counter reset.

## Kinds

| Kind | Input | Output |
| --- | --- | --- |
| `Metrics.Query` | `{ time }` | `{ samples }`, a stream of `{ labels, value }` |
| `Metrics.Evaluate` | `{ time, expr }` | `{ samples }`, a stream of `{ labels, value }` |
| `Metrics.EvaluateRange` | `{ start, end, step, expr }` | `{ series: [{ labels, points: [{ time, value }] }] }` |
| `Metrics.Series` | `{ match?, start?, end? }` | `{ series }`, every label set, `__name__` included |
| `Metrics.LabelNames` | `{ match?, start?, end? }` | `{ names }`, sorted label names |
| `Metrics.LabelValues` | `{ label, match?, start?, end? }` | `{ values }`, sorted values of one label |
| `Metrics.Metadata` | `{ metric?, limit? }` | `{ <name>: [{ type, help, unit }] }` |
| `Metrics.Exemplars` | `{ expr, start, end }` | `{ series: [{ seriesLabels, exemplars: [{ labels, value, time }] }] }` |

Every answer is an object, so a field can be added without breaking a reader. A
`Telo.Sequence` answering `{ samples }` stands in for a query wherever one is read
(a rule source, a recording target's source).

Each names its store at `source`. An instant query evaluates at `time` with a
five-minute lookback; a scalar result is one entry with no labels. A range query
evaluates at every `step` from `start` through `end`. A non-finite value is written
`NaN`, `+Inf` or `-Inf`. `match` entries are selectors; omitted, every series in the
window. The series lookups answer as Prometheus' `/api/v1/series`, `labels`,
`label/<name>/values`, `metadata` and `query_exemplars` do: a sum is a `counter`
when monotonic and a `gauge` otherwise, an exemplar's labels are `trace_id`,
`span_id` and its filtered attributes.

## Errors

- **`ERR_METRICS_QUERY_TOO_LARGE`** — the query would read more series than the
  source's `maxSeries` or more points than its `maxSamples`, or a range query
  would evaluate more than 11,001 steps (`(end - start) / step` above 11,000, the
  bound Prometheus sets); it is refused before anything is read.
- **`ERR_METRICS_EXPRESSION_INVALID`** — the query fails at evaluation (a
  many-to-many match, a duplicate label set, a bad regex), yields what is not a
  number (a native histogram — wrap it in `histogram_count`, `histogram_sum` or
  `histogram_quantile` — a range vector or a string), or a range is malformed.
- A tree that does not fit `Metrics.Expression` is refused as the kind's input
  (`ERR_INPUT_INVALID`), and in a `Metrics.Query` by `telo check`.

## For a query front end

`@telorun/metrics` exports `parsePromql(text)` (a `Metrics.Expression` value, every
duration a CEL duration; raises `PromqlSyntaxError` with the position),
`printPromql(value)` (the canonical text of such a value), `readExpression(value)`
(the evaluator's tree of a value, durations in milliseconds),
`evaluateInstant` / `evaluateRange` over any `SampleReader` and that tree, and
`sourceReader(source)`.

## Conformance

The parser, the printer and the evaluator are held to Prometheus' own test data at
a pinned tag; `conformance/README.md` lists what is converted and what is not run.

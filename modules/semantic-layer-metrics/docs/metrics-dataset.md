# Datasets over metrics

A `SemanticLayerMetrics.Dataset` reads a metrics source (`source`, a `Metrics.Source` such as a metrics store). It has what every dataset has: `model`, `dimensions`, `measures`, and optionally `timeDimension`, `restriction`, `limits` and `cache`.

```yaml
kind: SemanticLayerMetrics.Dataset
metadata: { name: queues }
source: !ref metricsStore
model: !ref Queues
timeDimension: time
dimensions: { time: {}, queue: {} }
measures:
  depth:
    kind: SemanticLayerMetrics.ExpressionMeasure
    expr: { aggregate: sum, expr: { aggregate: max, by: [queue], expr: { metric: !ref queueDepth } } }
```

## Dimensions

- The time dimension is the instant of a sample.
- Every other dimension is a label, named by its `field` (the dimension's name when left out). It is one of `job`, `instance`, `otel_scope_name`, `otel_scope_version`, or an attribute **every** metric the measures read declares (`SEMANTIC_LAYER_DIMENSION_UNKNOWN_LABEL` otherwise; an instrument with no attributes gives no label but those four). Metrics with different labels belong in different datasets.
- A label's text is read as the dimension's type in `model`. A series without the label has no value there.
- `field` written with `!sql` is refused (`SEMANTIC_LAYER_DIMENSION_FIELD_INVALID`).

## Measures

`expr` is a metrics expression, the grammar `Metrics.Query` takes. It is evaluated over one group's series alone: the dimensions asked for split the series first, and the expression runs on each part.

- A range is written `window`, the time bucket asked about (`SEMANTIC_LAYER_MEASURE_RANGE_INVALID` for a duration). Inside a subquery a range is a duration, the subquery's own steps having no window.
- The expression ends in one series (`SEMANTIC_LAYER_MEASURE_NOT_AGGREGATED`): aggregate what it reads, without `by` or `without`. `histogram_quantile` and `histogram_fraction` aggregate with `by: [le]` below them.
- A histogram read whole is reduced to a number above its selector, as `Metrics.Query` requires (`METRICS_HISTOGRAM_NOT_REDUCED`, `ERR_METRICS_HISTOGRAM_NOT_REDUCED`): `histogram_quantile` over `sum(rate(…))`, `histogram_count`, `histogram_sum`, `count`. Reading a `component` needs no reduction.
- A bucket with no sample has no value, so the measure's type in `model` admits `null`.
- `SemanticLayer.RatioMeasure` divides two measures. `SemanticLayer.CumulativeMeasure` adds one up only when its values are amounts: a `sum` of `increase`, `count_over_time`, `sum_over_time`, `changes`, `resets`, `histogram_count` or `histogram_sum` over the window (`SEMANTIC_LAYER_MEASURE_BASIS_INVALID` for a depth, a rate or a quantile).

## What a measure answers

| Expression reads | In one bucket | Over a period with no grain |
| --- | --- | --- |
| A gauge | the last value in the bucket | the last value in the period |
| `increase` of a counter | the growth reported in the bucket | the growth of the period |
| `rate` of a counter | that growth divided by the bucket's width | divided by the period's width |
| `histogram_quantile` over bucket increases | the quantile of what was observed in the bucket | the quantile of the period |

A gauge every replica reports alike is taken once per value first (`max by`) and then added up, as `depth` above.

### Counters

A counter's growth is shown in the bucket of the export that reported it, so a bucket can hold growth that happened shortly before it began. Buckets add up to the period's total at every grain. A series already running more than five minutes before the period, with no export in those five minutes, counts from its first export in the period.

Exports further apart than a bucket leave buckets empty. An alert's `window` is at least two export intervals, and a source whose exports are more than five minutes apart is read at a wider grain.

A period never reaches past now.

### An earlier figure beside a later one

A selector's `offset` answers each bucket with the samples that long before it: with `offset: 24h` a day shows the figure of the day before, also where a filter lists single days.

## Limits

A question ends at `limits.duration` (`ERR_SEMANTIC_LAYER_TIMEOUT`). One reading more series or samples than the source allows is refused with `ERR_SEMANTIC_LAYER_LIMIT_EXCEEDED` and `{ limit: source }`: raise the source's `maxSeries` or `maxSamples`, or add a downsampling tier to the store.

The time limit holds for the values of a label too, as a filter control or a repeated panel asks for them. A source that cannot end a running read or listing refuses the dataset when the application starts. A store on SQLite runs a statement on the application's one thread: the limit ends it, and a caller who leaves is noticed between statements.

A question costs in proportion to the samples it reads and, for each group, the windows it answers. Between windows the application serves its other work, and a caller who leaves ends the question there. One window is evaluated in one go: a figure with no time dimension asked, over hundreds of thousands of samples, holds the application for as long as that takes, up to what the source's `maxSamples` admits.

A `restriction` filters series by label before any expression reads them.

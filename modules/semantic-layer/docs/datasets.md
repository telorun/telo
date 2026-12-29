# Datasets and questions

## Declaring a dataset

A dataset is a resource of a backend's kind, and every backend takes the fields below beside its own, which say where the records are.

```yaml
model:
  kind: Telo.JsonSchema
  schema:
    type: object
    additionalProperties: false
    required: [orderedAt, region, orders, revenue, averageOrder, revenueToDate]
    properties:
      orderedAt: { type: string, title: Ordered, format: date-time }
      region: { type: string, title: Region }
      orders: { type: integer, title: Orders }
      revenue: { type: [number, "null"], title: Revenue }
      averageOrder: { type: [number, "null"], title: Average order }
      revenueToDate: { type: [number, "null"], title: Revenue to date }
timeDimension: orderedAt
dimensions:
  orderedAt: { field: ordered_at }
  region: {}
measures:
  orders: { kind: SemanticLayer.AggregateMeasure, aggregate: count }
  revenue: { kind: SemanticLayer.AggregateMeasure, aggregate: sum, field: amount, format: { unit: EUR, decimals: 0 } }
  averageOrder: { kind: SemanticLayer.RatioMeasure, numerator: revenue, denominator: orders }
  revenueToDate: { kind: SemanticLayer.CumulativeMeasure, measure: revenue, over: orderedAt }
restriction: !cel >-
  principal != null && principal.subject == 'ada' ? [] : [{'dimension': 'region', 'operator': 'eq', 'value': 'North'}]
limits: { rows: 5000, duration: 10s }
```

- **`model`** gives every dimension and measure its type and title, one property each.
- **`field`** is what the source calls it, left out where the names agree. A dimension's `parent` is the one it divides further.
- **A ratio** rests on any measure but a ratio, and is empty where its denominator is zero. **A cumulative measure** rests on a count, a sum or a measure of the backend's own kind, whose values are then added up from bucket to bucket: its expression must answer an amount for each bucket, never a level such as a queue's depth. A backend may refuse its own measures here.
- **A measure is empty** where a group has nothing to compute it from, so its property admits null. Only a count is 0 instead.
- **`restriction`** answers the filters added for the caller, `principal`, which is null for an anonymous one. A date in one is a day in the application's `timeZone`, `UTC` without one, never in the caller's, who could otherwise see past it by asking in another.
- **`limits`** default to 10,000 rows, 1,000 time buckets, 8 dimensions, 20 measures and 30 seconds. A question past one is refused, never answered in part.
- **`cache`** keeps answers in a `Cache.Store` for a `ttl`, never shared between callers whose restrictions, time zones or filters differ. Inside a transaction it is neither read nor written, so nothing uncommitted is kept. A region with a view of its own that is no transaction, such as a draft session of a layered graph, is not recognised: give a dataset reading inside one no `cache`. No question waits long for the store: one that does not answer within a tenth of `limits.duration`, at most a second, is passed over and the dataset is read, and an answer is kept after it is given.

### Sharing answers between replicas

Each running application keeps its own answers, even in a store such as Redis that all of them reach. `cache.name` shares them:

```yaml
cache: { store: !ref redis, ttl: 1m, name: sales }
```

It says that every dataset of this name on this store reads the same records. A release that changes a measure, a limit or what the rows are read with (a SELECT, or a `RowsDataset`'s `source`, `inputs` and `rows`, and what the source refers to) starts with no answers, so two definitions never mix. An expression there counts by its text: where only the value of a variable it reads changed, give the release a new `name`. Two datasets of one name on one store are refused, by `telo check` or, where one library is imported twice, when the application starts. **Two applications, or two store resources, over one Redis are not told apart:** where they read different records, give each its own `name`, or its store its own `keyPrefix`.

## Rows of any operation

`SemanticLayer.RowsDataset` groups the rows an operation answers — a request to another system, a file, a query — in memory:

```yaml
kind: SemanticLayer.RowsDataset
metadata: { name: costs }
source: !ref fetchCosts
rows: !cel "result.rows"
model: !ref Cost
dimensions: { team: {} }
measures: { cost: { kind: SemanticLayer.AggregateMeasure, aggregate: sum, field: monthly } }
```

- `source` is called for every read, with `inputs`, so a question with an open period or a comparison calls it more than once. Give a slow one a `cache`.
- `rows` is a list or a stream. `field` is a property of a row; a row without it holds nothing. An `!sql` expression is for datasets over a database only, and is refused here.
- `limits.rows` counts the rows read, before any filter. One more refuses the question, and a stream is read no further.
- A value that is not of its field's type fails the question. It never leaves a total short.

For a database, the `semantic-layer-sql` module groups in the database itself: `SemanticLayerSql.TableDataset` over a declared table, `SemanticLayerSql.SelectDataset` over a query you write.

## Asking one

A question names measures and what they are grouped by. A row of the answer has exactly the properties asked for, with their types from `model`.

```yaml
dataset: !ref sales
dimensions: [orderedAt, region]
grains: { orderedAt: month }
measures: [revenue]
filters: [{ dimension: region, operator: in, value: [North, South] }]
sort: [{ property: revenue, direction: descending }]
limit: 100
comparison: { dimension: orderedAt, offset: { unit: year, count: 1 } }
```

- **`grains`** cuts a time dimension into minutes, hours, days, weeks, months, quarters or years. `auto` picks the finest giving at most 300 buckets, or the dataset's own limit where that is lower.
- **`comparison`** answers the same question for an earlier period beside each row: the filtered range of the dimension, moved back, or each time an `in` filter lists. Days asked for without a grain are compared day by day. Instants asked for need a grain, since two single ones are no pair. A row without a counterpart has none, and with an open end no row has one. A day is compared with the day its date moves to, so daily February against January leaves 29 to 31 January out, and a week a year back begins on another weekday.
- **Order.** Rows come by `sort`, then by the dimensions asked for. Text sorts by code point on every backend, so capitals come before small letters and `Ł` after `Z`. What is missing comes last either way.
- **Filters** compare a time with text such as `2026-03-01` or `2026-03-01T08:00:00Z`; a date alone is the start of that day in the call's time zone. A record holding nothing passes `absent` alone. Times count to the millisecond, so a time an answer shows finds its own records. A date up to `9999-12-31`, or anything from `0001-01-01` on, leaves that end of the period open.
- A computed `limit` or grain that is null is as one left out. A limit below 1, or a grain that is none, is refused with `ERR_INPUT_INVALID`.
- Without `measures` the answer is the distinct values of the dimensions; without `dimensions`, one row over everything.

Who asks, and in which time zone a day begins, comes with each call and is never written here.

### In a sequence: `Query`

```yaml
- name: numbers
  invoke: { kind: SemanticLayer.Query, dataset: !ref sales, dimensions: [region], measures: [revenue] }
  inputs: { principal: null, timeZone: Europe/Warsaw, filters: [{ dimension: region, operator: eq, value: North }] }
```

`principal` is required, null for nobody signed in, so a restriction is never forgotten. `filters` narrow the written ones. The answer is `{ rows }`, and with a `comparison` also `previous`, one entry for each row.

### In an alerting rule: `Evaluate`

```yaml
kind: AlertRules.AlertingRule
name: LowRevenue
source: { kind: SemanticLayer.Evaluate, dataset: !ref sales, measure: revenue, dimensions: [region], window: 1h }
condition: !cel "sample.value < 1000.0"
```

It is called with an instant and answers one sample per group: the group's dimensions as text in `labels`, and the figure in `value`. `window` reads the dataset's `timeDimension` back from the instant, which itself belongs to the next window. A group whose figure is empty gives no sample. `principal` is configuration here, since no one asks: left out, the rule reads as nobody signed in.

## What is refused

| Code | When |
| --- | --- |
| `VALUE_UNKNOWN` | a dimension or measure the dataset lacks, where the place completes names |
| `SEMANTIC_LAYER_FIELD_UNKNOWN` | the same in a dashboard's filter, an overlay's question or a measure; a dimension or measure with no property in `model`; a `sort` by a property not asked for |
| `SEMANTIC_LAYER_GRAIN_INVALID` | a grain on a dimension that is no time, or that the question does not group by |
| `SEMANTIC_LAYER_COMPARISON_INVALID` | a comparison along a dimension that is no time, or along instants the question groups by without a grain |
| `SEMANTIC_LAYER_FIELD_TYPE_UNSUPPORTED` | a dimension or measure whose type in `model` is no text, number, boolean, date or time |
| `SEMANTIC_LAYER_MEASURE_NOT_NULLABLE` | a measure other than a count whose property does not admit null |
| `SEMANTIC_LAYER_TIME_DIMENSION_INVALID` | a `timeDimension`, or the `over` of a cumulative measure, that is no time; an `Evaluate` with a `window` over a dataset with no `timeDimension` |
| `SEMANTIC_LAYER_MEASURE_BASIS_INVALID` | a ratio resting on a ratio, or a cumulative measure on anything but a count, a sum or a backend's own measure |
| `SEMANTIC_LAYER_LIMIT_EXCEEDED` | a written question naming more dimensions or measures than the dataset's `limits` |
| `SEMANTIC_LAYER_DIMENSION_FIELD_INVALID` | a `field` of a dimension of a `RowsDataset` that is no name, such as `!sql "lower(region)"` |
| `SEMANTIC_LAYER_MEASURE_FIELD_INVALID` | the same of a measure |
| `SEMANTIC_LAYER_CACHE_NAME_DUPLICATE` | two datasets of one `cache.name` on one store |

A `SEMANTIC_LAYER_*` code names the rule. The diagnostic itself is `RESOURCE_RULE_VIOLATED`, or `REFERRER_RULE_VIOLATED` for a ratio's or cumulative measure's own names, with the rule printed before it, as `rule` under `-o json`.

Where a mistake reaches a dataset through a kind's `base:` mapping or a `!cel` value, no rule sees it, and neither does one see what a `$ref` in `model` names. The application then refuses to start, with `ERR_SEMANTIC_LAYER_FIELD_UNKNOWN`, `ERR_SEMANTIC_LAYER_FIELD_TYPE_UNSUPPORTED`, `ERR_SEMANTIC_LAYER_TIME_DIMENSION_INVALID`, `ERR_SEMANTIC_LAYER_MEASURE_BASIS_INVALID`, `ERR_SEMANTIC_LAYER_DIMENSION_FIELD_INVALID`, `ERR_SEMANTIC_LAYER_MEASURE_FIELD_INVALID` or `ERR_SEMANTIC_LAYER_CACHE_NAME_DUPLICATE`.

A question asked while the application runs raises:

| Code | When | Asking again |
| --- | --- | --- |
| `ERR_SEMANTIC_LAYER_LIMIT_EXCEEDED` | it reads or answers more than `limits` or the source allow; `data` names the `limit`, and its `maximum` unless that is `source` | never helps, so a `retry:` stops at it |
| `ERR_SEMANTIC_LAYER_TIMEOUT` | it takes longer than `limits.duration`, all its reads together; the read has been ended where it ran | may help |
| `ERR_INPUT_INVALID` | a filter names no dimension, or compares one with a value it cannot hold; a comparison groups by instants without a grain; a computed `limit` is below 1, or a computed grain is none | never helps |

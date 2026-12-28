# semantic-layer

The figures an application reports, defined once: what its records can be grouped by, how revenue, an average basket or a conversion rate is computed and written, who may see which records, and how much one question may read. Everything that asks for a figure asks for it by name, so two screens cannot disagree about it.

```yaml
imports:
  SemanticLayer: oci://ghcr.io/telorun/semantic-layer@<version>
```

## Why use this

- **One definition per figure.** A measure carries its computation, title and number format wherever it is shown.
- **Names are checked.** A dimension or measure the dataset lacks is refused where it is written, before the application runs.
- **Rights where the data is.** `restriction` adds filters for whoever asks, and nothing a question says can widen it.
- **Bounded by default.** Rows, time buckets, dimensions, measures and duration each have a limit with a default.
- **One calendar.** Days, weeks and months begin in the caller's time zone, across clock changes, and an earlier period is compared day for day, the same over a database and over rows in memory.

## Kinds

| Kind | What it is |
| --- | --- |
| `SemanticLayer.Query` | Asks a dataset from a sequence or a route |
| `SemanticLayer.Evaluate` | Reads one figure at an instant, for an alerting rule |
| `SemanticLayer.RowsDataset` | A dataset over the rows an operation answers |
| `SemanticLayer.Dataset` | Abstract: records that can be asked for figures. A backend implements it |
| `SemanticLayer.Measure` | Abstract: one figure of a dataset |
| `SemanticLayer.AggregateMeasure` | A count, sum, average, smallest or largest value |
| `SemanticLayer.RatioMeasure` | One measure divided by another |
| `SemanticLayer.CumulativeMeasure` | A measure added up along time |

`SemanticLayer.QueryDefinition` and `SemanticLayer.Filter` are the shapes a kind that asks a dataset takes its question in.

[`semantic-layer-sql`](https://hub.telo.run/module/oci/ghcr.io/telorun/semantic-layer-sql/) is the dataset over a database.

## Documentation

- [Datasets and questions](docs/datasets.md)
- [The dataset contract](docs/dataset-contract.md) — what a backend implements (normative)

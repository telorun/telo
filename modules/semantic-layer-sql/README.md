# semantic-layer-sql

Figures read straight from the application's database: say once what a table or a query can be grouped by and what is counted or added up, then ask for revenue by month or orders by region by name. It is the database backend of [`semantic-layer`](https://hub.telo.run/module/oci/ghcr.io/telorun/semantic-layer/), over PostgreSQL and SQLite.

```yaml
imports:
  SemanticLayer: oci://ghcr.io/telorun/semantic-layer@<version>
  SemanticLayerSql: oci://ghcr.io/telorun/semantic-layer-sql@<version>
```

## Why use this

- **The database does the work.** A question is one statement that groups, sorts and cuts where the records are; only the answer travels.
- **It cannot run away.** A question past `limits.duration`, or one nobody waits for any more, is ended in the database, not merely forgotten.
- **The same answer on every engine.** Days, time zones, text order and missing values follow one contract, so a dashboard built on SQLite reads the same on PostgreSQL.

## Kinds

| Kind | What it is |
| --- | --- |
| `SemanticLayerSql.TableDataset` | A dataset over a declared table |
| `SemanticLayerSql.SelectDataset` | A dataset over a query you write |

## Documentation

- [Datasets over a database](docs/sql-dataset.md)
- Measures, comparisons, limits, caching and what is refused are the same for every dataset; see [`semantic-layer`](https://hub.telo.run/module/oci/ghcr.io/telorun/semantic-layer/).

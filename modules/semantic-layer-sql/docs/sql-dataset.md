# Datasets over a database

Two kinds of dataset read a database: `SemanticLayerSql.TableDataset` reads a declared table, and `SemanticLayerSql.SelectDataset` a query you write. Both take the fields of every dataset (`model`, `dimensions`, `measures`, `restriction`, `limits`, `cache`) and a `connection`.

## A table

```yaml
kind: SemanticLayerSql.TableDataset
metadata: { name: sales }
connection: !ref db
schema: !ref migrate
table: !ref ordersTable
model: !ref Sales
timeDimension: orderedAt
dimensions:
  orderedAt: { field: ordered_at }
  region: {}
measures:
  orders: { kind: SemanticLayer.AggregateMeasure, aggregate: count }
  revenue: { kind: SemanticLayer.AggregateMeasure, aggregate: sum, field: amount }
```

`schema` names the schema resource that lists the table, on the same connection. It knows which namespace the table is in, so another table of the same name is never read.

## A SELECT

```yaml
kind: SemanticLayerSql.SelectDataset
metadata: { name: salesByCustomer }
connection: !ref db
select: !sql |-
  SELECT orders.ordered_at, orders.amount, customers.region
  FROM orders JOIN customers ON customers.id = orders.customer_id
  WHERE orders.tenant = ${{ variables.tenant }}
```

It is written without a trailing semicolon and stands where a table would, so every question filters and groups its columns. The holes of an `!sql` are bound values over `variables` and `secrets`, read once when the application starts; a SELECT without holes may be plain text. Who may see which records is `restriction`'s part, never the SELECT's, so `principal` is not in scope here.

## Fields

`field` is a column, quoted as the database needs, and the dimension's or measure's own name where it is left out. An expression is written with `!sql`, its holes bound as a SELECT's are:

```yaml
measures:
  net: { kind: SemanticLayer.AggregateMeasure, aggregate: sum, field: !sql "amount * ${{ variables.share }}" }
```

Over a table, a `field` is one of its `columns`. `internalColumns` are outside what a table offers its readers: write an expression to use one. An expression, and the columns of a SELECT, are judged by the database alone.

## What is refused

Beside what [every dataset](https://hub.telo.run/module/oci/ghcr.io/telorun/semantic-layer/) is refused for, a `TableDataset` is refused by `telo check` for:

| Code | When |
| --- | --- |
| `SEMANTIC_LAYER_SCHEMA_CONNECTION_MISMATCH` | its `schema` runs on another connection than its `connection` |
| `SEMANTIC_LAYER_TABLE_NOT_IN_SCHEMA` | its `schema` does not list its `table` |
| `SEMANTIC_LAYER_DIMENSION_UNKNOWN_COLUMN` | a dimension reads a column its table does not declare in `columns` |
| `SEMANTIC_LAYER_MEASURE_UNKNOWN_COLUMN` | a measure does |

Each names the rule, in the `data.rule` of a `RESOURCE_RULE_VIOLATED`. What the check cannot see, such as a schema a library is handed or a table whose kind decides its own columns, is refused when the application starts, with `ERR_SEMANTIC_LAYER_SCHEMA_CONNECTION_MISMATCH`, `ERR_SEMANTIC_LAYER_DIMENSION_UNKNOWN_COLUMN` or `ERR_SEMANTIC_LAYER_MEASURE_UNKNOWN_COLUMN`.

## What the database needs

- **A connection that can end a read.** PostgreSQL's server ends the statement. On SQLite a small native extension interrupts it; Bun on macOS loads none, so a dataset over SQLite is refused there when the application starts. Run it with Node.js or the `telo` executable.
- **Times** are read as instants, however they are written; text without an offset is UTC. Text that is no date fails the question instead of dropping out of a total.
- **Indexes.** An `eq` or `in` filter on text uses an ordinary index. `gt`, `gte`, `lt` and `lte` on text compare by code point, so on PostgreSQL they use an index only where the column is declared `collation: C`. A filter on a time uses an index on a PostgreSQL `timestamptz` column; on SQLite it reads the table.

## Where engines keep their own ways

- A column whose collation ignores case keeps it for `eq`, `in` and grouping: `Berlin` and `berlin` are then one group. Sorting is by code point even there.
- `eq` and `in` compare the column in its own type, so an enum or `uuid` column given text it cannot hold fails the question. Write `field: !sql "status::text"` to compare it as text.
- Money adds up exactly in a `numeric` or an integer column. Sums of `double precision` may differ between engines in the last digit.
- PostgreSQL adds single-precision numbers in single precision, which over many rows is visibly wrong. A `TableDataset` adds a `real` column in double precision instead, and its totals and averages carry the column's rounding: one row of 0.1 adds up to 0.10000000149. Over a SELECT, and in an `!sql` field, the column's type is not known: write `amount::float8` there.
- A PostgreSQL `real` column keeps about seven digits. A `TableDataset` rounds a filter's number as the column does, so `eq` 0.1 finds the row stored as 0.1. Over a SELECT, and in an `!sql` field, it would find none: write `price::text::float8` for a dimension there.
- A SQLite file stored as UTF-16 sorts text by its bytes.

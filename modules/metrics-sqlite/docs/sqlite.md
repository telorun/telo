# Metrics — SQLite

> Examples assume this module is imported under the alias `Metrics` and `sqlite` under `SQLite`.

What a store guarantees, the tiers, the rollup rules and the maintenance service are [`metrics-sql`'s](https://hub.telo.run/module/oci/ghcr.io/telorun/metrics-sql/). This page is what is particular to SQLite.

```yaml
imports:
  SQLite: oci://ghcr.io/telorun/sqlite@<version>
  Metrics: oci://ghcr.io/telorun/metrics-sqlite@<version>
  Domain: oci://ghcr.io/telorun/domain-events@<version>
targets:
  - !ref appSchema
  - !ref maintenance
---
kind: SQLite.Connection
metadata: { name: db }
file: !cel "variables.dbFile"
---
kind: Metrics.SeriesTable
metadata: { name: series }
table: metric_series
---
kind: Metrics.PointTable
metadata: { name: points }
table: metric_points
---
kind: SQLite.Schema
metadata: { name: appSchema }
connection: !ref db
tables: [!ref series, !ref points]
---
kind: Metrics.Store
metadata: { name: metricsStore }
connection: !ref db
schema: !ref appSchema
series: !ref series
points: !ref points
retention: 7d
downsampling:
  - { resolution: 5m, after: 1d, retention: 90d }
maxSeriesPerMetric: 500
---
kind: Metrics.Maintenance
metadata: { name: maintenance }
store: !ref metricsStore
```

## What exists in the database

| Object | Definition |
| --- | --- |
| series columns `digest` (primary key), `name`, `scope_name`, `job`, `instance`, `attributes`, `unit`, `description`, `metric_type` | `text`, not null |
| series columns `scope_version`, `temporality` | `text`, nullable |
| series columns `is_monotonic`, `updated_ms` | `integer` |
| index `metrics_<table>_name_job` | on the series table's (`name`, `job`) |
| point columns `seq` | `INTEGER PRIMARY KEY`, auto-incrementing |
| point columns `series`, `time_nanos`, `payload` | `text`, not null; `time_nanos` is a fixed-width decimal |
| point columns `tier`, `time_ms`, `rolled` | `integer`, not null |
| index `metrics_<table>_point` | unique on (`series`, `tier`, `time_nanos`) |
| index `metrics_<table>_maintenance` | on (`tier`, `rolled`, `time_ms`): how maintenance finds due work |

The layout is internal to `metrics-sql` and changes only through the schema's migrations.

## Locking

SQLite has one writer per database: maintenance passes and ingests wait on the connection's `busy_timeout`, and a pass that exhausts it fails and is tried again. The lock-skipping clause is empty, so replicas on one file serialize instead of skipping each other's work.

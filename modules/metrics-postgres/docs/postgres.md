# Metrics — PostgreSQL

> Examples assume this module is imported under the alias `Metrics` and `postgres` under `Postgres`.

What a store guarantees, the tiers, the rollup rules and the maintenance service are [`metrics-sql`'s](https://hub.telo.run/module/oci/ghcr.io/telorun/metrics-sql/). This page is what is particular to PostgreSQL; the declarations are those of [the SQLite page](https://hub.telo.run/module/oci/ghcr.io/telorun/metrics-sqlite/) with `Postgres.Connection` (reached by `access: !ref <access>`) and `Postgres.Schema`.

## What exists in the database

Columns match the SQLite layout, with `bigint` for `updated_ms`, `seq` (identity), `tier` and `time_ms`, and `integer` for `is_monotonic` and `rolled`. The indexes are `metrics_<table>_name_job`, the unique `metrics_<table>_point` on (`series`, `tier`, `time_nanos`) and `metrics_<table>_maintenance` on (`tier`, `rolled`, `time_ms`).

## Replicas

Maintenance takes the series it rolls and the points it purges with row locks taken `FOR UPDATE SKIP LOCKED`, so any number of replicas run passes at once and pass over work another one holds. Cutoffs read `clock_timestamp()`, the database's clock, so a replica with a skewed clock cannot purge early. The store requires the schema's lock-skipping clause and refuses to start without it.

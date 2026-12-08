# Metrics — PostgreSQL

Application metrics kept in the PostgreSQL database the application already uses: declare instruments, record measurements, store every point exactly once, query with PromQL semantics, roll old points up into coarser resolutions and expire them past retention. This is the PostgreSQL engine of [`metrics-sql`](https://hub.telo.run/module/oci/ghcr.io/telorun/metrics-sql/), which owns the implementation; one import of this module also gives the instruments, queries and sinks of [`metrics`](https://hub.telo.run/module/oci/ghcr.io/telorun/metrics/) and the maintenance service.

## Why use this

- **One import** — its imports of `metrics` and `metrics-sql` are marked `reexport: true`, so every instrument, `Record`, `Write`, `StoreSink`, every query kind, `Maintenance`, the `Expression` shape, the `PointsPurged` event and the runtime's own instruments (`dispatchDuration`, `dispatchActive`, `sinkDropped`) come along.
- **Idempotent ingest, retention and downsampling** — a re-sent batch stores nothing twice; old points roll up and expire in your own database.
- **Declared storage** — the two tables are resources you declare and list in the `Postgres.Schema`, which creates and migrates them.

## Kinds

| Kind | Capability | Purpose |
| --- | --- | --- |
| `MetricsPostgres.SeriesTable` | Provider | A `Postgres.Table` holding series identities: `table`. Every column and index is internal. |
| `MetricsPostgres.PointTable` | Provider | A `Postgres.Table` holding points of every tier: `table`. |
| `MetricsPostgres.Store` | Provider | The store: `connection`, `schema`, `series`, `points`, `retention`, `downsampling`, `maxSeriesPerMetric` and the query bounds. |

See [docs/postgres.md](docs/postgres.md) and [`metrics-sql`'s documentation](https://hub.telo.run/module/oci/ghcr.io/telorun/metrics-sql/).

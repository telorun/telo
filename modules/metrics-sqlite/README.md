# Metrics — SQLite

Application metrics kept in the SQLite database beside the application's own data: declare instruments, record measurements, store every point exactly once, query with PromQL semantics, roll old points up into coarser resolutions and expire them past retention. This is the SQLite engine of [`metrics-sql`](https://hub.telo.run/module/oci/ghcr.io/telorun/metrics-sql/), which owns the implementation; one import of this module also gives the instruments, queries and sinks of [`metrics`](https://hub.telo.run/module/oci/ghcr.io/telorun/metrics/) and the maintenance service.

## Why use this

- **One import** — its imports of `metrics` and `metrics-sql` are marked `reexport: true`, so every instrument, `Record`, `Write`, `StoreSink`, every query kind, `Maintenance`, the `Expression` shape, the `PointsPurged` event and the runtime's own instruments (`dispatchDuration`, `dispatchActive`, `sinkDropped`) come along.
- **Idempotent ingest, retention and downsampling** — a re-sent batch stores nothing twice; old points roll up and expire in your own database.
- **Declared storage** — the two tables are resources you declare and list in the `SQLite.Schema`, which creates and migrates them.

## Kinds

| Kind | Capability | Purpose |
| --- | --- | --- |
| `MetricsSQLite.SeriesTable` | Provider | A `SQLite.Table` holding series identities: `table`. Every column and index is internal. |
| `MetricsSQLite.PointTable` | Provider | A `SQLite.Table` holding points of every tier: `table`. |
| `MetricsSQLite.Store` | Provider | The store: `connection`, `schema`, `series`, `points`, `retention`, `downsampling`, `maxSeriesPerMetric` and the query bounds. |

See [docs/sqlite.md](docs/sqlite.md) and [`metrics-sql`'s documentation](https://hub.telo.run/module/oci/ghcr.io/telorun/metrics-sql/).

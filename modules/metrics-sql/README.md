# Metrics storage — SQL

Time-series metrics kept in two tables of the application's own database. This is the shared half of the SQL metrics stores: it owns the store contract, the implementation and the maintenance service, and the engine modules — [`metrics-sqlite`](https://hub.telo.run/module/oci/ghcr.io/telorun/metrics-sqlite/) and [`metrics-postgres`](https://hub.telo.run/module/oci/ghcr.io/telorun/metrics-postgres/) — add the table kinds and the concrete store. Import an engine module, not this one.

## Why use this

- **Every metric type, stored as received** — sums (cumulative and delta), gauges, explicit and exponential histograms and summaries, with their exemplars and nanosecond instants.
- **Safe to re-send** — a point is identified by its series and instant, so a batch delivered twice stores nothing the second time.
- **Retention and downsampling in your own database** — raw points expire after `retention`; older points roll up into the coarser resolutions you declare, each kept for its own retention.
- **Maintenance from any number of replicas** — rollups and purges run on the database clock in bounded batches of due work that pass over rows another replica is working on.
- **A bound on series** — `maxSeriesPerMetric` refuses a metric whose attribute sets would grow without limit.

## Kinds

| Kind | Capability | Purpose |
| --- | --- | --- |
| `MetricsSql.Store` | abstract | The contract an engine's `Store` implements: `connection`, `schema`, `series` and `points` tables, plus the settings of `Metrics.Store`. |
| `MetricsSql.Maintenance` | Service | Rolls up and purges one store on an interval (`store`), announcing every purge batch as `PointsPurged` inside its transaction. |

See [docs/sql-store.md](docs/sql-store.md) for the tables, tiers, rollup rules and maintenance.

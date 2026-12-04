# SQL metrics store

> Examples assume `metrics-sqlite` (or `metrics-postgres`) is imported under the alias `Metrics`, the contract's own name.

The store keeps the OpenTelemetry data model in two tables the application declares and lists in its engine `Schema`: the module issues no DDL. It implements the `Metrics.Store` contract of the [`metrics`](https://hub.telo.run/module/oci/ghcr.io/telorun/metrics/) module — `ingest`, `readPoints`, `listSeries` — so every instrument, query and sink works unchanged over it.

## Tables

- **Series table** — one row per metric name, scope, target and attribute set: its identity digest, name, scope, `job`, `instance` (text, `''` when the sender named none), attributes, unit, description, type, temporality and monotonicity. Indexed by name, then `job`.
- **Points table** — one row per series, tier and instant. A unique index on those three is what makes ingest idempotent, and the same index serves a read of one series as one range seek. A second index, on tier, rolled-up state and age, is how maintenance finds due work without reading every series. Each row holds the point's typed encoding, so integers, doubles, bytes and 64-bit instants survive exactly.

Several stores may share a pair of tables only if their series are meant to be one set; give each store tables of its own otherwise.

## Ingest

A batch is stored point by point. A point already held for its series and instant counts as a duplicate, a point of a series the store refuses counts as rejected. Series are identified by name, scope, `job`, `instance` and attributes: the target (`service.namespace/service.name` and `service.instance.id`) of the resource that sent them, so two replicas of one service are two series; the resource's other attributes are one ordinary `target_info` series per target, purged by retention like any other.

`maxSeriesPerMetric` limits how many active series one metric may hold (`0` is no limit) — those with a raw point in the last hour on the database's clock, so a restarted replica's series are accepted once the old instance has been silent for an hour. A point of a series over the limit is rejected with the reason `series_limit`; points of existing series are unaffected. The count is read before the series is created, so concurrent first sightings of different series can overshoot the limit by the number of writers racing.

## Tiers and reads

`retention` is how long raw points are kept. Each `downsampling` entry `{ resolution, after, retention }` rolls points older than `after` into one point per `resolution` bucket, kept for `retention`. A raw point is removed only once it has been rolled into every tier and is older than `retention`.

A query reads each part of its range from the finest tier that still holds it: the recent part from raw points, older parts from the coarser tiers. A rolled point sits at the end of its bucket.

## Rollup rules

| Point | Rolled point |
| --- | --- |
| gauge, summary, any cumulative series | the latest point of the bucket |
| delta sum | the sum of the bucket, from the earliest start |
| delta histogram | counts, sum, min and max combined, when the bounds agree; otherwise the latest |
| delta exponential histogram | both brought to the coarser scale, bucket counts added |

"Latest" is decided by the raw instants, so a late arrival never replaces a newer value.

## Maintenance

`MetricsSql.Maintenance` runs a pass every second to a minute (the shortest of the retention and the resolutions, clamped). A pass finds its work through the points table's maintenance index and never walks the series:

1. Raw points still marked as rolled into a tier that is no longer declared have that mark cleared, up to 500 per transaction.
2. For each tier, the series holding raw points old enough for it are taken up to 100 at a time; their due points, up to 2,000, are folded into the tier's buckets by the rules above and marked rolled, one transaction per chunk.
3. Raw points past `retention` that every tier already holds, then each tier's points past its own retention, are deleted up to 500 at a time across series, one transaction per batch, which also removes each series the batch left holding nothing.

Each step runs at most 20 transactions per tier in one pass; what remains waits for the next. A pass with nothing due only probes the index and writes nothing. All cutoffs use the database's own clock, so replicas with different clocks agree, and rows and series another replica holds are passed over, so replicas do not repeat work. A running maintenance service holds the application open, so an application whose only target is one keeps maintaining; stopping it cancels the pass in flight and waits for it to settle.

List it in the application's `targets`. Every purge batch is announced as the re-exported `PointsPurged` event, `{ tier, points, before }`, once, inside the transaction removing it: `points` is what that batch removed, so one pass may announce several events for a tier. React with a `Domain.Handler` on `PointsPurged` in your own module and declare no emit. The purge's zone is keyed on the store, and the store kind enlists its connection (`x-telo-zone-enlists: /connection`), so a handler's statements and outbox enqueues on the store's connection join that transaction — an enqueue on another connection's queue is refused — and a failing handler rolls the batch back, so its points and the series it would have removed stay until a later pass succeeds; a failed pass is logged and tried again. The `metrics` module is a shared library, so its event is one event whichever module announces it.

# Changelog

## 0.6.0 - 2026-12-31
### Added
* A metrics store on a connection that can end a read answers `readPointsWithin` and `listSeriesWithin`, so a reader of it can promise a time limit.

## 0.5.2 - 2026-12-29
### Fixed
* The controller holds no comment and is ASCII, so Node keeps it in memory at one byte per character; the license notices of the code it inlines ship as `<path>.LEGAL.txt` beside it.

## 0.5.0 - 2026-12-21
### Added
* Requires the telo release that reads a kind's role from `extends:`; an older runtime refuses it with MODULE_REQUIRES_NEWER_RUNTIME.

  - Its kinds state their role with `extends:` instead of `capability:`.

## 0.4.0 - 2026-12-20
### Added
* Requires the telo release whose kernel-clock waits keep an application running; an older runtime refuses it with MODULE_REQUIRES_NEWER_RUNTIME instead of ending mid-wait.
### Fixed
* Waits, timeouts and retries run on the application clock (ctx.clock), so a host stepping its time drives them, and housekeeping timers never keep a finished app alive.

## 0.2.0 - 2026-12-07
### Added
* A stored series is identified by its name, scope, target and attributes: job (service.namespace/service.name) and instance (service.instance.id) are labels of every series, so two replicas of one service are two series and sum(rate(...)) adds them up, and the resource's other attributes are one target_info series per target. A point attribute named like a label the view fills reads as exported_<name>, and an instrument declaring one is refused. maxSeriesPerMetric counts only series with a point in the last hour, and a Metrics.Write sample's optional job and instance labels name the target it is stored under.
* Maintenance works in bounded batches of due work found by index instead of walking every series: purges delete up to 500 points per transaction across series and remove the series they empty, rollups fold chunks of the series that owe a tier, and a pass with nothing due only probes the index and writes no row. A maintenance-only application stays running until it is stopped.
* Metrics storage in the application's own database, shared by the SQLite and PostgreSQL engines: points of every OTLP type stored exactly once per series and instant, queries read the finest resolution that covers their range, a per-metric series limit, and a maintenance service that rolls points up into coarser resolutions and purges them past retention on the database clock from any number of replicas.
* MetricsSql.Maintenance announces every purge batch as PointsPurged by itself, once per tier per transaction and inside the transaction removing the points: points is what that batch removed, so one pass may announce several events for a tier. An application handles it with a Domain.Handler and declares no emit, and a failing handler rolls the batch back so its points and series stay until a later pass.
* The purge zone is keyed on the store, which enlists its connection, so a `PointsPurged` handler's statements and outbox enqueues on the store's connection commit with the purge and roll back when any handler throws.

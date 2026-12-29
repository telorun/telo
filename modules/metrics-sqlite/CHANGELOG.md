# Changelog

## 0.5.2 - 2026-12-29
### Fixed
* The controller holds no comment and is ASCII, so Node keeps it in memory at one byte per character; the license notices of the code it inlines ship as `<path>.LEGAL.txt` beside it.

## 0.5.0 - 2026-12-21
### Added
* Requires the telo release that reads a kind's role from `extends:`; an older runtime refuses it with MODULE_REQUIRES_NEWER_RUNTIME.

  - Its kinds state their role with `extends:` instead of `capability:`.

## 0.3.0 - 2026-12-13
### Added
* The module marks its `metrics` and `metrics-sql` imports `reexport: true` in place of hand-written `Metrics.*` and `MetricsSql.*` export entries; one import still gives every instrument, recording, writing, every query kind, maintenance, the expression shape, the purge event and the runtime's own instruments.

## 0.2.0 - 2026-12-07
### Added
* A stored series is identified by its name, scope, target and attributes: job (service.namespace/service.name) and instance (service.instance.id) are labels of every series, so two replicas of one service are two series and sum(rate(...)) adds them up, and the resource's other attributes are one target_info series per target. A point attribute named like a label the view fills reads as exported_<name>, and an instrument declaring one is refused. maxSeriesPerMetric counts only series with a point in the last hour, and a Metrics.Write sample's optional job and instance labels name the target it is stored under.
* Keep application metrics in the SQLite database beside the application's data: one import gives the series and points tables, the store with retention, downsampling and a series limit, and every instrument, sink, query kind and the maintenance service of the metrics module.
* The point table kind declares a maintenance index, metrics_<table>_maintenance on (tier, rolled, time_ms), which the schema creates beside the unique point index so maintenance finds due work without reading every series.
### Fixed
* The SQLite store's documentation names the series index as the schema creates it, `metrics_<table>_name_job` on (`name`, `job`), and lists the series table's `job` and `instance` columns.

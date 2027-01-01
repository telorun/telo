# Changelog

## 0.8.0 - 2026-12-31
### Added
* A Prometheus metrics source answers `readPointsWithin` and `listSeriesWithin`, so a reader of it can promise a time limit.
* A query the API refuses or fails is reported on its request's record with the error, and no longer on a second line of its own.

## 0.7.0 - 2026-12-29
### Added
* Breaking: an absolute `url` gets the `client`'s credential and headers only on that client's own origins; set its `baseUrl`, or list the server under its `credentialOrigins`.
### Fixed
* The controller holds no comment and is ASCII, so Node keeps it in memory at one byte per character; the license notices of the code it inlines ship as `<path>.LEGAL.txt` beside it.

## 0.6.0 - 2026-12-26
### Added
* Requires the next telo release, because the modules it imports now mark their retryable failures and repeated hazards.

## 0.5.0 - 2026-12-21
### Added
* Requires the telo release that reads a kind's role from `extends:`; an older runtime refuses it with MODULE_REQUIRES_NEWER_RUNTIME.

  - Its kinds state their role with `extends:` instead of `capability:`.
### Fixed
* Prometheus requests are sent through the client's send, so its TLS, proxy, redirect limit, retry policy and a single re-ask after a 401 apply.

## 0.3.0 - 2026-12-13
### Added
* The module marks its `metrics` import `reexport: true` in place of hand-written `Metrics.*` export entries; one import now also gives `Write`.

## 0.2.0 - 2026-12-07
### Added
* A new prometheus module: Prometheus.QueryApi is a mount serving the Prometheus HTTP API (query, query_range, series, labels, label values, metadata, exemplars, buildinfo) over a metric source for Grafana and promtool, and Prometheus.Source reads any Prometheus-API server as a Metrics.Source; one import also gives the instruments and every query kind.
* Every metrics read operation answers an object that can grow: Metrics.Query and Evaluate answer { samples } (the stream), EvaluateRange, Series and Exemplars answer { series }, LabelNames { names } and LabelValues { values }, and an observable instrument's observe answers { measurements: [{ attributes, value }] } from any executable, so a Telo.Sequence over SQL can report a queue depth. Breaking: read steps.<name>.result.samples (and .series, .names, .values) instead of the bare list or stream, and wrap an observe value in { measurements }.
* Prometheus.Source maps a remote series' job and instance labels to the series' target, so a Telo query API's series come back with the same identity; the docs name job, instance and target_info beside the otel_scope labels.

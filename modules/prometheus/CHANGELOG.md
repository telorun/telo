# Changelog

## 0.3.0 - 2026-12-13
### Added
* The module marks its `metrics` import `reexport: true` in place of hand-written `Metrics.*` export entries; one import now also gives `Write`.

## 0.2.0 - 2026-12-07
### Added
* A new prometheus module: Prometheus.QueryApi is a mount serving the Prometheus HTTP API (query, query_range, series, labels, label values, metadata, exemplars, buildinfo) over a metric source for Grafana and promtool, and Prometheus.Source reads any Prometheus-API server as a Metrics.Source; one import also gives the instruments and every query kind.
* Every metrics read operation answers an object that can grow: Metrics.Query and Evaluate answer { samples } (the stream), EvaluateRange, Series and Exemplars answer { series }, LabelNames { names } and LabelValues { values }, and an observable instrument's observe answers { measurements: [{ attributes, value }] } from any executable, so a Telo.Sequence over SQL can report a queue depth. Breaking: read steps.<name>.result.samples (and .series, .names, .values) instead of the bare list or stream, and wrap an observe value in { measurements }.
* Prometheus.Source maps a remote series' job and instance labels to the series' target, so a Telo query API's series come back with the same identity; the docs name job, instance and target_info beside the otel_scope labels.

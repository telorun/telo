# Changelog

## 0.2.0 - 2026-12-07
### Added
* A new module: scheduled alerting and recording rules kept in the application's own database, so replicas share one schedule and a restart neither drops nor repeats an alert. One import gives the rules, the ruler and the evaluator, the runtime group operations and the store.
* `AlertRules.GetGroup` is re-exported, reading a saved rule group whole by version.

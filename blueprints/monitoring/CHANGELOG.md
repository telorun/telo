# Changelog

## 0.2.0 - 2026-12-07
### Added
* A monitoring stack from one import: metrics kept in the application's SQLite database, an alert manager that emails what fires, an evaluator for declared and saved rule groups, and a web console with an alerts console, a metrics explorer and a rule editor. The application boots it with one `targets:` entry, `!ref Monitoring.stack`, and references `metricsStore`, `ruleStore`, `manager` and `server`.

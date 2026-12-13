# Changelog

## 0.3.0 - 2026-12-13
### Added
* The module marks its `alerting` and `alerting-sql` imports `reexport: true` in place of hand-written `Alerting.*` export entries; one import still gives the manager, its operations, receivers, time intervals, escalation, shapes and events.

## 0.2.0 - 2026-12-07
### Added
* A new module: an alert manager's state kept in the application's own database, with deliveries in a named queue table, safe from any number of replicas.

# Changelog

## 0.7.0 - 2026-12-29
### Fixed
* The controller holds no comment and is ASCII, so Node keeps it in memory at one byte per character; the license notices of the code it inlines ship as `<path>.LEGAL.txt` beside it.

## 0.6.0 - 2026-12-26
### Added
* Requires the next telo release, because the modules it imports now mark their retryable failures and repeated hazards.

## 0.5.0 - 2026-12-21
### Added
* Requires the telo release that reads a kind's role from `extends:`; an older runtime refuses it with MODULE_REQUIRES_NEWER_RUNTIME.

  - Its kinds state their role with `extends:` instead of `capability:`.

## 0.3.0 - 2026-12-13
### Added
* The module marks its `alerting` and `alerting-sql` imports `reexport: true` in place of hand-written `Alerting.*` export entries; one import still gives the manager, its operations, receivers, time intervals, escalation, shapes and events.

## 0.2.0 - 2026-12-07
### Added
* A new module: an alert manager's state kept in the application's own database, with deliveries in a named queue table, safe from any number of replicas.

# Changelog

## 0.9.0 - 2026-12-29
### Added
* Its screens and docs write page nodes as `ui` kinds (`Ui.Value`, `Ui.QueryView`, `Ui.NavigationPage`), so they need the `ui` release that declares them.

## 0.8.0 - 2026-12-26
### Added
* Requires the next telo release, because the modules it imports now mark their retryable failures and repeated hazards.
### Fixed
* Its `UiReact.App` holds its pages in a `Ui.PageRouter`, as `UiReact.App` now requires.

## 0.2.0 - 2026-12-07
### Added
* A monitoring stack from one import: metrics kept in the application's SQLite database, an alert manager that emails what fires, an evaluator for declared and saved rule groups, and a web console with an alerts console, a metrics explorer and a rule editor. The application boots it with one `targets:` entry, `!ref Monitoring.stack`, and references `metricsStore`, `ruleStore`, `manager` and `server`.

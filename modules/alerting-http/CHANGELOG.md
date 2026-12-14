# Changelog

## 0.3.0 - 2026-12-13
### Added
* The module marks its `alerting` import `reexport: true` in place of hand-written `Alerting.*` export entries; one import now also gives the events its operations announce (`AlertFired`, `AlertResolved`, `AlertAcknowledged`, `SilenceCreated`, `SilenceExpired`).

## 0.2.0 - 2026-12-07
### Added
* A mount serving Alertmanager's v2 API (AlertingHttp.Api) and an alert manager reached over it (AlertingHttp.Manager), and a mount serving Prometheus' rules API with rule-group management (AlertRulesHttp.Api).
### Fixed
* Requires the next telo release, which its HTTP client dependency now needs: redirects are followed before success is judged and network failures carry declared codes.

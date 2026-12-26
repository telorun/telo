# Changelog

## 0.6.0 - 2026-12-26
### Added
* Alert posts to a remote manager state `idempotent: true`, so a `retry:` around them repeats after any failure.

## 0.5.0 - 2026-12-21
### Added
* Requires the telo release that reads a kind's role from `extends:`; an older runtime refuses it with MODULE_REQUIRES_NEWER_RUNTIME.

  - Its kinds state their role with `extends:` instead of `capability:`.
### Fixed
* Alert manager requests are sent through the client's send, so its TLS, proxy, redirect limit, retry policy and a single re-ask after a 401 apply.

## 0.3.0 - 2026-12-13
### Added
* The module marks its `alerting` import `reexport: true` in place of hand-written `Alerting.*` export entries; one import now also gives the events its operations announce (`AlertFired`, `AlertResolved`, `AlertAcknowledged`, `SilenceCreated`, `SilenceExpired`).

## 0.2.0 - 2026-12-07
### Added
* A mount serving Alertmanager's v2 API (AlertingHttp.Api) and an alert manager reached over it (AlertingHttp.Manager), and a mount serving Prometheus' rules API with rule-group management (AlertRulesHttp.Api).
### Fixed
* Requires the next telo release, which its HTTP client dependency now needs: redirects are followed before success is judged and network failures carry declared codes.

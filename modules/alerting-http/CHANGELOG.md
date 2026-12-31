# Changelog

## 0.8.0 - 2026-12-31
### Added
* A request the API refuses or fails, an unknown silence included, is reported on its request's record with the error, and no longer on a second line of its own.

## 0.7.0 - 2026-12-29
### Added
* Breaking: an absolute `url` gets the `client`'s credential and headers only on that client's own origins; set its `baseUrl`, or list the server under its `credentialOrigins`.
### Fixed
* The controller holds no comment and is ASCII, so Node keeps it in memory at one byte per character; the license notices of the code it inlines ship as `<path>.LEGAL.txt` beside it.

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

# Changelog

## 0.4.0 - 2026-12-29
### Added
* A page led where its host may not connect is answered `403` with `ERR_PLAYWRIGHT_EGRESS_DENIED`.
### Fixed
* The controller holds no comment and is ASCII, so Node keeps it in memory at one byte per character; the license notices of the code it inlines ship as `<path>.LEGAL.txt` beside it.

## 0.2.0 - 2026-12-23
### Added
* New module `playwright-server`: put the browsers of any `Playwright.Host` behind an HTTP API with `PlaywrightServer.Api`, a mount for an `Http.Server`.

  - One request per operation, a problem document with the contract's code and `data` for every failure, and binary screenshots and uploads.

  - `allowRunCode` lets callers run Playwright scripts; it is off unless set.

  - The wire is a normative page with a vector set, `conformance/wire.json`, for a client or a server in another language.

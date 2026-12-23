# Changelog

## 0.2.0 - 2026-12-23
### Added
* New module `playwright-server`: put the browsers of any `Playwright.Host` behind an HTTP API with `PlaywrightServer.Api`, a mount for an `Http.Server`.

  - One request per operation, a problem document with the contract's code and `data` for every failure, and binary screenshots and uploads.

  - `allowRunCode` lets callers run Playwright scripts; it is off unless set.

  - The wire is a normative page with a vector set, `conformance/wire.json`, for a client or a server in another language.

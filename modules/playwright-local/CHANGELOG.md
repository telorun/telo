# Changelog

## 0.2.0 - 2026-12-23
### Added
* New module `playwright-local`: run Chromium, Firefox or WebKit inside the application as a `PlaywrightLocal.Host`, with every `playwright` operation from one import.

  - `executable` starts an installed browser by its channel or path; without it the build Playwright is made for is downloaded into the `browsers` need.

  - `journal` keeps sessions through a browser crash, a restart or a killed host, encrypted with the `encryptionKey` need.

  - `allowedOrigins` and `blockedOrigins` limit what pages load, redirects included.

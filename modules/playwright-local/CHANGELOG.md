# Changelog

## 0.5.0 - 2027-01-02
### Added
* Breaking: runs on the telo that reads needs as `needs.<name>`, on which earlier versions of this module no longer start; run `telo upgrade` for its import.

## 0.4.0 - 2026-12-29
### Added
* `egress` on `Pw.Host` lists the only destinations its browser may connect to, judged on the address of every connection, redirects included; a page led elsewhere is `ERR_PLAYWRIGHT_EGRESS_DENIED`.
### Fixed
* The controller holds no comment and is ASCII, so Node keeps it in memory at one byte per character; the license notices of the code it inlines ship as `<path>.LEGAL.txt` beside it.

## 0.3.0 - 2026-12-26
### Fixed
* An operation whose click, key press or script sends the page to a refused origin always fails with `ERR_PLAYWRIGHT_ORIGIN_REFUSED`, in every engine, instead of sometimes succeeding.

## 0.2.0 - 2026-12-23
### Added
* New module `playwright-local`: run Chromium, Firefox or WebKit inside the application as a `PlaywrightLocal.Host`, with every `playwright` operation from one import.

  - `executable` starts an installed browser by its channel or path; without it the build Playwright is made for is downloaded into the `browsers` need.

  - `journal` keeps sessions through a browser crash, a restart or a killed host, encrypted with the `encryptionKey` need.

  - `allowedOrigins` and `blockedOrigins` limit what pages load, redirects included.

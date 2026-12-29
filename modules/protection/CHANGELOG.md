# Changelog

## 0.6.1 - 2026-12-29
### Fixed
* The controller holds no comment and is ASCII, so Node keeps it in memory at one byte per character; the license notices of the code it inlines ship as `<path>.LEGAL.txt` beside it.

## 0.6.0 - 2026-12-21
### Added
* Requires the telo release that reads a kind's role from `extends:`; an older runtime refuses it with MODULE_REQUIRES_NEWER_RUNTIME.

  - Its kinds state their role with `extends:` instead of `capability:`.

## 0.5.0 - 2026-12-13
### Added
* `Protection.PasswordThrottle` keys its budget on the SHA-256 of `Auth.normalizeIdentifier(identifier)` instead of the raw identifier, so `ALICE`, `Alice` and a fullwidth spelling spend one budget. The wrapped checker still receives the identifier as presented.

## 0.4.0 - 2026-11-24
### Added
* The password throttle's docs now point at `Http.Server`'s `authentication.throttle` for per-client-address limiting, which bounds refused credentials per address before any verifier runs, beside this kind's per-account bound.

## 0.2.2 - 2026-11-09
### Fixed
* `requires.telo` now holds the measured floor, raised to the highest floor among the workspace modules this module imports.

## 0.2.0 - 2026-11-06
### Added
* New module: Protection.PasswordThrottle, an Auth.PasswordVerifier that counts failed attempts per identifier on a RateLimit.Budget and answers throttled, without calling the wrapped checker, once the budget is spent. A success settles its reservation to nothing.

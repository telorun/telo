# Changelog

## 0.4.1 - 2026-12-29
### Fixed
* The controller holds no comment and is ASCII, so Node keeps it in memory at one byte per character; the license notices of the code it inlines ship as `<path>.LEGAL.txt` beside it.

## 0.4.0 - 2026-12-21
### Added
* Requires the telo release that reads a kind's role from `extends:`; an older runtime refuses it with MODULE_REQUIRES_NEWER_RUNTIME.

  - Its kinds state their role with `extends:` instead of `capability:`.

## 0.3.0 - 2026-12-13
### Added
* The module re-exports the `auth` contract's shapes its verifier names (`SignaturePresentation`, `VerifierOutput`, …), so typing against them needs no import of `auth`.

## 0.2.1 - 2026-11-29
### Fixed
* Reads the current instant from the kernel clock, so its expiries, leeways, wake times and stored timestamps follow TELO_HOST_CLOCK_START like the rest of the application.

## 0.2.0 - 2026-11-24
### Added
* New module AuthSignature with AuthSignature.Verifier: verifies HMAC-SHA-256 and Ed25519 signatures over signed bytes against keys that each state their algorithm, with secret rotation, maxSignatureAge and clockTolerance freshness, and expiry. Replay is left to the receiver's idempotency.

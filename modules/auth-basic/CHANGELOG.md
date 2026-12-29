# Changelog

## 0.5.1 - 2026-12-29
### Fixed
* The controller holds no comment and is ASCII, so Node keeps it in memory at one byte per character; the license notices of the code it inlines ship as `<path>.LEGAL.txt` beside it.

## 0.5.0 - 2026-12-21
### Added
* Requires the telo release that reads a kind's role from `extends:`; an older runtime refuses it with MODULE_REQUIRES_NEWER_RUNTIME.

  - Its kinds state their role with `extends:` instead of `capability:`.

## 0.4.0 - 2026-12-13
### Added
* The module re-exports the `auth` contract's shapes its verifier names (`Presentation`, `VerifierOutput`, …), so typing against them needs no import of `auth`.
* The README shows a declared user behind `Identity.PasswordVerifier`, which now holds the hasher, with roles assigned through `Authz.DeclaredAssignments`.

## 0.2.1 - 2026-11-09
### Fixed
* `requires.telo` now holds the measured floor, raised to the highest floor among the workspace modules this module imports.

## 0.2.0 - 2026-11-06
### Added
* New module: AuthBasic.Verifier, an HTTP Basic verifier that hands the identifier and password from Http.FromBasic to any Auth.PasswordVerifier. Every refusal carries the Basic realm challenge with charset UTF-8, the reason stays out of the response, and Digest authentication is deliberately not offered.

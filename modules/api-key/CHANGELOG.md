# Changelog

## 0.7.0 - 2027-01-02
### Added
* The principal `ApiKey.Verifier` answers carries `claims.expiresAt`: when the key ends, or null when it does not.

## 0.6.0 - 2026-12-29
### Added
* A step's `retry:` raises a store's `ERR_…_STORE_INCONSISTENT` at once, since calling again fails the same way.
### Fixed
* The controller holds no comment and is ASCII, so Node keeps it in memory at one byte per character; the license notices of the code it inlines ship as `<path>.LEGAL.txt` beside it.

## 0.5.0 - 2026-12-21
### Added
* Requires the telo release that reads a kind's role from `extends:`; an older runtime refuses it with MODULE_REQUIRES_NEWER_RUNTIME.

  - Its kinds state their role with `extends:` instead of `capability:`.

## 0.3.1 - 2026-11-29
### Fixed
* Reads the current instant from the kernel clock, so its expiries, leeways, wake times and stored timestamps follow TELO_HOST_CLOCK_START like the rest of the application.

## 0.2.0 - 2026-11-06
### Added
* New module: API keys for authenticating the callers of an API. A key carries a checksum, so a mistyped one is refused before any lookup, and only its SHA-256 digest is kept. ApiKey.Verifier routes a presented key by its prefix across key sources, answering with the owner, scopes and key id as the caller; ApiKey.DeclaredKeys holds keys written in the manifest as digests, minted by ApiKey.Generate; ApiKey.Issue, List, Revoke and Rotate manage keys against an ApiKey.Store, whose interface a database-backed store implements.

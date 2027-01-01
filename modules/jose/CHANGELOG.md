# Changelog

## 0.6.0 - 2026-12-31
### Added
* `@telorun/jose` exports `signToken`, and a `JoseKeySet` answers `settings()`: how long a replaced key keeps verifying and how long a replica may still sign with it.
### Fixed
* Field descriptions holding a comma are no longer cut off at it, so editor hover and completion show the whole sentence.

## 0.5.1 - 2026-12-29
### Fixed
* The controller holds no comment and is ASCII, so Node keeps it in memory at one byte per character; the license notices of the code it inlines ship as `<path>.LEGAL.txt` beside it.

## 0.4.0 - 2026-12-21
### Added
* Requires the telo release that reads a kind's role from `extends:`; an older runtime refuses it with MODULE_REQUIRES_NEWER_RUNTIME.

  - Its kinds state their role with `extends:` instead of `capability:`.

## 0.3.4 - 2026-11-29
### Fixed
* Reads the current instant from the kernel clock, so its expiries, leeways, wake times and stored timestamps follow TELO_HOST_CLOCK_START like the rest of the application.

## 0.3.2 - 2026-11-22
### Security
* Refreshed locked dependency versions within their declared ranges, as part of a workspace-wide refresh that clears known security advisories.

## 0.3.1 - 2026-11-09
### Fixed
* `requires.telo` now holds the measured floor, raised to the highest floor among the workspace modules this module imports.

## 0.3.0 - 2026-11-06
### Added
* Jose.PublicKeys mounted on a route with no `inputs:` is dispatched `{}` instead of the request; it ignores its inputs, so what it answers is unchanged.
* Jose.Sign gains embedPublicKey and the dpop+jwt type, so it can mint a DPoP proof: a token whose protected header carries the signing key's public JWK.

## 0.2.0 - 2026-11-04
### Added
* New module: JWT signing and verification with ES256, RS256, EdDSA or HS256 key sets — managed sets kept as one record in a key/value store with private keys wrapped under an HKDF-derived key and rotation that converges across replicas, or static sets from secrets; remote key sets by JWKS URL or issuer discovery; a published JWKS; verification that returns why a token was refused; and sealed values (JWE dir + A256GCM) with secret rotation.

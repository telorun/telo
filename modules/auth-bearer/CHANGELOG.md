# Changelog

## 0.10.0 - 2026-12-29
### Added
* `AuthBearer.DeclaredTokens` accepts a fixed set of bearer tokens from the manifest, each naming its caller and scopes, with no authorization server.
### Fixed
* The controller holds no comment and is ASCII, so Node keeps it in memory at one byte per character; the license notices of the code it inlines ship as `<path>.LEGAL.txt` beside it.

## 0.9.0 - 2026-12-26
### Added
* Requires the next telo release, because the modules it imports now mark their retryable failures and repeated hazards.

## 0.8.0 - 2026-12-21
### Added
* Requires the telo release that reads a kind's role from `extends:`; an older runtime refuses it with MODULE_REQUIRES_NEWER_RUNTIME.

  - Its kinds state their role with `extends:` instead of `capability:`.

## 0.6.0 - 2026-12-13
### Added
* Docs note that Authz.RbacPolicy never reads a principal's asserted roles and permissions.
* The module re-exports the `auth` contract's shapes its verifiers name (`TokenPresentation`, `VerifierOutput`, …), so typing against them needs no import of `auth`.

## 0.5.0 - 2026-12-07
### Fixed
* Requires the next telo release, which its HTTP client dependency now needs: redirects are followed before success is judged and network failures carry declared codes.

## 0.4.1 - 2026-11-29
### Fixed
* Reads the current instant from the kernel clock, so its expiries, leeways, wake times and stored timestamps follow TELO_HOST_CLOCK_START like the rest of the application.

## 0.3.1 - 2026-11-22
### Security
* Refreshed locked dependency versions within their declared ranges, as part of a workspace-wide refresh that clears known security advisories.

## 0.2.1 - 2026-11-09
### Fixed
* `requires.telo` now holds the measured floor, raised to the highest floor among the workspace modules this module imports.

## 0.2.0 - 2026-11-06
### Added
* `AuthBearer.Jwt` and `AuthBearer.Introspection` publish `challenges` in their readings: `Bearer`, plus `DPoP` with `algs` when DPoP proofs are verified, for a transport answering a request that presented no token.
* issuer moves up to AuthBearer.AccessTokenVerifier, required and typed from Auth.Issuer, and AuthBearer.Jwt and AuthBearer.Introspection publish it as issuer in their readings for protected-resource metadata.
* New module: verifies OAuth 2.0 access tokens for an API. AuthBearer.Jwt checks signed JWT access tokens against an issuer's keys and AuthBearer.Introspection asks the issuer's introspection endpoint, both enforcing audience, issuer, expiry and type, optional revocation with AuthBearer.Revoke, and DPoP or client-certificate bound tokens, and answering with the caller's principal or a refusal with its challenge.

# Changelog

## 0.5.2 - 2026-12-31
### Fixed
* The `Auth.Principal` documentation says what `acr` states: a verifier whose credential is weaker than a sign-in names that with an absolute URI it owns.

## 0.5.1 - 2026-12-29
### Fixed
* The controller holds no comment and is ASCII, so Node keeps it in memory at one byte per character; the license notices of the code it inlines ship as `<path>.LEGAL.txt` beside it.

## 0.5.0 - 2026-12-21
### Added
* Requires the telo release that reads a kind's role from `extends:`; an older runtime refuses it with MODULE_REQUIRES_NEWER_RUNTIME.

  - Its kinds state their role with `extends:` instead of `capability:`.

## 0.4.0 - 2026-12-13
### Added
* `Auth.normalizeIdentifier(text)` and its TypeScript twin `normalizeIdentifier` (the `@telorun/auth` code specifier) give a user identifier one normal form: NFKC, lower-case, NFKC, trim. Identifiers equal under it are one identifier to every `Auth.PasswordVerifier`; the package is renamed `@telorun/auth`.
* `Auth.Policy`'s input contract requires only `principal` and `action`: an absent `resource` is null and an absent `context` is `{}`, so a transport lets the author write the other inputs.

## 0.3.0 - 2026-11-24
### Added
* Auth.Presentation gains a fifth variant, Auth.SignaturePresentation (type signature): the exact signed bytes, the signatures presented, and the key id, algorithm, created and expires the request claimed.

## 0.2.1 - 2026-11-09
### Fixed
* `requires.telo` now holds the measured floor: the lowest published telo that reads this module.

## 0.2.0 - 2026-11-06
### Added
* A verifier's reading now publishes `challenges`, the WWW-Authenticate challenges it asks for a credential with when a request presents none; `Auth.TrustedHeader` publishes an empty list. The verifier and policy docs state that a transport answers a thrown failure with its own code.
* Auth.Issuer names the authorization server a verifier trusts, and Auth.Verifier reserves the key issuer for it: a verifier declaring one publishes it in its reading as configured, which a transport advertises in protected-resource metadata. Auth.TrustedHeader's recorded issuer is now principalIssuer.
* New module: the shared vocabulary of inbound authentication — the authenticated principal, credential presentations (token, basic, certificate, asserted), verifier, password-verifier and policy contracts — and a verifier for identities asserted by a trusted reverse proxy.

# Changelog

## 0.2.1 - 2026-12-29
### Fixed
* The published JavaScript holds no comment and is ASCII, so Node keeps it in memory at one byte per character; type declarations keep their documentation.

## 0.2.0 - 2026-12-05
### Added
* New Rust crate telorun-secret-seed: the secret seed encoding and its refusals, the secret-seed file read-or-create and the child seed derivation, answering as @telorun/secret-seed answers and held to the same vectors.

## 0.1.0 - 2026-11-22
### Added
* New package @telorun/secret-seed: the 32-byte secret seed a host derives generated secrets from — its unpadded base64url encoding and refusals naming their source, generating a seed, the secret-seed file read-or-create, and the child-seed derivation (HKDF-SHA256, empty salt, the label as info), with language-neutral conformance vectors.

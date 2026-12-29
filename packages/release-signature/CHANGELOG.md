# Changelog

## 0.4.1 - 2026-12-29
### Fixed
* The published JavaScript holds no comment and is ASCII, so Node keeps it in memory at one byte per character; type declarations keep their documentation.

## 0.4.0 - 2026-12-21
### Added
* Releases signed by the platform repository's release key verify.

## 0.3.0 - 2026-12-13
### Added
* A release payload of `release: 2` lists `libc` (`gnu`, `musl` or `null`) on every file that has an `os`, with `os` and `arch` in the OCI vocabulary. Both generations are read into one model: a `release: 1` payload is normalised by a frozen reading of the v1 asset grammar (a `cli` linux file's `libc` from its name, `x64` read as `amd64`, every other file `null`), so no consumer parses a file name.
* The README names the agent's state directory /var/lib/telo-agent.
### Fixed
* The README lists every role and the libc a control-plane release's files carry.

## 0.2.1 - 2026-12-05
### Security
* The embedded root keys are the real offline roots and the embedded keys file lists the real release key, so a published verifier no longer trusts the committed test roots, whose private keys anyone can derive. Rust tests embed the test roots through the crate's new test-roots feature, which a build with TELO_REQUIRE_RELEASE_ROOTS=1 refuses.

## 0.2.0 - 2026-12-05
### Added
* New package @telorun/release-signature and its Rust crate telorun-release-signature (the verifying half): Telo release signing with DSSE envelopes over Ed25519, the release and release-keys payloads, embedded root keys and an embedded keys set, the one verification order, never-backwards by SemVer precedence, and the refusals release_signature_invalid and release_older. A control-plane release also lists the upstream images it was pinned to, unmodified, under the roles deploy-proxy and acme-client. The keys set in force is the highest version among the attached, the accepted and the embedded one, and a key that stopped signing stays listed with exactly the releases it signed, so a rotation re-signs nothing. The embedded roots are committed test roots until the maintainer replaces them; publishing the npm package, and compiling the crate with TELO_REQUIRE_RELEASE_ROOTS=1, refuse while they are.

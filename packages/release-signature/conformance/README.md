# Release signature vectors

Run by the npm package and by the crate `telorun-release-signature`.

`vectors.json` is written by `generate-vectors.mjs` (`node generate-vectors.mjs`), from the committed **test** keys (a seed is the SHA-256 of `telo-release-signature-test/<label>`), with its own DSSE and signing over `node:crypto`.

- `rfc8032`: Ed25519 reference vectors (secret, public key, message, signature, all hex) the crypto beneath the package must reproduce.
- `pae`: DSSE v1 pre-authentication encoding (`payloadType`, `payload` as text, `pae` as text).
- `verify`: `{ name, roots, embedded, accepted, attached, release, expected, expect }`; `accepted` and `attached` are null where there is none. Verification must succeed with `expect` (`keysVersion`, `signedBy`) or fail with `code` `release_signature_invalid`. `learned` is the version of the attached envelope to keep as the accepted one, whether or not the release is then refused, or null. Rows cover which of the three sets is in force, open and closed keys (a closed key listing and not listing the payload), an old attached set under a newer held one, sets no root vouches for (attached; accepted on both sides of the embedded version), keys payloads that are refused (an unknown member among them), and every failure of the release envelope itself.
- `versions`: `{ running, candidate, expect }`, SemVer precedence for never-backwards: `newer`, `same` or `release_older`.

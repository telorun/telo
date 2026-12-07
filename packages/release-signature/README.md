# @telorun/release-signature

Telo release signing: DSSE envelopes over Ed25519, the two payloads, the root keys embedded in every verifier, the one order verification runs in, and the never-backwards rule. The npm package uses only `node:crypto` (Node 20+) and depends on nothing; the CLI and the release scripts verify and sign through it. The crate `telorun-release-signature` is its verifying half in Rust, for the control plane and the deploy agent.

This README is the specification. `conformance/` holds the vectors.

## Trust

Two levels, no external party:

- **Root keys** are offline and embedded in the verifier: two public keys, one in use and one spare. A root signs only the keys file.
- **Release keys** live in CI and sign each release. The keys file lists them: an **open** key vouches for any release; a **closed** one, which no longer signs, only for the releases listed with it.

There is no expiry and no transparency log, so an installation that has been offline for years still verifies a new release.

`keyid` is the lowercase hex SHA-256 of the raw 32-byte public key. Keys and signatures are unpadded base64url; so is an envelope's `payload`. A private key is its 32-byte seed in the same encoding.

## Envelopes

Both files are [DSSE](https://github.com/secure-systems-lab/dsse) envelopes `{ payloadType, payload, signatures: [{ keyid, sig }] }`. The signature is over the DSSE v1 pre-authentication encoding `DSSEv1 <len(type)> <type> <len(payload)> <payload>` of the exact payload bytes, which are never canonicalized. One valid signature by a listed key suffices; a signature of an unknown key is skipped.

| File | `payloadType` | Signed by |
| --- | --- | --- |
| `release-keys.dsse.json` | `application/vnd.telo.release-keys.v1+json` | a root |
| `release.dsse.json` | `application/vnd.telo.release.v1+json` | a listed release key |

**Keys payload:** `{ version, keys: [{ keyid, publicKey, releases? }] }`. `version` is a positive integer that only grows; each `keyid` must be the SHA-256 of its key; no key is listed twice. One file and one version sequence serve both products.

- Without `releases` the key is **open**: it vouches for any release.
- With `releases: ["sha256:<hex>", …]` — at least one, none twice — it is **closed**: it vouches only for these. Each digest is over the exact DSSE payload bytes of a `release.dsse.json`, and the envelope must still carry a valid signature by that key.
- A key with nothing legitimate to vouch for is removed.

The payload is closed: an unknown member is refused, since a reader that ignored a restriction would trust too much. A new restriction is a new `payloadType`.

**Release payload:** `{ release: 2, product, version, publishedAt, images, files, contracts?, agentGenerations? }`:

- `product` is `telo` or `control-plane`; `version` a SemVer version; `publishedAt` an RFC 3339 timestamp.
- `images`: `{ role (runtime | control-plane | deploy-agent | deploy-proxy | acme-client), repository, tag, digest, platforms: [{ os, arch, libc (a string or null), abi?, digest }] }`, every digest `sha256:<64 hex>`; `digest` is the index digest.
- `files`: `{ name, role, os?, arch?, libc?, bytes, sha256 }`, a plain file name, no name twice. `os` and `arch` are in the OCI / GOOS vocabulary (`linux`, `darwin`, `windows`; `amd64`, `arm64`). `libc` is present exactly when `os` is, and is `gnu`, `musl` or `null` — `null` is a file that runs on any C library (static, macOS, Windows), the same shape as `images[].platforms[].libc`. No consumer parses a file name.
- `contracts: { deploy: [1] }` is required on `telo`; `agentGenerations: [1]` on `control-plane`.

Product `telo` `X` lists the image `docker.io/telorun/node:<X>-slim` (role `runtime`, libc `gnu`, `abi` the runtime's `node-<NODE_MODULE_VERSION>`) and the CLI archives: each `telo-<X>-<os>-<arch>[-<libc>].tar.gz|zip` with role `cli`. Product `control-plane` `Y` lists its two images (libc `musl`), the pinned upstream ones, and the files `control-plane.sh` (role `install`), `compose.yaml` (`compose`), `docker.sh` and `install.sh` (`agent-install`), `telo-control-plane` (`host-command`), `THIRD_PARTY_NOTICES` (`notices`), the agent's executables `telo-agent-<Y>-linux-<arch>` (`agent`, libc `gnu`) and their `checksums.txt` (`agent-checksums`). An upstream image is listed unmodified under its own repository and tag, by the digest Telo pinned: role `deploy-proxy` is the official Caddy image (`docker.io/library/caddy`), role `acme-client` the official lego image (`docker.io/goacme/lego`). The same two roles name the upstream archives among `files` (libc `null`), for a machine without a container engine.

A payload of `release: 1` is still read: a frozen normaliser turns each file into the model above. Its `libc` is read from the v1 asset grammar `telo-<X>-<os>-<arch>[-<libc>].tar.gz|zip`, matched exactly against the file's own `os` and `arch`, for role `cli` linux files only (no suffix is `gnu`); every other v1 file with an `os` gets `null`. A v1 `arch` of `x64` is `amd64`. Readers accept 1 and 2; a signer writes 2 only once every reader it must serve reads it (the signing script's `--release-generation`).

## Verification

It always runs as the **installed** build, never the incoming one, and stops at the first failure.

`currentReleaseKeys({ attached, accepted })` answers the keys set in force:

1. **Candidates** are three whole envelopes: the one attached to the release, the one this installation accepted last, and the one embedded in this build (`EMBEDDED_RELEASE_KEYS`).
   - An attached envelope this build's roots do not verify contributes nothing: it may be signed by a root added or dropped since, and the release then still verifies by the others.
   - An attached envelope a root signed whose payload this build cannot read is refused.
   - An accepted envelope that does not verify is dropped when its version is at or below the embedded one. Above it, or with no readable version, this build is too old for the keys it once accepted, and everything is refused.
2. **The highest version wins**, alone; the sets are never joined. On equal versions the order is embedded, accepted, attached.

`learned` is the attached envelope when it verifies and is higher than the accepted one. The caller keeps it as the new accepted one **at once**, even when the release that carried it is then refused: a revocation is learned whoever delivers it.

`verifyRelease({ keys, release, expected })` then, under that set:

3. The release envelope verifies by one listed key: an open one, or a closed one listing its payload digest. Otherwise the refusal names the `keyid` and the keys version that does not trust it for this release.
4. `product` and `version` are the ones asked for.
5. Every image digest and file hash is checked before use (`checkReleaseFile`, `releaseFileCheck` for a stream).

It returns the validated release, `keysVersion` and the key that signed. Every failure is a `ReleaseSignatureError` with code `release_signature_invalid`. An attached keys file older than the one held is no failure.

| Installation | Where the accepted envelope is kept |
| --- | --- |
| CLI | `release-keys.dsse.json` beside `credentials.json` |
| agent | `/var/lib/telo-agent/release-keys.dsse.json` |
| control plane | its store, replaced by compare-and-set on `version` |
| control plane's machine | `/opt/telo-control-plane/release-keys.dsse.json` |

**Never backwards:** `decideVersion({ running, candidate })` compares by SemVer precedence (build metadata ignored): a lower version is refused as `release_older`, an equal one is `"same"`, a no-op. The caller compares versions of one product.

## Signing

`signRelease(payload, { keyid, privateKey })` validates the payload, refuses a key that is not an **open** entry of the committed `release-keys.dsse.json`, and verifies its own result before answering it. `signedRelease(payload, envelope)` is the row that records it. `signReleaseKeys(payload, root)` signs a keys file; `serializeEnvelope` writes either file's text; `generateKeyPair()` makes a key.

Two committed files:

- `release-keys.dsse.json` is the source of truth: what a build embeds (`scripts/embed.mjs` writes the Node package's `embedded-release-keys.ts` from it; the crate embeds the file) and the bytes every release attaches. `scripts/check-release-keys.mjs --base <ref>` refuses a changed payload at an unchanged or lower version.
- `signed-releases.json`, not published, has one row `{ product, version, keyid, payload }` per signed release, candidates included, `payload` being the payload digest. Rows are added when a release is recorded on main (`scripts/signed-releases.mjs`, over every release of the recorded line), each proven by the signature attached to its GitHub release.

## Where a release is published

Every release of either product, candidates included, carries both envelopes in two places, the same bytes:

- as assets of its GitHub release, `v<X>` or `apps/control-plane@<Y>`, beside the files the payload lists and the air-gapped bundles (`telo-<X>-bundle-linux-<arch>.tar`, `telo-control-plane-<Y>-linux-<arch>.tar`), which the payload does not list since they hold it;
- as the OCI artifact `ghcr.io/telorun/releases/telo:<X>` or `ghcr.io/telorun/releases/control-plane:<Y>`: `artifactType` `application/vnd.telo.release.v1+json`, the empty config, `release.dsse.json` and `release-keys.dsse.json` as the first two layers (a reader tells them apart by `payloadType`), then one layer per listed file in the payload's order, each titled `org.opencontainers.image.title`, its digest the hash the payload states.

A bundle is a plain tar of an OCI image layout: each image the payload names, for its platform, byte for byte as its registry serves it (the index, the platform manifest named in `index.json` with its tag, config and layers, and `manifest.json` for an engine that loads the older form), the artifact's manifest listed in `index.json` with its `artifactType`, and its blobs. A control plane's bundle also holds one complete telo release and `THIRD_PARTY_NOTICES` at its root.

## Rotation

Routine, with no release re-signed or re-attached:

1. Replace `TELO_RELEASE_SIGNING_KEY`. Signing is refused until the new key is an open entry of the committed keys file, so nothing is signed during the gap.
2. Build the old key's `releases` from its rows in `signed-releases.json`, adding any release published since the last record.
3. With the offline root, sign `version + 1` (`signReleaseKeys`): the new key open, the old one closed. Run `node packages/release-signature/scripts/embed.mjs`.
4. Commit the file on main and cherry-pick it to the live branch. Destroy the old private key.

Every release the old key signed still verifies, by pin, by rollback and from a bundle, under the new set. A later leak of the old key is harmless: it can vouch for nothing new.

**Compromise of a release key**: the same four steps, with three differences.

- The list is taken only from rows recorded before the suspected date. A later release is added only after its payload is checked against the build that produced it.
- A release that cannot be vouched for is left out. It is refused, and its content ships again under a new version.
- A release of both products is cut at once, so agents, control planes and CLIs receive the new set.

**Root rotation**: a release embeds the new root beside the old one. The old one keeps signing the keys file until every supported installation holds the new one; only then does a release drop it.

**Compromise of a root**: the spare root signs a keys file of a higher version, and the next release embeds a new spare and drops the compromised root. An installation that never held the spare's key cannot be repaired by signature and must be reinstalled.

## Embedded roots, and the root ceremony

The roots are `release-roots.json`, `{ testRoots, roots: [{ keyid, publicKey }] }`: `scripts/embed.mjs` writes the Node package's `embedded-roots.ts` from it, and the crate embeds the file. The ceremony below has been held: it holds the real roots, `testRoots: false`.

**Test roots** are keys whose private halves anyone can derive (each seed the SHA-256 of `telo-release-signature-test/<label>`): anything they sign proves nothing. They live in `test-roots.json` (`testRoots: true`) and `test-release-keys.dsse.json`, signed by the test root in use and listing the test release key. A Rust test embeds them by the crate's `test-roots` feature, enabled through a consumer's `[dev-dependencies]` or, for a development or CI image build that `TELO_REQUIRE_RELEASE_ROOTS=0` admits, by an application crate forwarding the feature (`telo-agent`, `telo-control-plane`: `test-roots`); Node tests pass their trust explicitly (`roots`, `embedded`). `testRoots` says which are embedded (`EMBEDDED_ROOTS_ARE_TEST_ROOTS`, `embedded_roots_are_test_roots()`), and `scripts/check-release-roots.mjs` refuses, while `release-roots.json` is flagged `testRoots`:

- `pnpm publish` of this package (its `prepack` runs `--when-publishing`; a plain `pack`, which the release planner uses to digest the package, and ordinary CI pass), and
- any image build that runs the script without the flag, or with `TELO_REQUIRE_RELEASE_ROOTS=1`.

A Rust build needs no Node for it: with `TELO_REQUIRE_RELEASE_ROOTS=1` in its environment, the crate does not compile with the `test-roots` feature, nor while `release-roots.json` says anything but `testRoots: false`.

The ceremony, the record for replacing both roots: on an offline machine generate two Ed25519 keys (`generateKeyPair()`); keep both private halves offline, in separate places; replace the two keys in `release-roots.json` and set `testRoots` to `false`; sign the first `release-keys.dsse.json` (`signReleaseKeys`) with the root in use and run `node packages/release-signature/scripts/embed.mjs`; hold the release key's private half only in the CI environment `release-signing` as `TELO_RELEASE_SIGNING_KEY`.

## Rust

The crate holds what verifying needs, under the same names in Rust's spelling: `current_release_keys`, `verify_release`, `decide_version`, `check_release_file` / `ReleaseFileCheck`, `stated_keys_version`, `payload_digest`, `serialize_envelope`, the payload types and their validation. Signing and key generation are the npm package's alone. Signatures are checked with `ed25519-dalek`'s `verify_strict`.

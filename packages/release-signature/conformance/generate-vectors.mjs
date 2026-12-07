#!/usr/bin/env node
// Writes vectors.json from the committed TEST keys (seeds derived from a label, so anyone can
// re-derive them). Independent of the package: its own PAE and signing over node:crypto.
// Run: node generate-vectors.mjs
import { createHash, createPrivateKey, createPublicKey, sign } from "node:crypto";
import { writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const PKCS8 = Buffer.from("302e020100300506032b657004220420", "hex");

function keyOf(label) {
  const seed = createHash("sha256").update(`telo-release-signature-test/${label}`).digest();
  const priv = createPrivateKey({ key: Buffer.concat([PKCS8, seed]), format: "der", type: "pkcs8" });
  const pub = createPublicKey(priv).export({ format: "der", type: "spki" }).subarray(12);
  return { label, priv, seed, publicKey: pub.toString("base64url"), keyid: createHash("sha256").update(pub).digest("hex") };
}
const rootInUse = keyOf("root-in-use");
const rootSpare = keyOf("root-spare");
const releaseKey = keyOf("release-key");
const otherKey = keyOf("other-key");
const retiredKey = keyOf("retired-key");
const stranger = keyOf("stranger");

const KEYS_TYPE = "application/vnd.telo.release-keys.v1+json";
const RELEASE_TYPE = "application/vnd.telo.release.v1+json";
const pae = (type, body) => Buffer.concat([Buffer.from(`DSSEv1 ${Buffer.byteLength(type)} ${type} ${body.length} `), body]);
function envelope(type, payloadText, signers) {
  const body = Buffer.from(payloadText);
  return {
    payloadType: type,
    payload: body.toString("base64url"),
    signatures: signers.map((k) => ({ keyid: k.keyid, sig: sign(null, pae(type, body), k.priv).toString("base64url") })),
  };
}
const pub = (k) => ({ keyid: k.keyid, publicKey: k.publicKey });
const keysPayload = (version, keys) => JSON.stringify({ version, keys: keys.map((key) => ("releases" in key ? { ...pub(key.key), releases: key.releases } : pub(key))) });
const payloadDigest = (envelope) => `sha256:${createHash("sha256").update(Buffer.from(envelope.payload, "base64url")).digest("hex")}`;
const digest = (n) => `sha256:${String(n).repeat(64).slice(0, 64)}`;

const telo = {
  release: 1,
  product: "telo",
  version: "0.150.0",
  publishedAt: "2026-12-01T10:00:00Z",
  images: [
    {
      role: "runtime",
      repository: "docker.io/telorun/node",
      tag: "0.150.0-slim",
      digest: digest(1),
      platforms: [
        { os: "linux", arch: "amd64", libc: "gnu", digest: digest(2) },
        { os: "linux", arch: "arm64", libc: "musl", abi: "telo-10", digest: digest(3) },
      ],
    },
  ],
  files: [
    { name: "telo-0.150.0-linux-x64.tar.gz", role: "cli", os: "linux", arch: "x64", bytes: 1234, sha256: "ab".repeat(32) },
    { name: "telo-0.150.0-darwin-arm64.tar.gz", role: "cli", os: "darwin", arch: "arm64", bytes: 0, sha256: createHash("sha256").update("").digest("hex") },
  ],
  contracts: { deploy: [1] },
};
const controlPlane = {
  release: 1,
  product: "control-plane",
  version: "0.4.0",
  publishedAt: "2026-12-01T10:00:00Z",
  images: [{ role: "control-plane", repository: "ghcr.io/telorun/control-plane", tag: "0.4.0", digest: digest(4), platforms: [{ os: "linux", arch: "amd64", libc: null, digest: digest(5) }] }],
  files: [{ name: "control-plane.sh", role: "installer", bytes: 10, sha256: "cd".repeat(32) }],
  agentGenerations: [1],
};
const upstreamImage = (role, repository, tag, n) => ({ role, repository, tag, digest: digest(n), platforms: [{ os: "linux", arch: "amd64", libc: null, digest: digest(n + 1) }] });
const withUpstream = {
  ...controlPlane,
  images: [...controlPlane.images, upstreamImage("deploy-proxy", "docker.io/library/caddy", "2.11.9", 6), upstreamImage("acme-client", "docker.io/goacme/lego", "v5.0.0", 8)],
  files: [...controlPlane.files, { name: "caddy_2.11.9_linux_amd64.tar.gz", role: "deploy-proxy", os: "linux", arch: "amd64", bytes: 20, sha256: "ef".repeat(32) }],
};

const roots = [pub(rootInUse), pub(rootSpare)];
const rootNext = keyOf("root-next");
const keysEnvelope = (version, keys, root = rootInUse) => envelope(KEYS_TYPE, keysPayload(version, keys), [root]);
const keys1 = keysEnvelope(1, [releaseKey, retiredKey]);
const teloEnv = (payload = telo, signers = [releaseKey], type = RELEASE_TYPE) => envelope(type, JSON.stringify(payload), signers);
const oldRelease = teloEnv(telo, [retiredKey]);
const closedOver = (...releases) => ({ key: retiredKey, releases: releases.map(payloadDigest) });
const keys2 = keysEnvelope(2, [releaseKey, closedOver(oldRelease)]);

const ask = (product = "telo", version = "0.150.0") => ({ product, version });
const rows = [];
// The default: the release attaches what the build embeds, and nothing was accepted yet.
function row(name, release, expect, { expected = ask(), ...extra } = {}) {
  rows.push({ name, roots, embedded: keys1, accepted: null, attached: keys1, ...extra, release, expected, expect });
}
const invalid = { code: "release_signature_invalid" };
const good = (keysVersion, key, learned = null) => ({ ok: true, keysVersion, signedBy: key.keyid, learned });
const refused = (learned = null) => ({ ...invalid, learned });

row("good-telo-release", teloEnv(), good(1, releaseKey, 1));
row("good-control-plane-release", teloEnv(controlPlane), good(1, releaseKey, 1), { expected: ask("control-plane", "0.4.0") });
row("control-plane-release-with-upstream-images", teloEnv(withUpstream), good(1, releaseKey, 1), { expected: ask("control-plane", "0.4.0") });
row("image-of-an-unknown-role", teloEnv({ ...controlPlane, images: [upstreamImage("dns-server", "docker.io/library/coredns", "1.0.0", 6)] }), refused(1), { expected: ask("control-plane", "0.4.0") });
row("keys-signed-by-the-spare-root", teloEnv(telo, [otherKey]), good(3, otherKey, 3), { attached: keysEnvelope(3, [otherKey], rootSpare) });
row("one-valid-signature-among-bad-ones", { ...teloEnv(), signatures: [{ keyid: stranger.keyid, sig: "A".repeat(86) }, { keyid: releaseKey.keyid, sig: "A".repeat(86) }, ...teloEnv().signatures] }, good(1, releaseKey, 1));

// Which set is in force.
row("newer-attached-set-is-used-and-learned", teloEnv(), good(2, releaseKey, 2), { attached: keys2 });
row("newer-attached-set-is-learned-from-a-refused-release", teloEnv(telo, [stranger]), refused(2), { attached: keys2 });
row("newer-accepted-set-is-used", teloEnv(), good(2, releaseKey), { accepted: keys2 });
row("old-attached-set-under-a-newer-accepted-one", oldRelease, good(2, retiredKey), { accepted: keys2 });
row("old-attached-set-under-a-newer-embedded-one", oldRelease, good(2, retiredKey, 1), { embedded: keys2 });
row("no-attached-set", teloEnv(), good(1, releaseKey), { attached: null });
row("sets-are-never-joined", teloEnv(telo, [otherKey]), refused(1), { embedded: keysEnvelope(2, [releaseKey]), attached: keysEnvelope(1, [otherKey]) });
row("equal-versions-take-the-embedded-set", teloEnv(telo, [otherKey]), refused(1), { embedded: keysEnvelope(1, [releaseKey]), attached: keysEnvelope(1, [otherKey]) });
row("equal-versions-take-the-accepted-set-before-the-attached", teloEnv(telo, [otherKey]), refused(), { accepted: keysEnvelope(2, [releaseKey]), attached: keysEnvelope(2, [otherKey]) });

// Open and closed keys.
row("closed-key-listing-the-release", oldRelease, good(2, retiredKey, 2), { attached: keys2 });
row("closed-key-not-listing-the-release", teloEnv({ ...telo, publishedAt: "2026-12-02T10:00:00Z" }, [retiredKey]), refused(2), { attached: keys2 });
row("release-listed-for-another-closed-key", teloEnv(telo, [otherKey]), refused(2), { attached: keysEnvelope(2, [{ key: otherKey, releases: [payloadDigest(teloEnv(controlPlane))] }, closedOver(teloEnv())]) });
row("listed-release-without-a-valid-signature", { ...oldRelease, signatures: [{ keyid: retiredKey.keyid, sig: teloEnv(telo, [stranger]).signatures[0].sig }] }, refused(2), { attached: keys2 });
row("release-key-removed-by-a-newer-set", teloEnv(telo, [otherKey]), refused(2), { attached: keys2, embedded: keysEnvelope(1, [releaseKey, otherKey]) });

// Sets no root of this build vouches for.
row("unverifiable-attached-set-contributes-nothing", teloEnv(), good(1, releaseKey), { attached: keysEnvelope(9, [stranger], rootNext) });
row("release-only-an-unverifiable-attached-set-trusts", teloEnv(telo, [stranger]), refused(), { attached: keysEnvelope(9, [stranger], stranger) });
row("keys-signed-by-a-release-key-not-a-root", teloEnv(telo, [stranger]), refused(), { attached: keysEnvelope(2, [stranger], releaseKey) });
row("attached-set-without-signatures", teloEnv(telo, [stranger]), refused(), { attached: { ...keysEnvelope(2, [stranger]), signatures: [] } });
row("tampered-attached-set", teloEnv(telo, [stranger]), refused(), { attached: { ...keys1, payload: Buffer.from(keysPayload(2, [stranger])).toString("base64url") } });
row("attached-set-that-is-no-envelope", teloEnv(), good(1, releaseKey), { attached: { hello: "world" } });
row("unverifiable-accepted-set-at-the-embedded-version", teloEnv(), good(2, releaseKey, 1), { embedded: keys2, accepted: keysEnvelope(2, [stranger], rootNext) });
row("unverifiable-accepted-set-below-the-embedded-version", teloEnv(), good(2, releaseKey, 1), { embedded: keys2, accepted: keysEnvelope(1, [stranger], rootNext) });
row("unverifiable-accepted-set-above-the-embedded-version", teloEnv(), refused(), { accepted: keysEnvelope(2, [releaseKey], rootNext) });

// Keys payloads that are refused; each is signed by a root.
const signedPayload = (payload) => envelope(KEYS_TYPE, JSON.stringify(payload), [rootInUse]);
row("keys-payload-with-an-unknown-member", teloEnv(), refused(), { attached: signedPayload({ version: 2, keys: [pub(releaseKey)], expires: "2027-01-01" }) });
row("listed-key-with-an-unknown-member", teloEnv(), refused(), { attached: signedPayload({ version: 2, keys: [{ ...pub(releaseKey), products: ["telo"] }] }) });
row("closed-key-with-no-release", teloEnv(), refused(), { attached: signedPayload({ version: 2, keys: [pub(releaseKey), { ...pub(retiredKey), releases: [] }] }) });
row("closed-key-listing-a-release-twice", teloEnv(), refused(), { attached: signedPayload({ version: 2, keys: [pub(releaseKey), { ...pub(retiredKey), releases: [digest(1), digest(1)] }] }) });
row("closed-key-listing-no-digest", teloEnv(), refused(), { attached: signedPayload({ version: 2, keys: [pub(releaseKey), { ...pub(retiredKey), releases: ["0.150.0"] }] }) });
row("keys-listing-a-key-under-the-wrong-id", teloEnv(), refused(), { attached: signedPayload({ version: 2, keys: [{ keyid: otherKey.keyid, publicKey: releaseKey.publicKey }] }) });
row("keys-of-another-payload-type", teloEnv(), refused(), { attached: envelope("application/vnd.telo.release-keys.v2+json", keysPayload(2, [releaseKey]), [rootInUse]) });

// The release envelope.
row("release-signed-by-an-unlisted-key", teloEnv(telo, [otherKey]), refused(1));
row("release-claims-a-listed-key-with-another-signature", { ...teloEnv(telo, [otherKey]), signatures: [{ keyid: releaseKey.keyid, sig: teloEnv(telo, [otherKey]).signatures[0].sig }] }, refused(1));
row("release-without-signatures", { ...teloEnv(), signatures: [] }, refused(1));
row("tampered-release-payload", { ...teloEnv(), payload: Buffer.from(JSON.stringify({ ...telo, version: "0.149.0" })).toString("base64url") }, refused(1), { expected: ask("telo", "0.149.0") });
row("signature-over-another-payload-type", teloEnv(telo, [releaseKey], "application/vnd.telo.other+json"), refused(1));
row("release-envelope-has-the-keys-type", { ...teloEnv(), payloadType: KEYS_TYPE }, refused(1));
row("wrong-product", teloEnv(), refused(1), { expected: ask("control-plane", "0.150.0") });
row("wrong-version", teloEnv(), refused(1), { expected: ask("telo", "0.150.1") });
row("payload-for-another-generation", teloEnv({ ...telo, release: 2 }), refused(1));
row("telo-release-without-contracts", teloEnv({ ...telo, contracts: undefined }), refused(1));
row("control-plane-release-without-agent-generations", teloEnv({ ...controlPlane, agentGenerations: undefined }), refused(1), { expected: ask("control-plane", "0.4.0") });
row("image-digest-not-sha256", teloEnv({ ...telo, images: [{ ...telo.images[0], digest: "latest" }] }), refused(1));
row("envelope-signature-not-base64url", { ...teloEnv(), signatures: [{ keyid: releaseKey.keyid, sig: "!!!" }] }, refused(1));

const rfc8032 = [
  ["test 1", "9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60", "d75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a", "", "e5564300c360ac729086e2cc806e828a84877f1eb8e5d974d873e065224901555fb8821590a33bacc61e39701cf9b46bd25bf5f0595bbe24655141438e7a100b"],
  ["test 2", "4ccd089b28ff96da9db6c346ec114e0f5b8a319f35aba624da8cf6ed4fb8a6fb", "3d4017c3e843895a92b70aa74d1b7ebc9c982ccf2ec4968cc0cd55f12af4660c", "72", "92a009a9f0d4cab8720e820b5f642540a2b27b5416503f8fb3762223ebdb69da085ac1e43e15996e458f3613d0f11d8c387b2eaeb4302aeeb00d291612bb0c00"],
].map(([name, secret, publicKey, message, signature]) => ({ name: `RFC 8032 ${name}`, secret, publicKey, message, signature }));

// Payload generations: what validation answers of a release payload's files (`payloads`).
const fileOf = (name, role, os, arch, libc) => ({ name, role, ...(os ? { os, arch } : {}), ...(libc === undefined ? {} : { libc }), bytes: 1, sha256: "ab".repeat(32) });
const payloads = [];
const filesRow = (name, release, files, expected, version = "0.150.0") => {
  const base = { ...telo, release, version, files };
  payloads.push({ name, payload: base, expected });
};
const v1Files = [
  fileOf("telo-0.150.0-linux-amd64.tar.gz", "cli", "linux", "amd64"),
  fileOf("telo-0.150.0-linux-amd64-gnu.tar.gz", "cli", "linux", "amd64"),
  fileOf("telo-0.150.0-linux-arm64-musl.tar.gz", "cli", "linux", "arm64"),
  fileOf("telo-0.150.0-linux-x64.tar.gz", "cli", "linux", "x64"),
  fileOf("telo-0.150.0-darwin-arm64.tar.gz", "cli", "darwin", "arm64"),
  fileOf("telo-0.150.0-windows-amd64.zip", "cli", "windows", "amd64"),
  fileOf("telo-0.150.0-linux-arm64-musl-node.tar.gz", "cli-node", "linux", "arm64"),
  fileOf("telo-0.149.0-linux-amd64-musl.tar.gz", "cli", "linux", "amd64"),
  fileOf("telo-0.150.0-linux-amd64-uclibc.tar.gz", "cli", "linux", "amd64"),
  fileOf("telo-agent-0.150.0-linux-amd64", "agent", "linux", "amd64"),
  fileOf("install.sh", "install"),
];
filesRow("v1-files-read-by-the-frozen-grammar", 1, v1Files, {
  files: [
    fileOf("telo-0.150.0-linux-amd64.tar.gz", "cli", "linux", "amd64", "gnu"),
    fileOf("telo-0.150.0-linux-amd64-gnu.tar.gz", "cli", "linux", "amd64", "gnu"),
    fileOf("telo-0.150.0-linux-arm64-musl.tar.gz", "cli", "linux", "arm64", "musl"),
    fileOf("telo-0.150.0-linux-x64.tar.gz", "cli", "linux", "amd64", "gnu"),
    fileOf("telo-0.150.0-darwin-arm64.tar.gz", "cli", "darwin", "arm64", null),
    fileOf("telo-0.150.0-windows-amd64.zip", "cli", "windows", "amd64", null),
    fileOf("telo-0.150.0-linux-arm64-musl-node.tar.gz", "cli-node", "linux", "arm64", null),
    fileOf("telo-0.149.0-linux-amd64-musl.tar.gz", "cli", "linux", "amd64", null),
    fileOf("telo-0.150.0-linux-amd64-uclibc.tar.gz", "cli", "linux", "amd64", null),
    fileOf("telo-agent-0.150.0-linux-amd64", "agent", "linux", "amd64", null),
    fileOf("install.sh", "install"),
  ],
});
const v2Files = [
  fileOf("telo-0.150.0-linux-amd64-musl.tar.gz", "cli", "linux", "amd64", "musl"),
  fileOf("telo-0.150.0-linux-arm64-gnu.tar.gz", "cli", "linux", "arm64", "gnu"),
  fileOf("telo-0.150.0-darwin-arm64.tar.gz", "cli", "darwin", "arm64", null),
  fileOf("telo-0.150.0-windows-amd64.zip", "cli", "windows", "amd64", null),
  fileOf("install.sh", "install"),
];
filesRow("v2-files-are-read-as-written", 2, v2Files, { files: v2Files });
filesRow("v2-linux-file-without-libc", 2, [fileOf("telo-0.150.0-linux-amd64.tar.gz", "cli", "linux", "amd64")], invalid);
filesRow("v2-libc-without-os", 2, [{ ...fileOf("install.sh", "install"), libc: null }], invalid);
filesRow("v2-libc-neither-gnu-nor-musl", 2, [fileOf("telo-0.150.0-linux-amd64.tar.gz", "cli", "linux", "amd64", "uclibc")], invalid);
filesRow("v2-arch-outside-the-oci-vocabulary", 2, [fileOf("telo-0.150.0-linux-x64.tar.gz", "cli", "linux", "x64", "gnu")], invalid);
filesRow("a-generation-other-than-1-or-2", 3, [], invalid);

const paeVectors = [
  { payloadType: "http://example.com/HelloWorld", payload: "hello world", pae: "DSSEv1 29 http://example.com/HelloWorld 11 hello world" },
  { payloadType: "", payload: "", pae: "DSSEv1 0  0 " },
  { payloadType: "application/vnd.telo.release.v1+json", payload: "{}", pae: "DSSEv1 36 application/vnd.telo.release.v1+json 2 {}" },
];

const versions = [
  ["0.150.0", "0.150.0", "same"],
  ["0.150.0", "0.150.1", "newer"],
  ["0.150.0", "0.149.9", "release_older"],
  ["0.150.0", "0.150.0+build.7", "same"],
  ["1.0.0-rc.1", "1.0.0", "newer"],
  ["1.0.0", "1.0.0-rc.1", "release_older"],
  ["1.0.0-rc.2", "1.0.0-rc.10", "newer"],
  ["1.0.0-alpha", "1.0.0-alpha.1", "newer"],
  ["1.0.0-alpha.beta", "1.0.0-alpha.1", "release_older"],
  ["1.0.0-beta.11", "1.0.0-rc.1", "newer"],
  ["0.9.0", "0.10.0", "newer"],
  ["2.0.0", "10.0.0", "newer"],
  [null, "0.1.0", "newer"],
].map(([running, candidate, expect]) => ({ running, candidate, expect }));

writeFileSync(
  join(here, "vectors.json"),
  `${JSON.stringify({ format: 1, rfc8032, pae: paeVectors, verify: rows, versions, payloads }, null, 1)}\n`,
);
console.log(`verify rows ${rows.length}`);

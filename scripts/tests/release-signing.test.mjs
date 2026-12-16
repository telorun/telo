// Signed releases: the payload, the signature, the OCI artifact, the air-gapped bundle, the
// control plane's release files, the record of what each key signed, and the telo.sh redirects.
// Run: node --test scripts/tests/*.test.mjs (after building @telorun/release-signature and @telorun/oci-client)

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { after, before, describe, it } from "node:test";
import { redirectChanges, redirectMoves } from "../control-plane-release.mjs";
import { checksumsOf, held, pinnedArchives } from "../agent-release-files.mjs";
import { renderInstallFile, SERVE_TIME_WORDS, thirdPartyNotices, treeNotices, INSTALL_FILES } from "../control-plane-files.mjs";
import { artifactOf, pullRelease } from "../release-artifact.mjs";
import { familiarName, tarHeader, writeBundle } from "../release-bundle.mjs";
import { parseReference } from "../release-registry.mjs";
import { imageEntry, productFiles, releasePayload, signPayload, teloFile, upstreamImages } from "../release-signing.mjs";
import { lineTags, mergeRows, productOf, rowOf } from "../signed-releases.mjs";

const ROOT = join(import.meta.dirname, "..", "..");
const digest = (bytes) => `sha256:${createHash("sha256").update(bytes).digest("hex")}`;
/** The committed TEST release key: its seed is the SHA-256 of a label anyone can re-derive. */
const seedOf = (label) => createHash("sha256").update(`telo-release-signature-test/${label}`).digest().toString("base64url");
const RELEASE_KEY = seedOf("release-key");
const signature = await import(pathToFileURL(join(ROOT, "packages", "release-signature", "nodejs", "dist", "index.js")).href);
/** A keys file the committed TEST root signs, listing the test release key: never the tree's own trust. */
const TEST_ROOT = signature.keyPairFromSeed(seedOf("root-in-use"));
const TEST_RELEASE_KEY = signature.keyPairFromSeed(RELEASE_KEY);
const KEYS = Buffer.from(
  signature.serializeEnvelope(
    signature.signReleaseKeys({ version: 1, keys: [{ keyid: TEST_RELEASE_KEY.keyid, publicKey: TEST_RELEASE_KEY.publicKey }] }, TEST_ROOT),
  ),
);
const ROOTS = [{ keyid: TEST_ROOT.keyid, publicKey: TEST_ROOT.publicKey }];
const TRUST = { keys: KEYS.toString(), roots: ROOTS };

function scratch() {
  return mkdtempSync(join(tmpdir(), "release-signing-"));
}

/** A multi-platform image as a registry holds it: `{ blobs, manifests, index }` by digest. */
function fakeImage(name) {
  const blobs = new Map();
  const manifests = new Map();
  const put = (map, bytes) => {
    map.set(digest(bytes), bytes);
    return digest(bytes);
  };
  const platform = (architecture) => {
    const layer = Buffer.from(`${name} ${architecture} layer`);
    const config = Buffer.from(JSON.stringify({ architecture, os: "linux", rootfs: { type: "layers", diff_ids: [] } }));
    const manifest = Buffer.from(
      JSON.stringify({
        schemaVersion: 2,
        mediaType: "application/vnd.oci.image.manifest.v1+json",
        config: { mediaType: "application/vnd.oci.image.config.v1+json", digest: put(blobs, config), size: config.length },
        layers: [{ mediaType: "application/vnd.oci.image.layer.v1.tar+gzip", digest: put(blobs, layer), size: layer.length }],
      }),
    );
    return { mediaType: "application/vnd.oci.image.manifest.v1+json", digest: put(manifests, manifest), size: manifest.length, platform: { os: "linux", architecture } };
  };
  const attestation = Buffer.from("{}");
  const index = Buffer.from(
    // Spaced as no serializer here writes it: the digest is of the bytes served.
    JSON.stringify(
      {
        schemaVersion: 2,
        mediaType: "application/vnd.oci.image.index.v1+json",
        manifests: [
          platform("amd64"),
          platform("arm64"),
          { mediaType: "application/vnd.oci.image.manifest.v1+json", digest: put(manifests, attestation), size: 2, platform: { os: "unknown", architecture: "unknown" } },
        ],
      },
      null,
      3,
    ),
  );
  put(manifests, index);
  return { blobs, manifests, index };
}

/** A registry of `images` (`repository` → fake image), unauthenticated, over HTTP on loopback. */
async function fakeRegistry(images) {
  const server = createServer((req, res) => {
    const match = /^\/v2\/(.+)\/(manifests|blobs)\/([^/?]+)/.exec(req.url ?? "");
    const image = match && images[match[1]];
    const bytes = image && (match[2] === "manifests" ? image.manifests : image.blobs).get(match[3]);
    if (!bytes) return res.writeHead(404).end();
    const type = match[2] === "manifests" ? JSON.parse(bytes.toString()).mediaType ?? "application/json" : "application/octet-stream";
    res.writeHead(200, { "content-type": type, "content-length": bytes.length }).end(bytes);
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { server, origin: `http://127.0.0.1:${server.address().port}` };
}

/** The entries of a ustar archive, `name` → bytes. */
function readTar(bytes) {
  const entries = new Map();
  for (let at = 0; at + 512 <= bytes.length; ) {
    const header = bytes.subarray(at, at + 512);
    if (header.every((byte) => byte === 0)) break;
    const name = header.subarray(0, 100).toString("ascii").replace(/\0.*$/s, "");
    const size = Number.parseInt(header.subarray(124, 136).toString("ascii").replace(/\0.*$/s, ""), 8);
    entries.set(name, bytes.subarray(at + 512, at + 512 + size));
    at += 512 + Math.ceil(size / 512) * 512;
  }
  return entries;
}

const CONTROL_PLANE_IMAGE = `docker.io/telorun/control-plane@sha256:${"a".repeat(64)}`;
const AGENT_IMAGE = `docker.io/telorun/telo-agent@sha256:${"b".repeat(64)}`;

describe("the release payload", () => {
  it("lists the CLI archives of a telo release and leaves its other assets out", () => {
    assert.deepEqual(teloFile("telo-0.150.0-linux-amd64-musl.tar.gz", "0.150.0"), { role: "cli", os: "linux", arch: "amd64", libc: "musl" });
    assert.deepEqual(teloFile("telo-0.150.0-windows-arm64.zip", "0.150.0"), { role: "cli", os: "windows", arch: "arm64", libc: null });
    for (const name of ["telo_0.150.0_amd64.deb", "telo-0.150.0-linux-arm64-musl-node.tar.gz", "checksums.txt", "telo-desktop-host-0.150.0-linux-amd64-gnu", "telo-0.149.0-darwin-arm64.tar.gz"]) {
      assert.equal(teloFile(name, "0.150.0"), null, name);
    }
  });

  it("writes generation 1 with no libc by default and generation 2 with libc on every file that has an os", () => {
    const files = scratch();
    for (const name of ["telo-0.150.0-linux-amd64-musl.tar.gz", "telo-0.150.0-linux-arm64.tar.gz", "telo-0.150.0-darwin-arm64.tar.gz", "telo-0.150.0-windows-amd64.zip"]) writeFileSync(join(files, name), name);
    const common = { product: "telo", version: "0.150.0", publishedAt: "2026-12-02T00:00:00Z", images: [], files: productFiles({ product: "telo", version: "0.150.0", directory: files }), contracts: [1] };
    const one = releasePayload(common);
    assert.equal(one.release, 1);
    assert.ok(one.files.every((file) => !("libc" in file)));
    const two = releasePayload({ ...common, generation: 2 });
    assert.equal(two.release, 2);
    assert.deepEqual(two.files.map((file) => [file.name, file.libc]), [
      ["telo-0.150.0-darwin-arm64.tar.gz", null],
      ["telo-0.150.0-linux-amd64-musl.tar.gz", "musl"],
      ["telo-0.150.0-linux-arm64.tar.gz", "gnu"],
      ["telo-0.150.0-windows-amd64.zip", null],
    ]);
    assert.throws(() => releasePayload({ ...common, generation: 3 }), /use 1 or 2/);
    rmSync(files, { recursive: true });
  });

  it("names an image by the digest of its index as served, and each platform but an attestation", () => {
    const image = fakeImage("node");
    const entry = imageEntry({ role: "runtime", repository: "docker.io/telorun/node", tag: "0.150.0-slim", bytes: image.index, libc: "gnu", abi: "node-137" });
    assert.equal(entry.digest, digest(image.index));
    assert.deepEqual(entry.platforms.map((p) => [p.os, p.arch, p.libc, p.abi]), [["linux", "amd64", "gnu", "node-137"], ["linux", "arm64", "gnu", "node-137"]]);
    const single = Buffer.from(JSON.stringify({ schemaVersion: 2, mediaType: "application/vnd.oci.image.manifest.v1+json", layers: [] }));
    assert.throws(() => imageEntry({ role: "runtime", repository: "r", tag: "t", bytes: single, libc: null }), /no multi-platform index/);
  });

  it("is signed by an open key of the committed keys file, and by no other key", () => {
    const files = scratch();
    writeFileSync(join(files, "telo-0.150.0-linux-amd64-gnu.tar.gz"), "binary");
    writeFileSync(join(files, "telo_0.150.0_amd64.deb"), "installer");
    const image = imageEntry({ role: "runtime", repository: "docker.io/telorun/node", tag: "0.150.0-slim", bytes: fakeImage("node").index, libc: "gnu", abi: "node-137" });
    const payload = releasePayload({
      product: "telo",
      version: "0.150.0",
      publishedAt: "2026-12-02T00:00:00Z",
      images: [image],
      files: productFiles({ product: "telo", version: "0.150.0", directory: files }),
      contracts: [1],
    });
    assert.deepEqual(payload.files.map((file) => file.name), ["telo-0.150.0-linux-amd64-gnu.tar.gz"]);
    const envelope = signPayload(payload, RELEASE_KEY, TRUST);
    assert.equal(envelope.payloadType, "application/vnd.telo.release.v1+json");
    assert.throws(() => signPayload(payload, seedOf("stranger"), TRUST), /not listed/);
    assert.throws(() => signPayload(payload, undefined), /TELO_RELEASE_SIGNING_KEY is not set/);
    rmSync(files, { recursive: true });
  });

  it("of the control plane lists its six files and the pinned upstream images", () => {
    const files = scratch();
    for (const name of ["control-plane.sh", "compose.yaml", "docker.sh", "install.sh", "telo-control-plane"]) writeFileSync(join(files, name), name);
    assert.throws(() => productFiles({ product: "control-plane", version: "0.1.0", directory: files }), /THIRD_PARTY_NOTICES/);
    writeFileSync(join(files, "THIRD_PARTY_NOTICES"), "notices");
    const listed = productFiles({ product: "control-plane", version: "0.1.0", directory: files });
    assert.deepEqual(listed.map((file) => [file.name, file.role]), [
      ["control-plane.sh", "install"],
      ["compose.yaml", "compose"],
      ["docker.sh", "agent-install"],
      ["install.sh", "agent-install"],
      ["telo-control-plane", "host-command"],
      ["THIRD_PARTY_NOTICES", "notices"],
    ]);
    // The native agent's programs ride beside them, each with its role and platform.
    for (const name of ["telo-agent-0.1.0-linux-arm64", "checksums.txt", "caddy_2.11.9_linux_amd64.tar.gz", "lego_v5.10.3_linux_arm64.tar.gz", "other"]) writeFileSync(join(files, name), name);
    const withPrograms = productFiles({ product: "control-plane", version: "0.1.0", directory: files }).slice(6);
    assert.deepEqual(withPrograms.map((file) => [file.name, file.role, file.arch ?? null]), [
      ["telo-agent-0.1.0-linux-arm64", "agent", "arm64"],
      ["checksums.txt", "agent-checksums", null],
      ["caddy_2.11.9_linux_amd64.tar.gz", "deploy-proxy", "amd64"],
      ["lego_v5.10.3_linux_arm64.tar.gz", "acme-client", "arm64"],
    ].sort((a, b) => (a[0] < b[0] ? -1 : 1)));
    const upstream = upstreamImages(readFileSync(join(ROOT, "apps", "agent", "upstream-releases.json"), "utf8"));
    assert.deepEqual(upstream.map((image) => image.role), ["deploy-proxy", "acme-client"]);
    assert.ok(upstream.every((image) => !("license" in image) && !("source" in image)));
    const payload = releasePayload({ product: "control-plane", version: "0.1.0", publishedAt: "2026-12-02T00:00:00Z", images: upstream, files: listed, generations: [1] });
    assert.deepEqual(payload.agentGenerations, [1]);
    rmSync(files, { recursive: true });
  });

  it("reads an image reference only with its registry", () => {
    assert.deepEqual(parseReference(`docker.io/library/caddy:2.11.9@sha256:${"c".repeat(64)}`), {
      registry: "docker.io",
      repository: "library/caddy",
      tag: "2.11.9",
      digest: `sha256:${"c".repeat(64)}`,
    });
    assert.throws(() => parseReference("caddy:2.11.9"), /with a registry/);
    assert.throws(() => parseReference("docker.io/library/caddy"), /neither a tag nor a digest/);
  });
});

/** A signed control-plane release in a directory, its images served by `registry`. */
function signedRelease(dir, images) {
  mkdirSync(dir, { recursive: true });
  for (const name of ["control-plane.sh", "compose.yaml", "docker.sh", "install.sh", "telo-control-plane", "THIRD_PARTY_NOTICES"]) writeFileSync(join(dir, name), `${name}\n`);
  const payload = releasePayload({
    product: "control-plane",
    version: "0.1.0",
    publishedAt: "2026-12-02T00:00:00Z",
    images,
    files: productFiles({ product: "control-plane", version: "0.1.0", directory: dir }),
    generations: [1],
  });
  writeFileSync(join(dir, "release.dsse.json"), JSON.stringify(signPayload(payload, RELEASE_KEY, TRUST)));
  writeFileSync(join(dir, "release-keys.dsse.json"), KEYS);
  return payload;
}

describe("the release artifact", () => {
  it("leads with the two envelopes, then one titled layer per file in the payload's order", () => {
    const dir = join(scratch(), "release");
    const payload = signedRelease(dir, []);
    const artifact = artifactOf(dir);
    assert.equal(artifact.manifest.artifactType, "application/vnd.telo.release.v1+json");
    assert.equal(artifact.manifest.config.digest, digest(Buffer.from("{}")));
    const titles = artifact.manifest.layers.map((layer) => layer.annotations["org.opencontainers.image.title"]);
    assert.deepEqual(titles, ["release.dsse.json", "release-keys.dsse.json", ...payload.files.map((file) => file.name)]);
    // A file is found by the hash the payload states.
    assert.deepEqual(artifact.manifest.layers.slice(2).map((layer) => layer.digest), payload.files.map((file) => `sha256:${file.sha256}`));
    assert.equal(artifact.digest, digest(Buffer.from(JSON.stringify(artifact.manifest))));
    writeFileSync(join(dir, "compose.yaml"), "changed\n");
    assert.throws(() => artifactOf(dir), /compose.yaml is not the file release control-plane 0.1.0 signed/);
  });
});

describe("a release pulled from its registry", () => {
  /** The artifact of the release in `dir` as a registry serves it under `tag`. */
  function served(dir, tag) {
    const artifact = artifactOf(dir);
    const manifests = new Map([[tag, artifact.bytes], [artifact.digest, artifact.bytes]]);
    return { manifests, blobs: new Map(artifact.blobs.map((blob) => [blob.digest, blob.bytes])) };
  }

  it("is written whole once its signature verifies, and refused when it does not", async () => {
    const root = scratch();
    const published = join(root, "published");
    signedRelease(published, []);
    const forged = join(root, "forged");
    signedRelease(forged, []);
    const envelope = JSON.parse(readFileSync(join(forged, "release.dsse.json"), "utf8"));
    envelope.signatures[0].sig = Buffer.alloc(64).toString("base64url");
    writeFileSync(join(forged, "release.dsse.json"), JSON.stringify(envelope));
    const registry = await fakeRegistry({ "releases/control-plane": served(published, "0.1.0"), "forged/control-plane": served(forged, "0.1.0") });
    try {
      const options = { endpoints: { "registry.test": { origin: registry.origin } }, credentials: async () => null };
      const pulled = join(root, "pulled");
      await pullRelease({ product: "control-plane", version: "0.1.0", dir: pulled, repository: "registry.test/releases", options, trust: { embedded: KEYS, roots: ROOTS } });
      for (const name of ["release.dsse.json", "release-keys.dsse.json", "compose.yaml", "THIRD_PARTY_NOTICES"]) {
        assert.deepEqual(readFileSync(join(pulled, name)), readFileSync(join(published, name)), name);
      }
      await assert.rejects(
        pullRelease({ product: "control-plane", version: "0.1.0", dir: join(root, "refused"), repository: "registry.test/forged", options, trust: { embedded: KEYS, roots: ROOTS } }),
        (error) => error.code === "release_signature_invalid",
      );
      assert.ok(!existsSync(join(root, "refused")));
    } finally {
      registry.server.close();
      rmSync(root, { recursive: true });
    }
  });
});

describe("the air-gapped bundle", () => {
  let registry;
  const images = { "telorun/control-plane": fakeImage("control-plane"), "library/caddy": fakeImage("caddy") };
  before(async () => {
    registry = await fakeRegistry(images);
  });
  after(() => registry.server.close());

  it("holds each image of its platform as the registry serves it, the release artifact, and its files", async () => {
    const root = scratch();
    const release = join(root, "release");
    const payload = signedRelease(release, [
      imageEntry({ role: "control-plane", repository: "registry.test/telorun/control-plane", tag: "0.1.0", bytes: images["telorun/control-plane"].index, libc: "musl" }),
      imageEntry({ role: "deploy-proxy", repository: "registry.test/library/caddy", tag: "2.11.9", bytes: images["library/caddy"].index, libc: null }),
    ]);
    writeFileSync(join(root, "notices"), "the notices\n");
    const out = join(root, "bundle.tar");
    const options = { endpoints: { "registry.test": { origin: registry.origin } }, credentials: async () => null };
    await writeBundle({ out, platform: "linux/arm64", releases: [release], files: [{ name: "THIRD_PARTY_NOTICES", path: join(root, "notices") }], options });
    const tar = readFileSync(out);
    assert.equal(tar.length % 512, 0);
    const entries = readTar(tar);
    assert.equal(entries.get("THIRD_PARTY_NOTICES").toString(), "the notices\n");
    for (const [name, bytes] of entries) {
      if (name.startsWith("blobs/sha256/")) assert.equal(digest(bytes), `sha256:${name.slice(13)}`, name);
    }
    const index = JSON.parse(entries.get("index.json"));
    const [controlPlane, caddy, artifact] = index.manifests;
    assert.equal(controlPlane.annotations["io.containerd.image.name"], "registry.test/telorun/control-plane:0.1.0");
    assert.equal(controlPlane.digest, payload.images[0].platforms.find((p) => p.arch === "arm64").digest);
    assert.equal(caddy.platform.architecture, "arm64");
    assert.equal(artifact.artifactType, "application/vnd.telo.release.v1+json");
    // The artifact, and what a control plane reads of it: the payload's files by digest.
    const manifest = JSON.parse(entries.get(`blobs/sha256/${artifact.digest.slice(7)}`));
    for (const layer of manifest.layers) assert.ok(entries.has(`blobs/sha256/${layer.digest.slice(7)}`), layer.annotations["org.opencontainers.image.title"]);
    // The index is carried whole beside the one platform it holds.
    assert.ok(entries.has(`blobs/sha256/${payload.images[0].digest.slice(7)}`));
    // `docker load` names what Compose runs, and nothing the mirror alone serves.
    assert.equal(caddy.annotations, undefined);
    const load = JSON.parse(entries.get("manifest.json"));
    assert.deepEqual(load.map((entry) => entry.RepoTags[0]), ["registry.test/telorun/control-plane:0.1.0"]);
    for (const entry of load) for (const layer of [entry.Config, ...entry.Layers]) assert.ok(entries.has(layer), layer);
    rmSync(root, { recursive: true });
  });

  it("leaves no file behind when an image cannot be read", async () => {
    const root = scratch();
    const release = join(root, "release");
    signedRelease(release, [
      imageEntry({ role: "control-plane", repository: "registry.test/telorun/missing", tag: "0.1.0", bytes: images["library/caddy"].index, libc: null }),
    ]);
    const out = join(root, "bundle.tar");
    const options = { endpoints: { "registry.test": { origin: registry.origin } }, credentials: async () => null };
    await assert.rejects(writeBundle({ out, platform: "linux/amd64", releases: [release], options }), /404/);
    assert.ok(!existsSync(out) && !existsSync(`${out}.partial`));
    rmSync(root, { recursive: true });
  });

  it("writes plain ustar headers and the names docker save gives", () => {
    const header = tarHeader("blobs/sha256/x", 1234);
    assert.equal(header.subarray(257, 262).toString(), "ustar");
    assert.equal(header.subarray(124, 135).toString(), (1234).toString(8).padStart(11, "0"));
    assert.throws(() => tarHeader("x".repeat(101), 1), /ustar/);
    assert.equal(familiarName("docker.io/library/caddy", "2.11.9"), "caddy:2.11.9");
    assert.equal(familiarName("docker.io/telorun/node", "1-slim"), "telorun/node:1-slim");
  });
});

describe("the control plane's release files", () => {
  const values = { version: "0.1.0", controlPlaneImage: CONTROL_PLANE_IMAGE, agentImage: AGENT_IMAGE, agentChecksums: "c".repeat(64), dockerScript: "d".repeat(64) };

  it("render every placeholder of every install file", () => {
    for (const { source } of INSTALL_FILES) {
      const rendered = renderInstallFile(readFileSync(join(ROOT, source), "utf8"), values, source);
      // `install.sh` keeps the address and authority a control plane writes in as it serves it.
      assert.doesNotMatch(SERVE_TIME_WORDS.reduce((text, word) => text.replaceAll(word, ""), rendered), /@TELO_/, source);
    }
    assert.throws(() => renderInstallFile("@TELO_ELSEWHERE@", values), /@TELO_ELSEWHERE@/);
    assert.throws(() => renderInstallFile("", { ...values, controlPlaneImage: "docker.io/telorun/control-plane:0.1.0" }), /--control-plane-image/);
  });

  it("name in THIRD_PARTY_NOTICES each pinned image, its digest, source and licence text", () => {
    const notices = treeNotices("0.1.0");
    const pins = JSON.parse(readFileSync(join(ROOT, "apps", "agent", "upstream-releases.json"), "utf8")).images;
    for (const image of pins) {
      assert.match(notices, new RegExp(`${image.repository}@${image.digest}`));
      assert.match(notices, new RegExp(`Source:  ${image.source}`));
    }
    assert.match(notices, /Apache License\s+Version 2\.0/);
    assert.throws(
      () => thirdPartyNotices({ version: "0.1.0", images: [{ ...pins[0], license: undefined }], licenseText: () => "" }),
      /names no license or source/,
    );
  });
});

describe("the record of signed releases", () => {
  it("proves a row by the keys file attached beside it", () => {
    const dir = join(scratch(), "release");
    signedRelease(dir, []);
    const release = readFileSync(join(dir, "release.dsse.json"), "utf8");
    const row = rowOf({ tag: "apps/control-plane@0.1.0", release, keys: KEYS.toString(), roots: ROOTS });
    assert.equal(row.product, "control-plane");
    assert.match(row.payload, /^sha256:[0-9a-f]{64}$/);
    assert.throws(() => rowOf({ tag: "apps/control-plane@0.2.0", release, keys: KEYS.toString(), roots: ROOTS }), /signs control-plane 0.1.0/);
    const forged = JSON.parse(release);
    forged.signatures[0].sig = Buffer.alloc(64).toString("base64url");
    assert.throws(() => rowOf({ tag: "apps/control-plane@0.1.0", release: JSON.stringify(forged), keys: KEYS.toString(), roots: ROOTS }), /no signature of a key/);
  });

  it("adds each release once, ordered, and refuses a release attached again with another payload", () => {
    const row = (product, version, payload = "sha256:1") => ({ product, version, keyid: "k", payload });
    assert.deepEqual(mergeRows([row("telo", "0.150.0")], [row("telo", "0.150.0-rc.1"), row("control-plane", "0.1.0"), row("telo", "0.150.0")]), [
      row("control-plane", "0.1.0"),
      row("telo", "0.150.0-rc.1"),
      row("telo", "0.150.0"),
    ]);
    assert.throws(() => mergeRows([row("telo", "0.150.0")], [row("telo", "0.150.0", "sha256:2")]), /recorded as sha256:1/);
    assert.deepEqual(productOf("v0.150.0-rc.2"), { product: "telo", version: "0.150.0-rc.2" });
    assert.equal(productOf("modules-0.150-1"), null);
  });

  it("reads the tags of the recorded release's line alone", () => {
    const repo = scratch();
    const git = (...args) => execFileSync("git", args, { cwd: repo, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
    git("init", "--quiet", "--initial-branch=main");
    git("config", "user.email", "t@example.com");
    git("config", "user.name", "t");
    const commit = (message) => git("commit", "--quiet", "--allow-empty", "-m", message);
    commit("earlier line");
    git("tag", "v0.149.0");
    git("tag", "apps/control-plane@0.0.9");
    git("switch", "--quiet", "-c", "release/0.150");
    commit("chore(release): version");
    git("tag", "v0.150.0-rc.1");
    commit("chore(release): version");
    git("tag", "v0.150.0");
    git("tag", "apps/control-plane@0.1.0");
    git("tag", "modules-0.150-1");
    git("switch", "--quiet", "main");
    commit("main moves on");
    assert.deepEqual(lineTags({ cwd: repo, tag: "v0.150.0", base: "main" }), ["apps/control-plane@0.1.0", "v0.150.0", "v0.150.0-rc.1"]);
    rmSync(repo, { recursive: true });
  });
});

describe("the telo.sh redirects", () => {
  it("move to a final only, and never behind a higher final", () => {
    const tags = ["apps/control-plane@0.1.0", "apps/control-plane@0.2.0-rc.1", "apps/control-plane@0.2.0"];
    assert.equal(redirectMoves({ version: "0.2.0", tags }), true);
    assert.equal(redirectMoves({ version: "0.1.1", tags }), false);
    assert.equal(redirectMoves({ version: "0.3.0-rc.1", tags }), false);
  });

  it("change exactly the rule targeting each file, and refuse when one is not found once", () => {
    const rule = (id, file) => ({
      id,
      action: "redirect",
      expression: `http.request.uri.path eq "/${file}"`,
      action_parameters: { from_value: { status_code: 302, target_url: { value: `https://github.com/telorun/telo/releases/download/apps%2Fcontrol-plane%400.1.0/${file}` } } },
      ref: id,
      last_updated: "ignored",
    });
    const ruleset = { result: { id: "set", rules: [rule("a", "control-plane.sh"), rule("b", "compose.yaml"), rule("c", "docker.sh"), { id: "d", action: "redirect", action_parameters: { from_value: { target_url: { value: "https://raw.githubusercontent.com/telorun/telo/v0.150.0/install.sh" } } } }] } };
    const urls = Object.fromEntries(["control-plane.sh", "compose.yaml", "docker.sh"].map((file) => [file, `https://github.com/telorun/telo/releases/download/apps%2Fcontrol-plane%400.2.0/${file}`]));
    const changes = redirectChanges({ ruleset, repository: "telorun/telo", urls });
    // `docker.sh` is served by each control plane, so a rule still targeting it is left alone.
    assert.deepEqual(changes.map((change) => [change.file, change.id]), [["control-plane.sh", "a"], ["compose.yaml", "b"]]);
    assert.equal(changes[1].body.action_parameters.from_value.target_url.value, urls["compose.yaml"]);
    assert.equal(changes[1].body.action_parameters.from_value.status_code, 302);
    assert.ok(!("last_updated" in changes[1].body));
    ruleset.result.rules.pop();
    ruleset.result.rules.push(rule("e", "compose.yaml"));
    assert.throws(() => redirectChanges({ ruleset, repository: "telorun/telo", urls }), /targeting compose.yaml .* found 2/);
  });
});

describe("the install files", () => {
  it("are written with the modes the release lays them down with", () => {
    const out = scratch();
    const programs = scratch();
    writeFileSync(join(programs, "checksums.txt"), "abc  telo-agent-0.1.0-linux-amd64\n");
    execFileSync(process.execPath, [join(ROOT, "scripts", "control-plane-files.mjs"), "--version", "0.1.0", "--control-plane-image", CONTROL_PLANE_IMAGE, "--agent-image", AGENT_IMAGE, "--agent-files", programs, "--out", out]);
    // The install script holds the hash of checksums.txt and of the docker script it is served beside.
    const install = readFileSync(join(out, "install.sh"), "utf8");
    assert.ok(install.includes(`CHECKSUMS_SHA256='${createHash("sha256").update("abc  telo-agent-0.1.0-linux-amd64\n").digest("hex")}'`));
    assert.ok(install.includes(`DOCKER_SCRIPT_SHA256='${createHash("sha256").update(readFileSync(join(out, "docker.sh"))).digest("hex")}'`));
    assert.ok(existsSync(join(out, "checksums.txt")));
    rmSync(programs, { recursive: true });
    for (const { name, mode } of INSTALL_FILES) {
      assert.equal(execFileSync("stat", ["-c", "%a", join(out, name)], { encoding: "utf8" }).trim(), mode.toString(8), name);
    }
    assert.ok(readFileSync(join(out, "THIRD_PARTY_NOTICES"), "utf8").startsWith("Telo control plane 0.1.0"));
    rmSync(out, { recursive: true });
  });
});

describe("the native agent's programs", () => {
  it("pin the archives of the tags upstream-releases.json pins, and list each in checksums.txt", () => {
    const archives = pinnedArchives();
    assert.deepEqual(archives.map((archive) => archive.role), ["deploy-proxy", "acme-client"]);
    const text = checksumsOf([{ name: "b", bytes: Buffer.from("two") }, { name: "a", bytes: Buffer.from("one") }]);
    assert.equal(text, `${createHash("sha256").update("one").digest("hex")}  a\n${createHash("sha256").update("two").digest("hex")}  b\n`);
    const [archive] = archives;
    assert.throws(() => held(archive, archive.files[0], Buffer.from("substituted")), /is not the file pinned/);
    const moved = (name) => (name.endsWith("upstream-releases.json") ? JSON.stringify({ images: [{ role: "deploy-proxy", tag: "2.12.0" }] }) : readFileSync(join(ROOT, name), "utf8"));
    assert.throws(() => pinnedArchives(moved), /pin the archives of the same release/);
  });
});

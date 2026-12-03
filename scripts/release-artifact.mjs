#!/usr/bin/env node
// A signed release as the OCI artifact `ghcr.io/telorun/releases/<product>:<version>`, which is how
// it travels through a control plane's `/v2`: `artifactType`
// `application/vnd.telo.release.v1+json`, the empty config, then `release.dsse.json` and
// `release-keys.dsse.json` as the first two layers and one layer per file the payload lists, in
// its order, each titled `org.opencontainers.image.title`. A reader tells the two envelopes apart
// by their `payloadType` and finds a file by its title or by the hash the payload states, which is
// its layer's digest. The manifest is written one way, so the copy an air-gapped bundle carries
// is the very manifest the registry holds.
//
// `pull` writes a published release into a directory, verified as an installation verifies it
// (the keys this tree embeds, the one attached), with every file held to its signed hash.
//
// Usage: node scripts/release-artifact.mjs push --dir <dir> [--repository ghcr.io/telorun/releases]
//        node scripts/release-artifact.mjs pull --product <telo|control-plane> --version <v> --dir <dir>
//        <dir> holds release.dsse.json, release-keys.dsse.json and every file the payload lists.

import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { parseReference, registryClient } from "./release-registry.mjs";
import { ROOT } from "./version-line.mjs";

const signature = await import(pathToFileURL(join(ROOT, "packages", "release-signature", "nodejs", "dist", "index.js")).href);

export const RELEASE_ARTIFACT_TYPE = "application/vnd.telo.release.v1+json";
export const RELEASES_REPOSITORY = "ghcr.io/telorun/releases";
const MANIFEST_TYPE = "application/vnd.oci.image.manifest.v1+json";
const ENVELOPE_TYPE = "application/vnd.dsse.envelope.v1+json";
const FILE_TYPE = "application/octet-stream";
const TITLE = "org.opencontainers.image.title";
export const EMPTY_CONFIG = Buffer.from("{}");

const digestOf = (bytes) => `sha256:${createHash("sha256").update(bytes).digest("hex")}`;

/** The payload a `release.dsse.json` carries, unverified: what names the artifact and orders its files. */
export function envelopePayload(envelopeBytes) {
  const envelope = JSON.parse(Buffer.from(envelopeBytes).toString("utf8"));
  return JSON.parse(Buffer.from(envelope.payload, "base64url").toString("utf8"));
}

/**
 * The artifact of a release: `{ payload, manifest, bytes, digest, blobs }`, `blobs` every
 * blob it names (`{ digest, bytes }`), the empty config first. `read(name)` answers each
 * file the payload lists, which must be the bytes it states.
 */
export function releaseArtifact({ release, keys, read }) {
  const payload = envelopePayload(release);
  const layer = (bytes, mediaType, title) => ({ mediaType, digest: digestOf(bytes), size: bytes.length, annotations: { [TITLE]: title } });
  const blobs = [
    { digest: digestOf(EMPTY_CONFIG), bytes: EMPTY_CONFIG },
    { digest: digestOf(release), bytes: release },
    { digest: digestOf(keys), bytes: keys },
  ];
  const layers = [layer(release, ENVELOPE_TYPE, "release.dsse.json"), layer(keys, ENVELOPE_TYPE, "release-keys.dsse.json")];
  for (const file of payload.files) {
    const bytes = read(file.name);
    if (bytes.length !== file.bytes || digestOf(bytes) !== `sha256:${file.sha256}`) {
      throw new Error(`${file.name} is not the file release ${payload.product} ${payload.version} signed.`);
    }
    blobs.push({ digest: digestOf(bytes), bytes });
    layers.push(layer(bytes, FILE_TYPE, file.name));
  }
  const manifest = {
    schemaVersion: 2,
    mediaType: MANIFEST_TYPE,
    artifactType: RELEASE_ARTIFACT_TYPE,
    config: { mediaType: "application/vnd.oci.empty.v1+json", digest: digestOf(EMPTY_CONFIG), size: EMPTY_CONFIG.length },
    layers,
  };
  // What the registry client sends for this object, so the digest is the registry's.
  const bytes = Buffer.from(JSON.stringify(manifest), "utf-8");
  return { payload, manifest, bytes, digest: digestOf(bytes), blobs };
}

/** The artifact of the release in `dir`. */
export function artifactOf(dir) {
  return releaseArtifact({
    release: readFileSync(join(dir, "release.dsse.json")),
    keys: readFileSync(join(dir, "release-keys.dsse.json")),
    read: (name) => readFileSync(join(dir, name)),
  });
}

/** Pushes the release in `dir` to `<repository>/<product>:<version>`; answers the manifest's digest. */
export async function pushRelease({ dir, repository = RELEASES_REPOSITORY, options = {} }) {
  const artifact = artifactOf(dir);
  const { registry, repository: path } = parseReference(`${repository}/${artifact.payload.product}:${artifact.payload.version}`);
  const client = registryClient(registry, path, options);
  for (const blob of artifact.blobs) await client.pushBlob(blob.bytes);
  const pushed = await client.pushManifest(artifact.payload.version, artifact.manifest);
  if (pushed !== artifact.digest) throw new Error(`the registry was sent ${pushed}, not ${artifact.digest}.`);
  return { name: `${registry}/${path}:${artifact.payload.version}`, digest: artifact.digest };
}

async function bytesOf(stream) {
  const chunks = [];
  const reader = stream.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return Buffer.concat(chunks);
    chunks.push(value);
  }
}

/** Writes release `version` of `product` from `<repository>/<product>` into `dir`, verified; answers its payload. */
export async function pullRelease({ product, version, dir, repository = RELEASES_REPOSITORY, options = {}, trust = {} }) {
  const { registry, repository: path } = parseReference(`${repository}/${product}:${version}`);
  const client = registryClient(registry, path, options);
  const manifest = await client.pullManifest(version);
  if (manifest.artifactType !== RELEASE_ARTIFACT_TYPE) throw new Error(`${registry}/${path}:${version} is no release artifact.`);
  const blob = async (layer) => bytesOf((await client.openBlob(layer.digest)).stream);
  const [release, keys] = [await blob(manifest.layers[0]), await blob(manifest.layers[1])];
  const current = signature.currentReleaseKeys({ attached: keys, ...trust });
  const { release: payload } = signature.verifyRelease({ keys: current, release, expected: { product, version } });
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "release.dsse.json"), release);
  writeFileSync(join(dir, "release-keys.dsse.json"), keys);
  for (const file of payload.files) {
    const layer = manifest.layers.find((candidate) => candidate.digest === `sha256:${file.sha256}`);
    if (!layer) throw new Error(`${registry}/${path}:${version} holds no ${file.name}.`);
    const bytes = await blob(layer);
    signature.checkReleaseFile(file, bytes);
    writeFileSync(join(dir, file.name), bytes);
  }
  return payload;
}

async function main() {
  const [command, ...args] = process.argv.slice(2);
  const flag = (name) => (args.includes(`--${name}`) ? args[args.indexOf(`--${name}`) + 1] : undefined);
  const repository = flag("repository") ? { repository: flag("repository") } : {};
  if (command === "push" && flag("dir")) {
    const { name, digest } = await pushRelease({ dir: flag("dir"), ...repository });
    console.log(`release-artifact: ${name}@${digest}`);
  } else if (command === "pull" && flag("product") && flag("version") && flag("dir")) {
    const payload = await pullRelease({ product: flag("product"), version: flag("version"), dir: flag("dir"), ...repository });
    console.log(`release-artifact: ${payload.product} ${payload.version}, ${payload.files.length} file(s), verified.`);
  } else {
    throw new Error("usage: release-artifact.mjs push --dir <dir> | pull --product <p> --version <v> --dir <dir> [--repository <registry>/<path>]");
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  main().catch((error) => {
    console.error(`::error::release-artifact: ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  });
}

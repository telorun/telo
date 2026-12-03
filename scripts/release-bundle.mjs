#!/usr/bin/env node
// An air-gapped bundle: one plain tar of an OCI image layout that `docker load` reads and a
// control plane reads by seeking (`release fetch --bundle`), for one platform.
//
// For each signed release given (a directory holding `release.dsse.json`,
// `release-keys.dsse.json` and the files its payload lists) it holds:
//   - every image the payload names, for the platform: its index, its platform manifest, config
//     and layers, byte for byte as the registry serves them, so every digest the signature
//     states holds. The images Compose runs (roles `control-plane` and `deploy-agent`) are what
//     `docker load` names: `index.json` gives each its tag (`io.containerd.image.name`), and
//     `manifest.json` lists it for an engine that loads the older form, so it is named
//     `<repository>:<tag>`. Every other image is served from the control plane's mirror alone
//     and is left unnamed, so a load leaves nothing in the engine that uninstall would not remove;
//   - the release's artifact (`release-artifact.mjs`): its manifest, listed in `index.json` with
//     its `artifactType`, and its blobs.
// Files given with `--file` lie at the tar's root (`THIRD_PARTY_NOTICES`). Every entry is a
// regular ustar file of mode 0644, owner 0 and time 0, so one release makes one bundle.
//
// Usage: node scripts/release-bundle.mjs --out <file.tar> --platform linux/<arch>
//        --release <dir> [--release <dir>]... [--file <name>=<path>]...

import { createHash } from "node:crypto";
import { closeSync, openSync, readFileSync, renameSync, rmSync, writeSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { artifactOf, RELEASE_ARTIFACT_TYPE } from "./release-artifact.mjs";
import { parseReference, registryClient } from "./release-registry.mjs";

const BLOCK = 512;
const MANIFEST_TYPES = ["application/vnd.oci.image.manifest.v1+json", "application/vnd.docker.distribution.manifest.v2+json"];
/** The roles of the images an install runs through Compose, which a bundle has `docker load` name. */
export const LOADED_ROLES = new Set(["control-plane", "deploy-agent"]);

/** A ustar header of a regular file. */
export function tarHeader(name, size) {
  if (Buffer.byteLength(name) > 100) throw new Error(`${name} is longer than a ustar name holds.`);
  const header = Buffer.alloc(BLOCK);
  const field = (text, at, length) => header.write(text, at, length, "ascii");
  field(name, 0, 100);
  field("0000644\0", 100, 8);
  field("0000000\0", 108, 8);
  field("0000000\0", 116, 8);
  field(`${size.toString(8).padStart(11, "0")}\0`, 124, 12);
  field("00000000000\0", 136, 12);
  field("        ", 148, 8);
  field("0", 156, 1);
  field("ustar\0", 257, 6);
  field("00", 263, 2);
  let sum = 0;
  for (const byte of header) sum += byte;
  field(`${sum.toString(8).padStart(6, "0")}\0 `, 148, 8);
  return header;
}

/** A tar being written to `path`: each entry's size is stated before its bytes arrive. */
export class TarWriter {
  constructor(path) {
    this.fd = openSync(path, "w");
    this.names = new Set();
  }

  has(name) {
    return this.names.has(name);
  }

  /** `chunks` an iterable or async iterable of byte arrays holding exactly `size` bytes. */
  async add(name, size, chunks) {
    if (this.names.has(name)) throw new Error(`${name} is in the bundle twice.`);
    this.names.add(name);
    writeSync(this.fd, tarHeader(name, size));
    let written = 0;
    for await (const chunk of chunks) {
      written += chunk.length;
      if (written > size) break;
      writeSync(this.fd, chunk);
    }
    if (written !== size) throw new Error(`${name} holds ${written} bytes, not the ${size} its descriptor states.`);
    const padding = (BLOCK - (size % BLOCK)) % BLOCK;
    if (padding > 0) writeSync(this.fd, Buffer.alloc(padding));
  }

  addBytes(name, bytes) {
    return this.add(name, bytes.length, [bytes]);
  }

  close() {
    if (this.fd === undefined) return;
    const fd = this.fd;
    this.fd = undefined;
    try {
      writeSync(fd, Buffer.alloc(BLOCK * 2));
    } finally {
      closeSync(fd);
    }
  }
}

const blobName = (digest) => `blobs/sha256/${digest.slice("sha256:".length)}`;
const digestOf = (bytes) => `sha256:${createHash("sha256").update(bytes).digest("hex")}`;

/** The name a loaded image goes by in `manifest.json`: Docker Hub's prefix left out, as `docker save` writes it. */
export function familiarName(repository, tag) {
  const short = repository.replace(/^docker\.io\//, "").replace(/^library\//, "");
  return `${short}:${tag}`;
}

async function* streamed(stream) {
  const reader = stream.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return;
    yield value;
  }
}

/** Writes `image` (as a payload lists it) for `platform` into `tar`; answers its `index.json` and `manifest.json` entries. */
async function addImage(tar, image, platform, options) {
  const { registry, repository } = parseReference(`${image.repository}@${image.digest}`);
  const client = registryClient(registry, repository, options);
  const [os, arch] = platform.split("/");
  const wanted = image.platforms.find((candidate) => candidate.os === os && candidate.arch === arch);
  if (!wanted) throw new Error(`${image.repository}:${image.tag} has no ${platform} image.`);
  const index = await client.pullManifestBytes(image.digest);
  const pulled = await client.pullManifestBytes(wanted.digest);
  const manifest = JSON.parse(Buffer.from(pulled.bytes).toString("utf8"));
  const mediaType = manifest.mediaType ?? pulled.mediaType;
  if (!MANIFEST_TYPES.includes(mediaType)) throw new Error(`${image.repository}@${wanted.digest} is no image manifest (${mediaType}).`);
  for (const [digest, bytes] of [[image.digest, index.bytes], [wanted.digest, pulled.bytes]]) {
    if (!tar.has(blobName(digest))) await tar.addBytes(blobName(digest), Buffer.from(bytes));
  }
  for (const blob of [manifest.config, ...manifest.layers]) {
    if (tar.has(blobName(blob.digest))) continue;
    const { stream } = await client.openBlob(blob.digest);
    await tar.add(blobName(blob.digest), blob.size, streamed(stream));
  }
  const name = `${image.repository}:${image.tag}`;
  const loaded = LOADED_ROLES.has(image.role);
  return {
    index: {
      mediaType,
      digest: wanted.digest,
      size: pulled.bytes.length,
      platform: { os, architecture: arch },
      ...(loaded ? { annotations: { "io.containerd.image.name": name, "org.opencontainers.image.ref.name": image.tag } } : {}),
    },
    load: loaded
      ? {
          Config: blobName(manifest.config.digest),
          RepoTags: [familiarName(image.repository, image.tag)],
          Layers: manifest.layers.map((layer) => blobName(layer.digest)),
        }
      : null,
  };
}

/** Writes the bundle of `releases` (directories) for `platform` to `out`. */
export async function writeBundle({ out, platform, releases, files = [], options = {} }) {
  if (!/^linux\/(amd64|arm64)$/.test(platform)) throw new Error(`${platform} is no platform a bundle is made for (linux/amd64, linux/arm64).`);
  const partial = `${out}.partial`;
  const tar = new TarWriter(partial);
  try {
    const index = [];
    const load = [];
    const imagesSeen = new Set();
    const images = [];
    for (const dir of releases) {
      const artifact = artifactOf(dir);
      for (const image of artifact.payload.images) {
        if (imagesSeen.has(image.digest)) continue;
        imagesSeen.add(image.digest);
        const entry = await addImage(tar, image, platform, options);
        index.push(entry.index);
        if (entry.load) load.push(entry.load);
        images.push(`${image.repository}:${image.tag}`);
      }
      for (const blob of artifact.blobs) {
        if (!tar.has(blobName(blob.digest))) await tar.addBytes(blobName(blob.digest), blob.bytes);
      }
      await tar.addBytes(blobName(artifact.digest), artifact.bytes);
      index.push({
        mediaType: artifact.manifest.mediaType,
        digest: artifact.digest,
        size: artifact.bytes.length,
        artifactType: RELEASE_ARTIFACT_TYPE,
      });
    }
    for (const { name, path } of files) await tar.addBytes(name, readFileSync(path));
    await tar.addBytes("oci-layout", Buffer.from(`${JSON.stringify({ imageLayoutVersion: "1.0.0" })}\n`));
    await tar.addBytes("manifest.json", Buffer.from(`${JSON.stringify(load)}\n`));
    const indexBytes = Buffer.from(
      `${JSON.stringify({ schemaVersion: 2, mediaType: "application/vnd.oci.image.index.v1+json", manifests: index })}\n`,
    );
    await tar.addBytes("index.json", indexBytes);
    tar.close();
    renameSync(partial, out);
    return { images, index: digestOf(indexBytes) };
  } catch (error) {
    try {
      tar.close();
    } finally {
      rmSync(partial, { force: true });
    }
    throw error;
  }
}

function parse(args) {
  const parsed = { releases: [], files: [] };
  for (let at = 0; at < args.length; at++) {
    const value = args[at + 1];
    if (value === undefined) throw new Error(`${args[at]} takes a value.`);
    if (args[at] === "--out") parsed.out = value;
    else if (args[at] === "--platform") parsed.platform = value;
    else if (args[at] === "--release") parsed.releases.push(value);
    else if (args[at] === "--file") {
      const eq = value.indexOf("=");
      if (eq <= 0) throw new Error(`--file ${value} is not <name>=<path>.`);
      parsed.files.push({ name: value.slice(0, eq), path: value.slice(eq + 1) });
    } else throw new Error(`unknown argument ${args[at]}.`);
    at++;
  }
  if (!parsed.out || !parsed.platform || parsed.releases.length === 0) {
    throw new Error("usage: release-bundle.mjs --out <file.tar> --platform linux/<arch> --release <dir>... [--file <name>=<path>]...");
  }
  return parsed;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  writeBundle(parse(process.argv.slice(2)))
    .then(({ images }) => console.log(`release-bundle: ${images.join(", ")} and ${process.argv.filter((a) => a === "--release").length} release(s).`))
    .catch((error) => {
      console.error(`::error::release-bundle: ${error instanceof Error ? error.message : String(error)}`);
      process.exit(1);
    });
}

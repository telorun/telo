#!/usr/bin/env node
// The signed release of a product (`packages/release-signature/README.md`): its payload,
// made from what the release published, and `release.dsse.json`, signed with the release
// key the `release-signing` environment holds.
//
//   payload  the payload of product `telo` or `control-plane`: every image the release names,
//            read from its registry by the reference given (its index digest and each
//            platform's), and every file of a directory the product lists, hashed.
//   sign     signs a payload with TELO_RELEASE_SIGNING_KEY (the 32-byte seed, unpadded
//            base64url). A key that is not an open entry of the committed
//            `release-keys.dsse.json` signs nothing, and the envelope is verified before it is
//            written beside a copy of that keys file: the two files every release attaches.
//
// Usage:
//   node scripts/release-signing.mjs payload --product <telo|control-plane> --version <v>
//        --images <images.json> --files <dir> [--upstream <upstream-releases.json>] [--release-generation <1|2>]
//        --out <payload.json>
//     --release-generation picks the payload generation written: 1 (the default) lists a file with no `libc`,
//     2 lists `libc` on every file with an `os`. Flip it to 2 only once every reader of the release accepts 2.
//     images.json: [{ "role": "runtime", "reference": "docker.io/telorun/node:<v>-slim[@sha256:…]",
//                     "libc": "gnu" | null, "abi"?: "node-137" }]
//   node scripts/release-signing.mjs sign --payload <payload.json> --out <dir>

import { createHash } from "node:crypto";
import { copyFileSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { parseReference, registryClient } from "./release-registry.mjs";
import { ROOT } from "./version-line.mjs";

const signature = await import(pathToFileURL(join(ROOT, "packages", "release-signature", "nodejs", "dist", "index.js")).href);

export const KEYS_FILE = join(ROOT, "packages", "release-signature", "release-keys.dsse.json");
const INDEX_TYPES = ["application/vnd.oci.image.index.v1+json", "application/vnd.docker.distribution.manifest.list.v2+json"];

/**
 * What a file of product `telo` is to its payload, or null when the release lists it not:
 * a standalone CLI archive `telo-<v>-<os>-<arch>[-<libc>].tar.gz|zip` (role `cli`).
 * Installers, checksums and the desktop host are assets of the GitHub release alone.
 */
export function teloFile(name, version) {
  const escaped = version.replace(/[\\^$.*+?()[\]{}|]/g, "\\$&");
  const match = new RegExp(`^telo-${escaped}-(linux|darwin|windows)-(amd64|arm64)(?:-(gnu|musl))?\\.(?:tar\\.gz|zip)$`).exec(name);
  return match ? { role: "cli", os: match[1], arch: match[2], libc: match[1] === "linux" ? (match[3] ?? "gnu") : null } : null;
}

/** The files of product `control-plane`, each with its role. */
export const CONTROL_PLANE_FILES = {
  "control-plane.sh": "install",
  "compose.yaml": "compose",
  "docker.sh": "agent-install",
  "install.sh": "agent-install",
  "telo-control-plane": "host-command",
  THIRD_PARTY_NOTICES: "notices",
};

/** The native agent's programs a control-plane release carries, by name: the executable, its checksums, and the proxy's and the certificate client's archives. */
export function agentFile(name, version) {
  if (name === "checksums.txt") return { role: "agent-checksums" };
  const escaped = version.replace(/[\\^$.*+?()[\]{}|]/g, "\\$&");
  const executable = new RegExp(`^telo-agent-${escaped}-linux-(amd64|arm64)$`).exec(name);
  if (executable) return { role: "agent", os: "linux", arch: executable[1], libc: "gnu" };
  const archive = /^(caddy_[0-9][0-9A-Za-z.-]*|lego_v[0-9][0-9A-Za-z.-]*)_linux_(amd64|arm64)\.tar\.gz$/.exec(name);
  if (archive) return { role: archive[1].startsWith("caddy") ? "deploy-proxy" : "acme-client", os: "linux", arch: archive[2], libc: null };
  return null;
}

/** A file as the payload lists it. */
export function fileEntry(name, bytes, attributes) {
  return {
    name,
    role: attributes.role,
    ...(attributes.os ? { os: attributes.os } : {}),
    ...(attributes.arch ? { arch: attributes.arch } : {}),
    ...(attributes.os ? { libc: attributes.libc ?? null } : {}),
    bytes: bytes.length,
    sha256: createHash("sha256").update(bytes).digest("hex"),
  };
}

/** The files of `directory` product `product` lists, in name order; every control-plane file must be there. */
export function productFiles({ product, version, directory }) {
  const names = readdirSync(directory).filter((name) => statSync(join(directory, name)).isFile()).sort();
  if (product === "control-plane") {
    const missing = Object.keys(CONTROL_PLANE_FILES).filter((name) => !names.includes(name));
    if (missing.length > 0) throw new Error(`${directory} holds no ${missing.join(", ")}, which every control-plane release lists.`);
    const listed = Object.entries(CONTROL_PLANE_FILES).map(([name, role]) => fileEntry(name, readFileSync(join(directory, name)), { role }));
    const programs = names.flatMap((name) => {
      const attributes = agentFile(name, version);
      return attributes ? [fileEntry(name, readFileSync(join(directory, name)), attributes)] : [];
    });
    return [...listed, ...programs];
  }
  const files = names.flatMap((name) => {
    const attributes = teloFile(name, version);
    return attributes ? [fileEntry(name, readFileSync(join(directory, name)), attributes)] : [];
  });
  if (!files.some((file) => file.role === "cli")) throw new Error(`${directory} holds no CLI archive of telo ${version}.`);
  return files;
}

/** An image as the payload lists it, from the index its registry serves (`bytes`, exactly as served). */
export function imageEntry({ role, repository, tag, bytes, mediaType, libc, abi }) {
  const index = JSON.parse(Buffer.from(bytes).toString("utf8"));
  const type = index.mediaType ?? mediaType;
  if (!INDEX_TYPES.includes(type) || !Array.isArray(index.manifests)) {
    throw new Error(`${repository}:${tag} is no multi-platform index (${type ?? "no media type"}); a release names an index and each platform's image.`);
  }
  // An attestation rides in the index as platform unknown/unknown; it is no platform of the image.
  const platforms = index.manifests
    .filter((manifest) => manifest.platform && manifest.platform.os !== "unknown")
    .map((manifest) => ({
      os: manifest.platform.os,
      arch: manifest.platform.architecture,
      libc: libc ?? null,
      ...(abi ? { abi } : {}),
      digest: manifest.digest,
    }));
  if (platforms.length === 0) throw new Error(`${repository}:${tag} lists no platform.`);
  return {
    role,
    repository,
    tag,
    digest: `sha256:${createHash("sha256").update(bytes).digest("hex")}`,
    platforms,
  };
}

/** Each image of `wanted`, its index read from its registry. */
export async function releaseImages(wanted, options = {}) {
  const images = [];
  for (const { role, reference, libc, abi } of wanted) {
    const { registry, repository, tag, digest } = parseReference(reference);
    if (!tag) throw new Error(`${reference} names no tag; a release lists each image by its tag and digest.`);
    const pulled = await registryClient(registry, repository, options).pullManifestBytes(digest ?? tag);
    images.push(imageEntry({ role, repository: `${registry}/${repository}`, tag, bytes: pulled.bytes, mediaType: pulled.mediaType, libc, abi }));
  }
  return images;
}

/** The upstream images the agent runs, as `apps/agent/upstream-releases.json` pins them. */
export function upstreamImages(text) {
  return JSON.parse(text).images.map(({ role, repository, tag, digest, platforms }) => ({ role, repository, tag, digest, platforms }));
}

/** The generations of the agent protocol the control plane serves: the crate's own. */
export function agentGenerations(read = (file) => readFileSync(join(ROOT, file), "utf8")) {
  const found = /^pub const GENERATION: u64 = (\d+);$/m.exec(read("packages/agent-protocol/src/common.rs"));
  if (!found) throw new Error("packages/agent-protocol/src/common.rs declares no GENERATION.");
  return [Number(found[1])];
}

/** The deploy contract generations this tree's CLI speaks. */
export function deployContracts(read = (file) => readFileSync(join(ROOT, file), "utf8")) {
  const found = /^export const DEPLOY_CONTRACTS: readonly number\[\] = \[([\d, ]+)\];$/m.exec(read("cli/nodejs/src/deploy/deploy-contract.ts"));
  if (!found) throw new Error("cli/nodejs/src/deploy/deploy-contract.ts declares no DEPLOY_CONTRACTS.");
  return found[1].split(",").map((generation) => Number(generation.trim()));
}

/** The payload as written, validated as a verifier will read it; generation 1 omits each file's `libc`. */
export function releasePayload({ product, version, publishedAt, images, files, contracts, generations, generation = 1 }) {
  if (generation !== 1 && generation !== 2) throw new Error(`--release-generation is ${generation}; use 1 or 2.`);
  const payload = {
    release: generation,
    product,
    version,
    publishedAt,
    images,
    files: generation === 1 ? files.map(({ libc, ...file }) => file) : files,
    ...(product === "telo" ? { contracts: { deploy: contracts } } : { agentGenerations: generations }),
  };
  signature.validateReleasePayload(payload);
  return payload;
}

/** `release.dsse.json` of `payload`, signed by the key whose seed is `seed`. */
export function signPayload(payload, seed, trust) {
  if (!seed) throw new Error("TELO_RELEASE_SIGNING_KEY is not set: a release is signed only in the release-signing environment.");
  const { keyid, privateKey } = signature.keyPairFromSeed(seed.trim());
  return signature.signRelease(payload, { keyid, privateKey }, trust);
}

function argument(args, name, required = true) {
  const at = args.indexOf(`--${name}`);
  const value = at === -1 ? undefined : args[at + 1];
  if (required && !value) throw new Error(`--${name} is required.`);
  return value;
}

async function main() {
  const [command, ...args] = process.argv.slice(2);
  if (command === "payload") {
    const product = argument(args, "product");
    const version = argument(args, "version");
    const images = await releaseImages(JSON.parse(readFileSync(argument(args, "images"), "utf8")));
    const upstream = argument(args, "upstream", false);
    if (upstream) images.push(...upstreamImages(readFileSync(upstream, "utf8")));
    const payload = releasePayload({
      product,
      version,
      publishedAt: new Date().toISOString().replace(/\.\d+Z$/, "Z"),
      images,
      files: productFiles({ product, version, directory: argument(args, "files") }),
      generation: Number(argument(args, "release-generation", false) ?? 1),
      ...(product === "telo" ? { contracts: deployContracts() } : { generations: agentGenerations() }),
    });
    writeFileSync(argument(args, "out"), `${JSON.stringify(payload, null, 2)}\n`);
    console.log(`release-signing: ${product} ${version}, ${payload.images.length} image(s), ${payload.files.length} file(s).`);
    return;
  }
  if (command === "sign") {
    const payload = JSON.parse(readFileSync(argument(args, "payload"), "utf8"));
    const out = argument(args, "out");
    const envelope = signPayload(payload, process.env.TELO_RELEASE_SIGNING_KEY);
    mkdirSync(out, { recursive: true });
    writeFileSync(join(out, "release.dsse.json"), signature.serializeEnvelope(envelope));
    copyFileSync(KEYS_FILE, join(out, "release-keys.dsse.json"));
    const row = signature.signedRelease(payload, envelope);
    console.log(`release-signing: ${row.product} ${row.version} signed by ${row.keyid}, payload ${row.payload}.`);
    return;
  }
  throw new Error(`unknown command '${command ?? ""}'; use payload or sign.`);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  main().catch((error) => {
    console.error(`::error::release-signing: ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  });
}

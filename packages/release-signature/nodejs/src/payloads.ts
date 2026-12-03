import { invalid } from "./errors.js";
import { keyIdOf } from "./keys.js";
import { isSemver } from "./semver.js";

export const RELEASE_PAYLOAD_TYPE = "application/vnd.telo.release.v1+json";
export const RELEASE_KEYS_PAYLOAD_TYPE = "application/vnd.telo.release-keys.v1+json";

export type ReleaseProduct = "telo" | "control-plane";
/** `deploy-proxy` and `acme-client` are upstream images, unmodified; the others are Telo's own. */
export type ImageRole = "runtime" | "control-plane" | "deploy-agent" | "deploy-proxy" | "acme-client";

export interface ReleaseImagePlatform {
  os: string;
  arch: string;
  /** `null` where the platform has none. */
  libc: string | null;
  abi?: string;
  /** The platform manifest's digest, `sha256:<hex>`. */
  digest: string;
}

export interface ReleaseImage {
  role: ImageRole;
  repository: string;
  tag: string;
  /** The index digest, `sha256:<hex>`. */
  digest: string;
  platforms: ReleaseImagePlatform[];
}

export interface ReleaseFile {
  name: string;
  role: string;
  os?: string;
  arch?: string;
  bytes: number;
  /** Lowercase hex. */
  sha256: string;
}

/** The payload of `release.dsse.json`. */
export interface ReleasePayload {
  release: 1;
  product: ReleaseProduct;
  version: string;
  /** RFC 3339. */
  publishedAt: string;
  images: ReleaseImage[];
  files: ReleaseFile[];
  /** Product `telo`: the deploy contract generations its CLI speaks. */
  contracts?: { deploy: number[] };
  /** Product `control-plane`: the agent generations it serves. */
  agentGenerations?: number[];
}

export interface ReleaseKey {
  keyid: string;
  /** Unpadded base64url of the raw 32-byte key. */
  publicKey: string;
}

/** A key of the keys payload: **open** without `releases`, **closed** with it. */
export interface ListedReleaseKey extends ReleaseKey {
  /** The payload digests (`sha256:<hex>`) of exactly the releases a key that stopped signing vouches for. */
  releases?: string[];
}

/** The payload of `release-keys.dsse.json`. */
export interface ReleaseKeysPayload {
  /** Only grows. */
  version: number;
  keys: ListedReleaseKey[];
}

type Obj = Record<string, unknown>;

function object(value: unknown, where: string): Obj {
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw invalid(`${where} must be an object.`);
  return value as Obj;
}

function string(value: unknown, where: string): string {
  if (typeof value !== "string" || value.length === 0) throw invalid(`${where} must be a non-empty string.`);
  return value;
}

function optionalString(value: unknown, where: string): string | undefined {
  return value === undefined ? undefined : string(value, where);
}

function list(value: unknown, where: string): unknown[] {
  if (!Array.isArray(value)) throw invalid(`${where} must be a list.`);
  return value;
}

function digest(value: unknown, where: string): string {
  const text = string(value, where);
  if (!/^sha256:[0-9a-f]{64}$/.test(text)) throw invalid(`${where} must be sha256:<64 lowercase hex>.`);
  return text;
}

function generations(value: unknown, where: string): number[] {
  const items = list(value, where);
  if (items.length === 0 || items.some((item) => !Number.isSafeInteger(item) || (item as number) < 1)) {
    throw invalid(`${where} must be a non-empty list of positive integers.`);
  }
  return items as number[];
}

const PRODUCTS: readonly string[] = ["telo", "control-plane"];
const IMAGE_ROLES: readonly string[] = ["runtime", "control-plane", "deploy-agent", "deploy-proxy", "acme-client"];

export function validateReleasePayload(value: unknown): ReleasePayload {
  const payload = object(value, "The release payload");
  if (payload.release !== 1) throw invalid(`The release payload's generation ${JSON.stringify(payload.release)} is not 1.`);
  const product = string(payload.product, "product");
  if (!PRODUCTS.includes(product)) throw invalid(`product ${JSON.stringify(product)} is not telo or control-plane.`);
  const version = string(payload.version, "version");
  if (!isSemver(version)) throw invalid(`version ${JSON.stringify(version)} is not a SemVer version.`);
  const publishedAt = string(payload.publishedAt, "publishedAt");
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/.test(publishedAt) || Number.isNaN(Date.parse(publishedAt))) {
    throw invalid("publishedAt is not an RFC 3339 timestamp.");
  }
  const images = list(payload.images, "images").map((raw, i): ReleaseImage => {
    const image = object(raw, `images[${i}]`);
    const role = string(image.role, `images[${i}].role`);
    if (!IMAGE_ROLES.includes(role)) throw invalid(`images[${i}].role ${JSON.stringify(role)} is unknown.`);
    const platforms = list(image.platforms, `images[${i}].platforms`).map((rawPlatform, j): ReleaseImagePlatform => {
      const platform = object(rawPlatform, `images[${i}].platforms[${j}]`);
      const libc = platform.libc;
      if (libc !== null && (typeof libc !== "string" || libc.length === 0)) throw invalid(`images[${i}].platforms[${j}].libc must be a string or null.`);
      const abi = optionalString(platform.abi, `images[${i}].platforms[${j}].abi`);
      return {
        os: string(platform.os, `images[${i}].platforms[${j}].os`),
        arch: string(platform.arch, `images[${i}].platforms[${j}].arch`),
        libc,
        ...(abi === undefined ? {} : { abi }),
        digest: digest(platform.digest, `images[${i}].platforms[${j}].digest`),
      };
    });
    return {
      role: role as ImageRole,
      repository: string(image.repository, `images[${i}].repository`),
      tag: string(image.tag, `images[${i}].tag`),
      digest: digest(image.digest, `images[${i}].digest`),
      platforms,
    };
  });
  const files = list(payload.files, "files").map((raw, i): ReleaseFile => {
    const file = object(raw, `files[${i}]`);
    const sha256 = string(file.sha256, `files[${i}].sha256`);
    if (!/^[0-9a-f]{64}$/.test(sha256)) throw invalid(`files[${i}].sha256 must be 64 lowercase hex characters.`);
    if (!Number.isSafeInteger(file.bytes) || (file.bytes as number) < 0) throw invalid(`files[${i}].bytes must be a non-negative integer.`);
    const name = string(file.name, `files[${i}].name`);
    if (name.includes("/") || name.includes("\\") || name === "." || name === "..") throw invalid(`files[${i}].name must be a plain file name.`);
    const os = optionalString(file.os, `files[${i}].os`);
    const arch = optionalString(file.arch, `files[${i}].arch`);
    return {
      name,
      role: string(file.role, `files[${i}].role`),
      ...(os === undefined ? {} : { os }),
      ...(arch === undefined ? {} : { arch }),
      bytes: file.bytes as number,
      sha256,
    };
  });
  const names = new Set<string>();
  for (const file of files) {
    if (names.has(file.name)) throw invalid(`files lists ${JSON.stringify(file.name)} twice.`);
    names.add(file.name);
  }
  const result: ReleasePayload = { release: 1, product: product as ReleaseProduct, version, publishedAt, images, files };
  if (product === "telo") {
    const contracts = object(payload.contracts, "contracts");
    result.contracts = { deploy: generations(contracts.deploy, "contracts.deploy") };
  } else {
    result.agentGenerations = generations(payload.agentGenerations, "agentGenerations");
  }
  return result;
}

/** Closed: a reader that ignored a restriction it does not know would trust too much. */
function closed(value: Obj, members: readonly string[], where: string): void {
  const unknown = Object.keys(value).find((name) => !members.includes(name));
  if (unknown !== undefined) throw invalid(`${where} has the unknown member ${JSON.stringify(unknown)}.`);
}

export function validateReleaseKeysPayload(value: unknown): ReleaseKeysPayload {
  const payload = object(value, "The release-keys payload");
  closed(payload, ["version", "keys"], "The release-keys payload");
  if (!Number.isSafeInteger(payload.version) || (payload.version as number) < 1) throw invalid("version must be a positive integer.");
  const keys = list(payload.keys, "keys").map((raw, i): ListedReleaseKey => {
    const key = object(raw, `keys[${i}]`);
    closed(key, ["keyid", "publicKey", "releases"], `keys[${i}]`);
    const keyid = string(key.keyid, `keys[${i}].keyid`);
    const publicKey = string(key.publicKey, `keys[${i}].publicKey`);
    if (keyIdOf(publicKey) !== keyid) throw invalid(`keys[${i}].keyid is not the SHA-256 of its public key.`);
    if (key.releases === undefined) return { keyid, publicKey };
    const releases = list(key.releases, `keys[${i}].releases`).map((entry, j) => digest(entry, `keys[${i}].releases[${j}]`));
    if (releases.length === 0) throw invalid(`keys[${i}].releases must list at least one release; a key with none to vouch for is removed.`);
    if (new Set(releases).size !== releases.length) throw invalid(`keys[${i}].releases lists a release twice.`);
    return { keyid, publicKey, releases };
  });
  if (keys.length === 0) throw invalid("keys must list at least one key.");
  if (new Set(keys.map((key) => key.keyid)).size !== keys.length) throw invalid("keys lists a key twice.");
  return { version: payload.version as number, keys };
}

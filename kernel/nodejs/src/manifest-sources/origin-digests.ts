import { httpManifestUrl, parseOciRef, splitIntegrity } from "@telorun/analyzer";
import { createHash } from "crypto";
import { readFileSync } from "fs";
import * as fs from "fs/promises";
import * as path from "path";
import { replaceIndexFile } from "../cache-entries.js";

/**
 * The manifest cache's one index, `<cacheRoot>/manifests/index/`
 * (`kernel/specs/runtime-seam.md` §9): one index entry per moving name, naming
 * the `sha256:<hex>` digest of the content entry the name reached when the
 * entry was written. Every name kind shares it:
 *
 * - an OCI tag, `oci://<host>/<repo>@<tag>` → the OCI manifest digest;
 * - a module manifest read over HTTP, its URL → the digest of the copy's bytes;
 * - a file of such a module, `sha256:<manifest hex> <file URL>` → the digest of
 *   the file's bytes.
 *
 * The entry for `name` is `<first 32 hex of SHA-256(UTF-8 name)>.json`, holding
 * exactly `{"name":…,"digest":…}` and a newline, replaced whole by rename.
 */
export const MANIFEST_INDEX_DIRECTORY = "index";

interface IndexEntry {
  name: string;
  digest: string;
}

const DIGEST = /^sha256:[0-9a-f]{64}$/;

/** The index name of an OCI ref's tag: `oci://<host>/<repo>@<tag>`, independent
 *  of the pin and of scheme spelling. */
export function originKey(ref: string): string {
  const { host, repo, reference } = parseOciRef(ref);
  return `oci://${host}/${repo}@${reference}`;
}

/** For a ref naming an artifact by tag, its index name and the same ref by
 *  `digest`; `undefined` for a ref that is not an OCI tag ref (a digest
 *  reference, a module nested in an artifact, any other scheme). */
export function taggedRef(
  ref: string,
): { key: string; atDigest: (digest: string) => string } | undefined {
  if (!/^oci:\/\//i.test(ref)) return undefined;
  let parsed: ReturnType<typeof parseOciRef>;
  try {
    parsed = parseOciRef(ref);
  } catch {
    return undefined;
  }
  if (parsed.path !== undefined || parsed.reference.startsWith("sha256:")) return undefined;
  const { host, repo, reference } = parsed;
  return {
    key: `oci://${host}/${repo}@${reference}`,
    atDigest: (digest) => `oci://${host}/${repo}@${digest}`,
  };
}

/** The index name of a manifest read over HTTP: the URL it is read from, the
 *  integrity fragment removed. `undefined` for any other ref. */
export const urlIndexName = (ref: string): string | undefined => httpManifestUrl(ref);

/** The index name of a file of the module whose manifest's bytes hash to
 *  `manifestDigest` (`sha256:<hex>`), fetched from `fileUrl`. */
export const moduleFileIndexName = (manifestDigest: string, fileUrl: string): string =>
  `${manifestDigest} ${fileUrl}`;

/** `sha256:<hex>` of `bytes` (a string is hashed as UTF-8). */
export const contentDigest = (bytes: string | Uint8Array): string =>
  `sha256:${createHash("sha256").update(bytes).digest("hex")}`;

/** The `sha256:<hex>` digest a ref's `#sha256-<base64url>` pin states, or
 *  `undefined` for a ref with no pin or one that names no SHA-256 digest. */
export function pinnedDigest(ref: string): string | undefined {
  const { integrity } = splitIntegrity(ref);
  if (!integrity?.startsWith("sha256-")) return undefined;
  const bytes = Buffer.from(integrity.slice("sha256-".length), "base64url");
  return bytes.length === 32 ? `sha256:${bytes.toString("hex")}` : undefined;
}

/** The file name of `name`'s index entry. */
export const indexEntryFileName = (name: string): string =>
  `${createHash("sha256").update(name, "utf8").digest("hex").slice(0, 32)}.json`;

/** The exact bytes of an index entry. */
export const indexEntryText = (name: string, digest: string): string =>
  `${JSON.stringify({ name, digest } satisfies IndexEntry)}\n`;

function indexEntryPath(manifestsDir: string, name: string): string {
  return path.join(manifestsDir, MANIFEST_INDEX_DIRECTORY, indexEntryFileName(name));
}

function parseEntry(text: string, name?: string): IndexEntry | undefined {
  let parsed: Partial<IndexEntry>;
  try {
    parsed = JSON.parse(text) as Partial<IndexEntry>;
  } catch {
    return undefined;
  }
  if (typeof parsed?.name !== "string" || typeof parsed.digest !== "string") return undefined;
  if (!DIGEST.test(parsed.digest)) return undefined;
  if (name !== undefined && parsed.name !== name) return undefined;
  return { name: parsed.name, digest: parsed.digest };
}

/**
 * The digest the index entry for `name` names, or `undefined` when there is
 * none. A missing or unreadable entry, or one recorded for another name, is a
 * name nothing has recorded, which every reader treats as unknown: the cache
 * misses and the origin is asked. It is a cache miss in the same sense a failed
 * `stat` is, not a suppressed error.
 */
export function readOriginDigest(manifestsDir: string, name: string): string | undefined {
  let text: string;
  try {
    text = readFileSync(indexEntryPath(manifestsDir, name), "utf-8");
  } catch {
    return undefined;
  }
  return parseEntry(text, name)?.digest;
}

/** Every index entry of one manifest cache directory, name → digest. */
export async function readOriginDigests(manifestsDir: string): Promise<Map<string, string>> {
  const dir = path.join(manifestsDir, MANIFEST_INDEX_DIRECTORY);
  let names: string[];
  try {
    names = await fs.readdir(dir);
  } catch {
    return new Map();
  }
  const out = new Map<string, string>();
  for (const file of names.filter((n) => n.endsWith(".json")).sort()) {
    let text: string;
    try {
      text = await fs.readFile(path.join(dir, file), "utf-8");
    } catch {
      continue;
    }
    const entry = parseEntry(text);
    if (entry && indexEntryFileName(entry.name) === file) out.set(entry.name, entry.digest);
  }
  return out;
}

/** Record index entries, one per name; an entry already naming the same digest
 *  is left alone, so a warmed read-only cache is never written. */
export async function writeOriginDigests(
  manifestsDir: string,
  digests: ReadonlyMap<string, string>,
): Promise<void> {
  for (const [name, digest] of digests) {
    if (readOriginDigest(manifestsDir, name) === digest) continue;
    const target = indexEntryPath(manifestsDir, name);
    await fs.mkdir(path.dirname(target), { recursive: true });
    await replaceIndexFile(target, indexEntryText(name, digest));
  }
}

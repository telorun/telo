import {
  DEFAULT_MANIFEST_FILENAME,
  nativeDirectoryHolding,
  sha256Base64Url,
  type ArtifactLayer,
  type NativeDirectory,
} from "@telorun/analyzer";
import * as fs from "fs/promises";
import * as path from "path";

import { findOwnerDoc, parseManifestDocs, serializeManifestDocs } from "./module-manifest.js";

/** A regular file of a payload layer; `executable` when it ships with its
 *  execute bit set. */
export interface PayloadRegularFile {
  /** POSIX-relative path inside the bundle. */
  name: string;
  content: Buffer | Uint8Array;
  executable?: boolean;
}

/** A symbolic link of a payload layer. `link` is the target exactly as the link
 *  stores it, relative to the link's own directory. */
export interface PayloadLink {
  /** POSIX-relative path inside the bundle. */
  name: string;
  link: string;
}

export type PayloadFile = PayloadRegularFile | PayloadLink;

/** A regular file known by its `sources:` pin rather than by bytes on disk — a
 *  staged file on a tree where nothing is staged. It digests exactly as the file
 *  it pins, and cannot be framed. */
export interface PayloadPinnedFile {
  /** POSIX-relative path inside the bundle. */
  name: string;
  /** Lowercase hex SHA-256 of the file's bytes, as the pin records it. */
  sha256: string;
  executable: boolean;
}

/** A whole native directory known by its `sources:` pin rather than by its files
 *  on disk. It digests exactly as the files it pins, and cannot be framed. */
export interface PayloadPinnedDirectory {
  /** POSIX-relative path inside the bundle. */
  name: string;
  /** Lowercase hex directory digest, as the pin records it. */
  directorySha256: string;
}

/** An entry a layer's integrity is computed over. */
export type LayerEntry = PayloadFile | PayloadPinnedFile | PayloadPinnedDirectory;

export function isPayloadLink(file: LayerEntry): file is PayloadLink {
  return "link" in file;
}

export function isPinnedFile(file: LayerEntry): file is PayloadPinnedFile {
  return "sha256" in file;
}

export function isPinnedDirectory(file: LayerEntry): file is PayloadPinnedDirectory {
  return "directorySha256" in file;
}

/** The line an entry other than a directory contributes to a digest. */
async function entryLine(file: PayloadFile | PayloadPinnedFile): Promise<string> {
  if (isPayloadLink(file)) return `${file.name}\0l\0${file.link}`;
  const digest = isPinnedFile(file)
    ? Buffer.from(file.sha256, "hex").toString("base64url")
    : await sha256Base64Url(
        file.content instanceof Uint8Array ? file.content : new Uint8Array(file.content),
      );
  return file.executable ? `${file.name}\0${digest}\0x` : `${file.name}\0${digest}`;
}

const digestOfLines = (lines: readonly string[]): Promise<string> =>
  sha256Base64Url(new TextEncoder().encode([...lines].sort().join("\n")));

/**
 * The digest of one directory's files, their names relative to it, as lowercase
 * hex: SHA-256 over the sorted lines of its entries, each the line a layer's
 * entry of its kind has. Without `executeBits` — a Windows directory — every file
 * has the plain file line, so a tree staged on any system digests the same.
 */
export async function computeDirectoryDigest(
  files: readonly (PayloadFile | PayloadPinnedFile)[],
  { executeBits }: { executeBits: boolean },
): Promise<string> {
  const lines = await Promise.all(
    files.map((file) =>
      entryLine(!executeBits && !isPayloadLink(file) ? { ...file, executable: false } : file),
    ),
  );
  return Buffer.from(await digestOfLines(lines), "base64url").toString("hex");
}

/**
 * Canonical per-file content digest of one **layer**'s files — the `integrity`
 * value of that layer's entry in the published `layers:` index. SHA-256 over the
 * sorted lines of every file in the layer, `telo.yaml` excluded (it is the
 * manifest layer, which carries the index and so cannot hash itself; the
 * importer's `#sha256-...` pin covers it instead). The lines:
 *
 * - regular file: `<path>\0<sha256(content)>`
 * - executable file: `<path>\0<sha256(content)>\0x`
 * - symbolic link: `<path>\0l\0<target>`
 * - native directory: `<path>\0d\0<digest>`, the {@link computeDirectoryDigest}
 *   of everything beneath it, whose files have no line of their own
 *
 * A regular file's line predates the others and is unchanged, so every
 * integrity already published still verifies. The forms cannot collide: a path
 * holds no `\0`, and a digest is 43 base64url characters where `l` and `d` are one.
 *
 * Hashing file *contents* rather than the tar/gzip bytes makes the digest
 * independent of archive framing, so publisher and client compute the same
 * value from the same file set, and it can be re-derived from the extracted
 * files on disk ({@link readPayloadFile}) — which is what makes a per-layer
 * cache checkable without re-tarring, and why the execute bit and a link's
 * target are in the line. Distinct from the layer's `blob` digest, which covers
 * the pushed bytes and addresses the layer. Returns `sha256-<base64url>`.
 *
 * A pinned entry contributes the line of what it pins, which is what lets a
 * tree with nothing staged compute the number publish derives from the bytes.
 *
 * `directories` are the module's native directories — the ones the layer holds
 * nothing of contribute nothing.
 */
export async function computeFilesIntegrity(
  files: readonly LayerEntry[],
  directories: readonly NativeDirectory[] = [],
): Promise<string> {
  const lines: string[] = [];
  const held = new Map<NativeDirectory, (PayloadFile | PayloadPinnedFile)[]>();
  const directoryLine = (name: string, sha256: string) =>
    `${name}\0d\0${Buffer.from(sha256, "hex").toString("base64url")}`;
  for (const file of files) {
    if (file.name === DEFAULT_MANIFEST_FILENAME) continue;
    if (isPinnedDirectory(file)) {
      lines.push(directoryLine(file.name, file.directorySha256));
      continue;
    }
    const directory = nativeDirectoryHolding(directories, file.name);
    if (!directory) {
      lines.push(await entryLine(file));
      continue;
    }
    const inside = held.get(directory) ?? [];
    inside.push({ ...file, name: file.name.slice(directory.path.length + 1) });
    held.set(directory, inside);
  }
  for (const [directory, inside] of held) {
    lines.push(directoryLine(directory.path, await computeDirectoryDigest(inside, directory)));
  }
  return `sha256-${await digestOfLines(lines)}`;
}

/** The integrity of one built layer, whose `directories` are the native
 *  directories it holds. */
export function computeLayerIntegrity(layer: {
  readonly files: readonly LayerEntry[];
  readonly directories?: readonly NativeDirectory[];
}): Promise<string> {
  return computeFilesIntegrity(layer.files, layer.directories);
}

/** Every file and link beneath `dir`, by `dir`-relative POSIX path, sorted. A
 *  link is listed, never followed. */
export async function listPayloadFiles(dir: string, prefix = ""): Promise<string[]> {
  const out: string[] = [];
  for (const entry of await fs.readdir(path.join(dir, prefix), { withFileTypes: true })) {
    const name = prefix === "" ? entry.name : `${prefix}/${entry.name}`;
    if (entry.isDirectory()) out.push(...(await listPayloadFiles(dir, name)));
    else out.push(name);
  }
  return out.sort();
}

/**
 * Read one payload file off disk as the kind it is: a symbolic link as a link
 * (never followed), a file with any execute bit as executable. What publish
 * reads a module directory with; re-deriving a materialized layer's integrity
 * from disk reads it the same way.
 */
export async function readPayloadFile(dir: string, name: string): Promise<PayloadFile> {
  const abs = path.resolve(dir, name);
  const stat = await fs.lstat(abs);
  if (stat.isSymbolicLink()) return { name, link: (await fs.readlink(abs)).replace(/\\/g, "/") };
  if (!stat.isFile()) {
    throw new Error(`'${name}' is neither a regular file nor a symbolic link, so it cannot ship.`);
  }
  const content = await fs.readFile(abs);
  return (stat.mode & 0o111) !== 0 ? { name, content, executable: true } : { name, content };
}

/** How many payload files are open at once: a native directory holds thousands. */
const OPEN_FILES = 64;

/**
 * {@link readPayloadFile} over `names`, in order, with at most {@link OPEN_FILES}
 * of them open at a time.
 */
export async function readPayloadFiles(dir: string, names: readonly string[]): Promise<PayloadFile[]> {
  const files = new Array<PayloadFile>(names.length);
  let next = 0;
  const worker = async (): Promise<void> => {
    while (next < names.length) {
      const index = next++;
      files[index] = await readPayloadFile(dir, names[index]!);
    }
  };
  await Promise.all(Array.from({ length: Math.min(OPEN_FILES, names.length) }, worker));
  return files;
}

/**
 * Write the `layers:` index onto the manifest's owner doc so the published
 * `telo.yaml` pins and addresses every payload layer — transitively covered by
 * importers' `#sha256-...` hash over this manifest.
 *
 * Called after the payload blobs are pushed and before the manifest blob is,
 * which is what keeps the index non-circular: it names only layers other than
 * the one carrying it. Each layer's own digest excludes `telo.yaml`, so
 * injecting the index does not invalidate any of them. Returns the manifest
 * unchanged when it has no owner doc.
 */
export function injectLayerIndex(manifest: string, layers: readonly ArtifactLayer[]): string {
  const docs = parseManifestDocs(manifest);
  const owner = findOwnerDoc(docs);
  if (!owner) return manifest;
  owner.set(
    "layers",
    layers.map((layer) => ({
      role: layer.role,
      ...(layer.selector ? { selector: { ...layer.selector } } : {}),
      blob: layer.blob,
      integrity: layer.integrity,
    })),
  );
  return serializeManifestDocs(docs);
}

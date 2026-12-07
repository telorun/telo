import { ArchiveBounds, boundsFor } from "./bounds.js";
import { malformed, tooLarge } from "./errors.js";
import { ArchiveIndex, APP_ROOT, assertIndexSize, INDEX_PATH, serializeArchiveIndex, validateArchiveIndex } from "./index-file.js";
import { excludedSourceName, serializeSourceIndex, SourceIndex, SOURCE_INDEX_PATH, SOURCE_ROOT, validateSourceIndex } from "./source-index.js";
import { LinkTargets } from "./links.js";
import { ListingDigest, ListingMode } from "./listing.js";
import { assertPath, compareUtf8, linkTargetViolation, PathRegistry, utf8 } from "./paths.js";
import { CreateSha256, createJsSha256, sha256Hex, toHex } from "./sha256.js";
import { BLOCK, encodeHeader, encodePaxRecord, MAX_ENTRY_BYTES, splitUstarName } from "./tar-format.js";
import { ByteStream, chunksOf, gzipped, observing, streamOf } from "./streams.js";

/** A regular file: its size is declared up front and checked against the bytes `open` yields. */
export interface ArchiveFile {
  path: string;
  executable?: boolean;
  size: number;
  open(): ByteStream | Promise<ByteStream>;
}

/** A link, allowed only with `links: true`. */
export interface ArchiveLink {
  path: string;
  /** Relative text, resolved from the link's directory. */
  link: string;
}

export type ArchiveInput = ArchiveFile | ArchiveLink;

export interface PackOptions {
  files: Iterable<ArchiveInput>;
  /** The application's `telo-archive.json`; required unless `links` is set, which packs a plain tree. */
  index?: ArchiveIndex;
  links?: boolean;
  bounds?: Partial<ArchiveBounds>;
  createHasher?: CreateSha256;
}

export interface PackResult {
  /** `sha256:<hex>` of the content listing. */
  digest: string;
  /** Entries in the listing, the index included. */
  entries: number;
  unpackedBytes: number;
  compressedBytes: number;
}

const zero = new Uint8Array(BLOCK);

function isLink(input: ArchiveInput): input is ArchiveLink {
  return (input as ArchiveLink).link !== undefined;
}

function padding(size: number): Uint8Array {
  return zero.subarray(0, (BLOCK - (size % BLOCK)) % BLOCK);
}

/** One tar entry's leading blocks: a pax header when ustar cannot hold the path or link, then the header. */
function* entryHeaders(path: string, type: "0" | "2", size: number, executable: boolean, link?: string): Generator<Uint8Array> {
  const pathBytes = utf8(path);
  const split = splitUstarName(pathBytes);
  const linkBytes = link === undefined ? undefined : utf8(link);
  const longLink = linkBytes !== undefined && linkBytes.length > 100;
  if (split === null || longLink) {
    const records: Uint8Array[] = [];
    if (split === null) records.push(encodePaxRecord("path", pathBytes));
    if (longLink) records.push(encodePaxRecord("linkpath", linkBytes));
    const data = new Uint8Array(records.reduce((n, r) => n + r.length, 0));
    let at = 0;
    for (const record of records) {
      data.set(record, at);
      at += record.length;
    }
    yield encodeHeader({ name: utf8("PaxHeader"), type: "x", size: data.length, executable: false });
    yield data;
    yield padding(data.length);
  }
  yield encodeHeader({
    name: split?.name ?? utf8("pax"),
    prefix: split?.prefix,
    type,
    size,
    executable,
    linkname: longLink ? undefined : linkBytes,
  });
}

/** What one kind of archive holds besides its entries: its index, and the directory everything else is below. */
interface PackProfile {
  readonly links: boolean;
  readonly bounds: ArchiveBounds;
  readonly index?: {
    readonly path: string;
    readonly bytes: Uint8Array;
    /** Paths the index names, each a file of the archive. */
    readonly files: readonly string[];
    readonly missing: (file: string) => string;
  };
  readonly root?: { readonly dir: string; readonly outside: string; readonly excluded: boolean };
}

/**
 * Packs a tree into a gzipped tar and the digest of its listing. `stream` is the archive; `result`
 * settles when it has been read to its end (or rejects when it fails). Memory holds the entries'
 * metadata and the chunk in hand, whatever the sizes.
 */
export function packArchive(options: PackOptions): { stream: ReadableStream<Uint8Array>; result: Promise<PackResult> } {
  const links = options.links === true;
  const bounds = boundsFor(links, options.bounds);
  if (!links && options.index === undefined) {
    throw malformed("index-missing", "An application archive needs its index; pass `links: true` to pack a plain tree.");
  }
  if (links && options.index !== undefined) throw malformed("index-unexpected", "A tree packed with `links` has no index.");
  let profile: PackProfile = { links, bounds };
  if (options.index !== undefined) {
    const index = validateArchiveIndex({ ...options.index, modules: [...options.index.modules].sort((a, b) => compareUtf8(a.path, b.path)) });
    const bytes = serializeArchiveIndex(index);
    assertIndexSize(bytes.length);
    profile = {
      links,
      bounds,
      index: {
        path: INDEX_PATH,
        bytes,
        files: index.modules.map((module) => module.path),
        missing: (file) => `${INDEX_PATH}: the module ${JSON.stringify(file)} is not a file of the archive.`,
      },
      root: { dir: APP_ROOT, outside: "path-outside-app", excluded: false },
    };
  }
  return packWith(profile, options.files, options.createHasher ?? createJsSha256);
}

export interface PackSourceOptions {
  /** The workspace's files, each below `src/`; links are refused. */
  files: Iterable<ArchiveFile>;
  index: SourceIndex;
  bounds?: Partial<ArchiveBounds>;
  createHasher?: CreateSha256;
}

/**
 * Packs a workspace into a source archive: the application archive's container, bounds and listing
 * digest, with `telo-source.json` first and every file below `src/`. A path in `node_modules`, `.telo`
 * or `.git` is refused; leaving out the sensitive env files is the caller's.
 */
export function packSource(options: PackSourceOptions): { stream: ReadableStream<Uint8Array>; result: Promise<PackResult> } {
  const index = validateSourceIndex(options.index);
  const bytes = serializeSourceIndex(index);
  assertIndexSize(bytes.length, SOURCE_INDEX_PATH);
  const profile: PackProfile = {
    links: false,
    bounds: boundsFor(false, options.bounds),
    index: {
      path: SOURCE_INDEX_PATH,
      bytes,
      files: [index.entry],
      missing: (file) => `${SOURCE_INDEX_PATH}: the entry ${JSON.stringify(file)} is not a file of the archive.`,
    },
    root: { dir: SOURCE_ROOT, outside: "path-outside-source", excluded: true },
  };
  return packWith(profile, options.files, options.createHasher ?? createJsSha256);
}

function packWith(
  profile: PackProfile,
  files: Iterable<ArchiveInput>,
  create: CreateSha256,
): { stream: ReadableStream<Uint8Array>; result: Promise<PackResult> } {
  const { links, bounds, root } = profile;
  const inputs = [...files].sort((a, b) => compareUtf8(a.path, b.path));
  const registry = new PathRegistry(bounds);
  const linkTargets = new LinkTargets(bounds);
  let unpacked = 0;
  const indexBytes = profile.index?.bytes;
  if (profile.index !== undefined) registry.add(profile.index.path);
  const entryCount = inputs.length + (indexBytes === undefined ? 0 : 1);
  if (entryCount > bounds.maxEntries) throw tooLarge("too-many-entries", `The archive holds ${entryCount} entries; the bound is ${bounds.maxEntries}.`);
  for (const input of inputs) {
    assertPath(input.path);
    registry.add(input.path);
    if (root !== undefined) {
      if (!input.path.startsWith(`${root.dir}/`)) {
        throw malformed(root.outside, `The path ${JSON.stringify(input.path)} is not below ${root.dir}/.`);
      }
      const excluded = root.excluded ? excludedSourceName(input.path) : undefined;
      if (excluded !== undefined) {
        throw malformed("path-excluded", `The path ${JSON.stringify(input.path)} lies in ${excluded}, which a source archive never holds.`);
      }
    }
    if (isLink(input)) {
      if (!links) throw malformed("link-not-allowed", `The path ${JSON.stringify(input.path)} is a link; ${root?.excluded ? "a source" : "an application"} archive holds regular files only.`);
      const violation = linkTargetViolation(input.link);
      if (violation !== null) throw malformed(violation, `The link ${JSON.stringify(input.path)} has a target that is refused (${violation}).`);
      linkTargets.add(input.path, input.link);
      unpacked += utf8(input.link).length;
    } else {
      if (!Number.isSafeInteger(input.size) || input.size < 0 || input.size > MAX_ENTRY_BYTES) {
        throw malformed("size-invalid", `The size of ${JSON.stringify(input.path)} is not a valid file size.`);
      }
      unpacked += input.size;
    }
  }
  if (indexBytes !== undefined) unpacked += indexBytes.length;
  if (unpacked > bounds.maxUnpackedBytes) throw tooLarge("too-much-content", `The archive holds ${unpacked} bytes of content; the bound is ${bounds.maxUnpackedBytes}.`);
  linkTargets.checkConfinement();
  if (profile.index !== undefined) {
    const present = new Set(inputs.filter((input) => !isLink(input)).map((input) => input.path));
    for (const file of profile.index.files) {
      if (!present.has(file)) throw malformed("index-invalid", profile.index.missing(file));
    }
  }
  const indexPath = profile.index?.path;

  let settle!: { resolve: (result: PackResult) => void; reject: (error: unknown) => void };
  const result = new Promise<PackResult>((resolve, reject) => {
    settle = { resolve, reject };
  });
  result.catch(() => undefined);

  const listing = new ListingDigest(create);
  async function* tar(): AsyncGenerator<Uint8Array, void, undefined> {
    if (indexBytes !== undefined && indexPath !== undefined) {
      listing.hold(indexPath, "644", indexBytes.length, sha256Hex(create, indexBytes));
      yield* entryHeaders(indexPath, "0", indexBytes.length, false);
      yield indexBytes;
      yield padding(indexBytes.length);
    }
    for (const input of inputs) {
      if (isLink(input)) {
        const text = utf8(input.link);
        listing.add(input.path, "link", text.length, sha256Hex(create, text));
        yield* entryHeaders(input.path, "2", 0, false, input.link);
        continue;
      }
      yield* entryHeaders(input.path, "0", input.size, input.executable === true);
      const hasher = create();
      let sent = 0;
      const source = chunksOf(await input.open());
      try {
        for await (const chunk of source) {
          sent += chunk.length;
          if (sent > input.size) throw malformed("source-size-mismatch", `${JSON.stringify(input.path)} holds more than its declared ${input.size} bytes.`);
          hasher.update(chunk);
          yield chunk;
        }
      } finally {
        await source.return();
      }
      if (sent !== input.size) throw malformed("source-size-mismatch", `${JSON.stringify(input.path)} holds ${sent} bytes, not its declared ${input.size}.`);
      yield padding(input.size);
      const mode: ListingMode = input.executable === true ? "755" : "644";
      listing.add(input.path, mode, input.size, toHex(hasher.digest()));
    }
    yield zero;
    yield zero;
  }

  let compressed = 0;
  const gz = observing(gzipped(streamOf(tar())), (chunk) => {
    compressed += chunk.length;
    if (compressed > bounds.maxCompressedBytes) {
      throw tooLarge("compressed-too-large", `The compressed archive exceeds ${bounds.maxCompressedBytes} bytes.`);
    }
  });
  const reader = chunksOf(gz);
  const stream = streamOf(
    (async function* () {
      let finished = false;
      try {
        yield* reader;
        finished = true;
        settle.resolve({ digest: listing.finish(), entries: entryCount, unpackedBytes: unpacked, compressedBytes: compressed });
      } catch (error) {
        finished = true;
        settle.reject(error);
        throw error;
      } finally {
        if (!finished) settle.reject(new Error("The archive stream was cancelled before its end."));
      }
    })(),
  );
  return { stream, result };
}

import { ArchiveBounds, boundsFor } from "./bounds.js";
import { ArchiveError, malformed, tooLarge } from "./errors.js";
import { ArchiveIndex, APP_ROOT, assertIndexSize, INDEX_PATH, parseArchiveIndex } from "./index-file.js";
import { excludedSourceName, parseSourceIndex, SourceIndex, SOURCE_INDEX_PATH, SOURCE_ROOT } from "./source-index.js";
import { LinkTargets } from "./links.js";
import { ListingDigest, ListingMode } from "./listing.js";
import { assertPath, compareUtf8, linkTargetViolation, PathRegistry } from "./paths.js";
import { CreateSha256, createJsSha256, toHex } from "./sha256.js";
import { ByteCursor, ByteStream, chunksOf, gunzipped, streamOf } from "./streams.js";
import { BLOCK, decodeHeader, decodePax, isZeroBlock, MAX_PAX_BYTES } from "./tar-format.js";

/** Receives one file's bytes as they are verified in flight; a chunk is valid only during the call. */
export interface ArchiveFileWriter {
  write(chunk: Uint8Array): void | Promise<void>;
  close(): void | Promise<void>;
  /** The file will not be completed; discard it. */
  abort(): void | Promise<void>;
}

/**
 * Where an archive lands. The reader hands over every entry as it arrives, before the whole is known
 * good, so a sink writes only below a fresh directory (exclusive create, no link following) and
 * makes it visible in `commit`, which runs only after the digest matched; `abort` discards it.
 */
export interface ArchiveSink {
  openFile(entry: { path: string; executable: boolean; size: number }): ArchiveFileWriter | Promise<ArchiveFileWriter>;
  /** Required when unpacking with `links: true`. */
  createLink?(entry: { path: string; target: string }): void | Promise<void>;
  commit(): void | Promise<void>;
  abort(error: unknown): void | Promise<void>;
}

export interface UnpackOptions {
  /** The gzipped tar. */
  source: ByteStream;
  sink: ArchiveSink;
  /** `sha256:<hex>`: what the listing must hash to before the sink commits. */
  expectedDigest: string;
  links?: boolean;
  bounds?: Partial<ArchiveBounds>;
  createHasher?: CreateSha256;
}

export interface UnpackResult {
  digest: string;
  /** The application's index; absent for a tree unpacked with `links: true`. */
  index?: ArchiveIndex;
  entries: number;
  unpackedBytes: number;
  compressedBytes: number;
}

export interface UnpackSourceOptions {
  /** The gzipped tar. */
  source: ByteStream;
  sink: ArchiveSink;
  /** `sha256:<hex>`: what the listing must hash to before the sink commits. */
  expectedDigest: string;
  bounds?: Partial<ArchiveBounds>;
  createHasher?: CreateSha256;
}

export interface UnpackSourceResult {
  digest: string;
  index: SourceIndex;
  entries: number;
  unpackedBytes: number;
  compressedBytes: number;
}

/** What one kind of archive holds besides its entries, as a reader holds it to that. */
interface ReadProfile<I> {
  readonly links: boolean;
  readonly bounds: ArchiveBounds;
  readonly index?: {
    readonly path: string;
    /** The index of the other indexed kind, which this reader refuses by name. */
    readonly other: { readonly path: string; readonly kind: string };
    readonly kind: string;
    readonly parse: (bytes: Uint8Array) => { index: I; files: readonly string[] };
    readonly missing: (file: string) => string;
  };
  readonly root?: { readonly dir: string; readonly outside: string; readonly excluded: boolean };
}

const APPLICATION_INDEX = {
  path: INDEX_PATH,
  kind: "an application",
  other: { path: SOURCE_INDEX_PATH, kind: "a source" },
  parse: (bytes: Uint8Array) => {
    const index = parseArchiveIndex(bytes);
    return { index, files: index.modules.map((module) => module.path) };
  },
  missing: (file: string) => `${INDEX_PATH}: the module ${JSON.stringify(file)} is not a file of the archive.`,
};

const SOURCE_INDEX = {
  path: SOURCE_INDEX_PATH,
  kind: "a source",
  other: { path: INDEX_PATH, kind: "an application" },
  parse: (bytes: Uint8Array) => {
    const index = parseSourceIndex(bytes);
    return { index, files: [index.entry] };
  },
  missing: (file: string) => `${SOURCE_INDEX_PATH}: the entry ${JSON.stringify(file)} is not a file of the archive.`,
};

const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

function decodeText(bytes: Uint8Array, what: string): string {
  try {
    return decoder.decode(bytes);
  } catch {
    throw malformed("not-utf8", `A ${what} is not UTF-8.`);
  }
}

/**
 * Reads a gzipped tar as a stream and refuses everything it does not understand: only regular files
 * (and links with `links: true`), only the pax keys `path` / `linkpath`, no trailing data, no path the
 * rules refuse, and the bounds counted as bytes arrive. Memory holds the entries' paths and one chunk.
 */
export async function unpackArchive(options: UnpackOptions): Promise<UnpackResult> {
  const links = options.links === true;
  const bounds = boundsFor(links, options.bounds);
  if (links && options.sink.createLink === undefined) throw new TypeError("A sink unpacking with `links: true` must implement createLink.");
  const profile: ReadProfile<ArchiveIndex> = links
    ? { links, bounds }
    : { links, bounds, index: APPLICATION_INDEX, root: { dir: APP_ROOT, outside: "path-outside-app", excluded: false } };
  const read = await unpackWith(options, profile);
  return { digest: read.digest, ...(read.index === undefined ? {} : { index: read.index }), entries: read.entries, unpackedBytes: read.unpackedBytes, compressedBytes: read.compressedBytes };
}

/**
 * Reads a source archive with the application archive's reader and bounds: `telo-source.json` first,
 * every other entry a regular file below `src/`, none in `node_modules`, `.telo` or `.git`. An
 * application archive is refused as `archive-kind-mismatch`, as the application reader refuses this.
 */
export async function unpackSource(options: UnpackSourceOptions): Promise<UnpackSourceResult> {
  const profile: ReadProfile<SourceIndex> = {
    links: false,
    bounds: boundsFor(false, options.bounds),
    index: SOURCE_INDEX,
    root: { dir: SOURCE_ROOT, outside: "path-outside-source", excluded: true },
  };
  const read = await unpackWith(options, profile);
  return { digest: read.digest, index: read.index!, entries: read.entries, unpackedBytes: read.unpackedBytes, compressedBytes: read.compressedBytes };
}

async function unpackWith<I>(
  options: { source: ByteStream; sink: ArchiveSink; expectedDigest: string; createHasher?: CreateSha256 },
  profile: ReadProfile<I>,
): Promise<{ digest: string; index?: I; entries: number; unpackedBytes: number; compressedBytes: number }> {
  const { links, bounds } = profile;
  const create = options.createHasher ?? createJsSha256;
  const { sink } = options;

  let compressed = 0;
  let sourceFailure: { error: unknown } | null = null;
  const counted = (async function* () {
    try {
      for await (const chunk of chunksOf(options.source)) {
        compressed += chunk.length;
        if (compressed > bounds.maxCompressedBytes) {
          throw tooLarge("compressed-too-large", `The archive exceeds ${bounds.maxCompressedBytes} compressed bytes.`);
        }
        yield chunk;
      }
    } catch (error) {
      sourceFailure = { error };
      throw error;
    }
  })();
  const inflated = chunksOf(gunzipped(streamOf(counted)));
  const cursor = new ByteCursor(
    (async function* () {
      try {
        yield* inflated;
      } catch (error) {
        if (sourceFailure !== null) throw (sourceFailure as { error: unknown }).error;
        if (error instanceof ArchiveError) throw error;
        throw malformed("gzip-invalid", "The archive is not valid gzip.");
      }
    })(),
  );

  let openWriter: ArchiveFileWriter | null = null;
  try {
    const result = await readTree();
    if (result.digest !== options.expectedDigest) {
      throw new ArchiveError(
        "archive_digest_mismatch",
        "digest-mismatch",
        `The archive's content digests to ${result.digest}, not the expected ${options.expectedDigest}.`,
      );
    }
    await sink.commit();
    return result;
  } catch (error) {
    await cursor.close().catch(() => undefined);
    if (openWriter !== null) await (openWriter as ArchiveFileWriter).abort();
    try {
      await sink.abort(error);
    } catch (abortFailure) {
      if (error instanceof Error) (error as Error & { abortFailure?: unknown }).abortFailure = abortFailure;
    }
    throw error;
  }

  async function readTree(): Promise<{ digest: string; index?: I; entries: number; unpackedBytes: number; compressedBytes: number }> {
    const registry = new PathRegistry(bounds);
    const listing = new ListingDigest(create);
    const linkTargets = new LinkTargets(bounds);
    const filePaths = new Set<string>();
    let index: I | undefined;
    let named: readonly string[] = [];
    const indexed = profile.index;
    const root = profile.root;
    let entries = 0;
    let unpacked = 0;
    let previous: string | null = null;
    let pax: Map<string, Uint8Array> | null = null;

    for (;;) {
      const block = await cursor.exactOrEnd(BLOCK);
      if (block === null) throw malformed("truncated", "The archive ends without its end marker.");
      if (isZeroBlock(block)) {
        const second = await cursor.exactOrEnd(BLOCK);
        if (second === null || !isZeroBlock(second)) throw malformed("end-marker-invalid", "The end marker is not two zero blocks.");
        if (!(await cursor.atEnd())) throw malformed("trailing-data", "Data follows the end marker.");
        break;
      }
      const header = decodeHeader(block);

      if (header.type === "x") {
        if (pax !== null) throw malformed("pax-invalid", "A pax header follows another.");
        if (header.size === 0 || header.size > MAX_PAX_BYTES) throw malformed("pax-invalid", "A pax header's size is out of range.");
        const data = await cursor.exact(header.size);
        await skipPadding(header.size);
        pax = decodePax(data, links ? ["path", "linkpath"] : ["path"]);
        continue;
      }
      if (header.type !== "0" && header.type !== "2") {
        throw malformed("entry-type-refused", `A tar entry of type ${JSON.stringify(header.type)} is not read.`);
      }
      if (header.type === "2" && !links) throw malformed("link-not-allowed", `${profile.index?.kind === "a source" ? "A source" : "An application"} archive holds regular files only.`);

      entries++;
      if (entries > bounds.maxEntries) throw tooLarge("too-many-entries", `The archive holds more than ${bounds.maxEntries} entries.`);

      const rawPath = pax?.get("path") ?? header.path;
      const rawLink = pax?.get("linkpath") ?? header.linkname;
      pax = null;
      const path = decodeText(rawPath, "path");
      assertPath(path);
      const isIndex = indexed !== undefined && entries === 1;
      if (indexed !== undefined && entries === 1 && path !== indexed.path) {
        if (path === indexed.other.path) {
          throw malformed(
            "archive-kind-mismatch",
            `The archive is ${indexed.other.kind} archive (its first entry is ${indexed.other.path}), not ${indexed.kind} archive.`,
          );
        }
        throw malformed("index-not-first", `The first entry must be ${indexed.path}.`);
      }
      if (!isIndex) {
        if (root !== undefined) {
          if (!path.startsWith(`${root.dir}/`)) throw malformed(root.outside, `The path ${JSON.stringify(path)} is not below ${root.dir}/.`);
          const excluded = root.excluded ? excludedSourceName(path) : undefined;
          if (excluded !== undefined) {
            throw malformed("path-excluded", `The path ${JSON.stringify(path)} lies in ${excluded}, which a source archive never holds.`);
          }
        }
        if (previous !== null && compareUtf8(previous, path) >= 0) {
          throw malformed("order-invalid", `The path ${JSON.stringify(path)} is not after ${JSON.stringify(previous)} in path order.`);
        }
        previous = path;
      }
      registry.add(path);

      if (header.type === "2") {
        if (header.size !== 0) throw malformed("link-has-content", "A link entry carries content.");
        const target = decodeText(rawLink, "link target");
        const violation = linkTargetViolation(target);
        if (violation !== null) throw malformed(violation, `The link ${JSON.stringify(path)} has a target that is refused (${violation}).`);
        const text = new TextEncoder().encode(target);
        unpacked += text.length;
        if (unpacked > bounds.maxUnpackedBytes) throw tooLarge("too-much-content", `The archive holds more than ${bounds.maxUnpackedBytes} bytes of content.`);
        linkTargets.add(path, target);
        const hasher = create();
        hasher.update(text);
        listing.add(path, "link", text.length, toHex(hasher.digest()));
        await sink.createLink!({ path, target });
        continue;
      }

      if (header.size > bounds.maxUnpackedBytes - unpacked) {
        throw tooLarge("too-much-content", `The archive holds more than ${bounds.maxUnpackedBytes} bytes of content.`);
      }
      if (isIndex) assertIndexSize(header.size, indexed!.path);
      unpacked += header.size;
      filePaths.add(path);
      const mode: ListingMode = header.executable ? "755" : "644";
      const hasher = create();
      const held: Uint8Array[] = [];
      if (!isIndex) {
        openWriter = await sink.openFile({ path, executable: header.executable, size: header.size });
      }
      let remaining = header.size;
      while (remaining > 0) {
        const piece = await cursor.take(remaining);
        if (piece === null) throw malformed("truncated", "The archive ends inside an entry.");
        remaining -= piece.length;
        hasher.update(piece);
        if (isIndex) held.push(piece.slice());
        else await openWriter!.write(piece);
      }
      if (openWriter !== null) {
        const writer: ArchiveFileWriter = openWriter;
        await writer.close();
        openWriter = null;
      }
      await skipPadding(header.size);
      const sha = toHex(hasher.digest());
      if (isIndex) {
        const bytes = new Uint8Array(header.size);
        let at = 0;
        for (const piece of held) {
          bytes.set(piece, at);
          at += piece.length;
        }
        const parsed = indexed!.parse(bytes);
        index = parsed.index;
        named = parsed.files;
        listing.hold(path, mode, header.size, sha);
      } else {
        listing.add(path, mode, header.size, sha);
      }
    }

    if (indexed !== undefined && index === undefined) throw malformed("index-missing", `The archive holds no ${indexed.path}.`);
    for (const file of named) {
      if (!filePaths.has(file)) throw malformed("index-invalid", indexed!.missing(file));
    }
    linkTargets.checkConfinement();
    return { digest: listing.finish(), index, entries, unpackedBytes: unpacked, compressedBytes: compressed };
  }

  async function skipPadding(size: number): Promise<void> {
    const pad = (BLOCK - (size % BLOCK)) % BLOCK;
    if (pad === 0) return;
    const bytes = await cursor.exact(pad);
    if (!isZeroBlock(bytes)) throw malformed("padding-invalid", "An entry's padding is not zero.");
  }
}

import {
  BLOB_STORE_ABI,
  type BlobAbsent,
  type BlobContent,
  type BlobFound,
  type BlobPreconditionFailed,
  type BlobPutOptions,
  type BlobStore,
  type BlobStored,
} from "@telorun/blob";
import type { Clock, Logger, ResourceContext, ResourceInstance } from "@telorun/sdk";
import { mkdir, open, type FileHandle } from "node:fs/promises";
import path from "node:path";
import { encodeHeader } from "./blob-file.js";
import { TRASH_DIRECTORY, blobPlace, contentFile, freshName, type BlobPlace } from "./blob-layout.js";
import { CommitInDoubt } from "./blob-states.js";
import { BlobVersions, type OpenBlob } from "./blob-versions.js";

interface StoreResource {
  metadata: { name: string; module?: string };
  root: string;
}

/** A file untouched for this long that nothing names belongs to a writer that is gone. */
const STALE_AFTER_MS = 24 * 60 * 60 * 1000;
/** The least time between two sweeps of one directory by one store. */
const SWEEP_INTERVAL_MS = 60 * 60 * 1000;
const READ_CHUNK_BYTES = 64 * 1024;

/**
 * BlobFs.Store — blobs as files under a root directory several processes may
 * share. A file is a header line, then the content (`blob-file.ts`); which file
 * is the blob is decided by the commit protocol of `blob-states.ts`.
 *
 * A put writes a file of its own, syncs it, and commits it as a new version, so a reader opens the old file or the new one, of concurrent puts to
 * one key each is whole, and a put whose source fails leaves nothing but the
 * previous blob. The source is never this store's to release: a put that fails
 * discards its file and throws.
 *
 * A get leaves nothing open. It reads the header and closes the file; the
 * content opens it again at its first pull and fails that pull when the blob
 * with the reported entity-tag is gone.
 *
 * Every method ignores the invocation context it is handed: nothing here is a
 * remote call to cancel.
 */
class FsBlobStore implements BlobStore, ResourceInstance {
  private readonly root: string;
  private readonly versions: BlobVersions;
  /** When each directory is due its next sweep; at once, to begin with. */
  private readonly sweepDue = new Map<string, number>();

  constructor(
    resource: StoreResource,
    private readonly clock: Clock,
    private readonly log: Logger,
  ) {
    this.root = path.resolve(resource.root);
    this.versions = new BlobVersions(this.root, clock, log);
  }

  abi(): string {
    return BLOB_STORE_ABI;
  }

  async put(
    key: string,
    content: AsyncIterable<Uint8Array>,
    options: BlobPutOptions,
  ): Promise<BlobStored | BlobPreconditionFailed> {
    const { contentType, ifMatch } = options;
    const place = blobPlace(this.root, key);
    // Decided by the commit; refused here first, a doomed upload is never written.
    if (ifMatch !== undefined && (await this.versions.current(place, key))?.etag !== ifMatch) {
      return { status: "preconditionFailed" };
    }
    const header = encodeHeader(key, contentType);
    await this.versions.prepareRoot();
    await mkdir(path.dirname(place.base), { recursive: true });
    const version = freshName();
    const file = contentFile(place, version);
    let cutoff: number;
    let stored: boolean;
    try {
      cutoff = (await write(file, header, content)) - STALE_AFTER_MS;
      stored = await this.versions.commit(place, key, version, ifMatch);
    } catch (err) {
      // Content that may be the blob stays; a sweep takes it when it is not.
      if (!(err instanceof CommitInDoubt)) await this.versions.discard(file);
      throw err;
    }
    if (!stored) {
      await this.versions.discard(file);
      return { status: "preconditionFailed" };
    }
    await this.sweep(place, cutoff);
    return { status: "stored", etag: `"${version}"` };
  }

  async get(key: string): Promise<BlobContent | BlobAbsent> {
    const place = blobPlace(this.root, key);
    const blob = await this.versions.current(place, key);
    if (!blob) return { status: "absent" };
    return {
      status: "found",
      ...blob,
      content: contentOf(() => this.openDescribed(place, key, blob.etag)),
    };
  }

  async head(key: string): Promise<BlobFound | BlobAbsent> {
    const blob = await this.versions.current(blobPlace(this.root, key), key);
    return blob ? { status: "found", ...blob } : { status: "absent" };
  }

  /** Opens the blob a get described, for its content's first pull. */
  private async openDescribed(place: BlobPlace, key: string, etag: string): Promise<OpenBlob> {
    const opened = await this.versions.openTagged(place, key, etag);
    if (opened) return opened;
    const now = await this.versions.current(place, key);
    throw new Error(
      now
        ? `BlobFs.Store: the blob under '${key}' was replaced before its content was first read — its entity-tag was ${etag} and is now ${now.etag}.`
        : `BlobFs.Store: the blob under '${key}' was deleted before its content was first read.`,
    );
  }

  async delete(key: string): Promise<void> {
    await this.versions.remove(blobPlace(this.root, key));
  }

  /** Removes what dead writers left behind, in the trash and in the first-level
   *  directory of the blob just written, so a put never walks the whole root.
   *  Runs after the commit: a failure here is logged, the blob is stored whatever
   *  becomes of it. */
  private async sweep(place: BlobPlace, cutoff: number): Promise<void> {
    const directory = path.dirname(path.dirname(place.base));
    if (this.isDue(TRASH_DIRECTORY)) {
      await this.swept(path.join(this.root, TRASH_DIRECTORY), this.versions.sweepTrash());
    }
    if (this.isDue(directory)) {
      await this.swept(directory, this.versions.sweepContent(directory, cutoff));
    }
  }

  private isDue(directory: string): boolean {
    const now = this.clock.monotonicNow();
    if (now < (this.sweepDue.get(directory) ?? -Infinity)) return false;
    this.sweepDue.set(directory, now + SWEEP_INTERVAL_MS);
    return true;
  }

  private async swept(directory: string, sweeping: Promise<void>): Promise<void> {
    try {
      await sweeping;
    } catch (err) {
      this.log.warn("Stale files not removed", { "file.path": directory }, { error: err });
    }
  }

  snapshot(): Record<string, unknown> {
    return {};
  }
}

/** Writes and flushes a blob file at `file`. Answers when the filesystem says
 *  it was last written. */
async function write(
  file: string,
  header: Uint8Array,
  content: AsyncIterable<Uint8Array>,
): Promise<number> {
  const handle = await open(file, "wx");
  try {
    await writeAll(handle, header);
    for await (const chunk of content) await writeAll(handle, chunk);
    await handle.sync();
    return (await handle.stat()).mtimeMs;
  } finally {
    await handle.close();
  }
}

async function writeAll(handle: FileHandle, chunk: Uint8Array): Promise<void> {
  let offset = 0;
  while (offset < chunk.byteLength) {
    const { bytesWritten } = await handle.write(chunk, offset, chunk.byteLength - offset);
    offset += bytesWritten;
  }
}

/**
 * A blob's content, read as it is pulled.
 *
 * Nothing is open until the first pull, which opens the file through `open`;
 * so content that is never pulled holds nothing, and a release before the first
 * pull has nothing to close. From the first pull the handle stays open across
 * the read, so a blob replaced or deleted meanwhile is still read whole.
 */
function contentOf(open: () => Promise<OpenBlob>): AsyncIterable<Uint8Array> {
  let reading: { handle: FileHandle; position: number; end: number } | undefined;
  let finished = false;
  const close = async () => {
    finished = true;
    const handle = reading?.handle;
    reading = undefined;
    await handle?.close();
  };
  const done: IteratorResult<Uint8Array> = { done: true, value: undefined };
  const iterator: AsyncIterator<Uint8Array> = {
    async next() {
      if (finished) return done;
      if (!reading) {
        let opened: OpenBlob;
        try {
          opened = await open();
        } catch (err) {
          finished = true;
          throw err;
        }
        const { handle, start, size } = opened;
        reading = { handle, position: start, end: start + size };
      }
      const wanted = Math.min(READ_CHUNK_BYTES, reading.end - reading.position);
      if (wanted === 0) {
        await close();
        return done;
      }
      let bytesRead: number;
      const buffer = Buffer.allocUnsafe(wanted);
      try {
        ({ bytesRead } = await reading.handle.read(buffer, 0, wanted, reading.position));
      } catch (err) {
        await close();
        throw err;
      }
      if (bytesRead === 0) {
        const short = reading.end - reading.position;
        await close();
        throw new Error(`BlobFs.Store: a blob file ended ${short} bytes before its recorded size.`);
      }
      reading.position += bytesRead;
      return { done: false, value: buffer.subarray(0, bytesRead) };
    },
    async return() {
      await close();
      return done;
    },
  };
  return { [Symbol.asyncIterator]: () => iterator };
}

export async function create(resource: StoreResource, ctx: ResourceContext): Promise<FsBlobStore> {
  return new FsBlobStore(resource, ctx.clock, ctx.log);
}

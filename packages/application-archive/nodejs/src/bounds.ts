export interface ArchiveBounds {
  /** Bytes of the gzip stream, counted as they arrive. */
  maxCompressedBytes: number;
  /** Bytes of file content (and link text), the sum of the entries' sizes. */
  maxUnpackedBytes: number;
  /** Files and links; the distinct directories they lie in are held to the same number. */
  maxEntries: number;
  /** Bytes of the links' paths and targets, which a reader holds until the end. */
  maxLinkBytes: number;
}

const MiB = 1024 * 1024;
const MAX_LINK_BYTES = 8 * MiB;

/** The bounds of an application archive. */
export const APPLICATION_BOUNDS: Readonly<ArchiveBounds> = {
  maxCompressedBytes: 100 * MiB,
  maxUnpackedBytes: 512 * MiB,
  maxEntries: 20_000,
  maxLinkBytes: MAX_LINK_BYTES,
};

/** The bounds of a closure tree (`links: true`). */
export const CLOSURE_BOUNDS: Readonly<ArchiveBounds> = {
  maxCompressedBytes: 2048 * MiB,
  maxUnpackedBytes: 4096 * MiB,
  maxEntries: 200_000,
  maxLinkBytes: MAX_LINK_BYTES,
};

export function boundsFor(links: boolean, given: Partial<ArchiveBounds> | undefined): ArchiveBounds {
  return { ...(links ? CLOSURE_BOUNDS : APPLICATION_BOUNDS), ...given };
}

export const APPLICATION_ARCHIVE_MEDIA_TYPE = "application/vnd.telo.application-archive.v1.tar+gzip";
export const CLOSURE_ARCHIVE_MEDIA_TYPE = "application/vnd.telo.closure.v1.tar+gzip";
export const SOURCE_ARCHIVE_MEDIA_TYPE = "application/vnd.telo.source-archive.v1.tar+gzip";

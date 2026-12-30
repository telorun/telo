import type { ManifestRead } from "@telorun/analyzer";

import { pinnedDigest } from "../manifest-sources/origin-digests.js";

/** The most text completed reads are kept for, in UTF-8 bytes. */
const KEPT_BYTES = 64 * 1024 * 1024;

interface SharedRead {
  readonly answer: Promise<ManifestRead>;
  /** Set once the read completed and is kept. */
  bytes?: number;
}

/**
 * One download per ref (`kernel/specs/runtime-seam.md` §7): a read of a ref that
 * is being read joins it, success and failure alike. A completed read is kept
 * only for a ref carrying a `#sha256-…` pin, whose text was verified against it;
 * a tag or a URL without one may name something else by the next ask, and a
 * failure is nobody's answer but the readers who joined it.
 */
export class SharedManifestReads {
  /** By ref as requested, least recently used first. */
  private readonly reads = new Map<string, SharedRead>();
  private kept = 0;

  read(ref: string, download: () => Promise<ManifestRead>): Promise<ManifestRead> {
    const known = this.reads.get(ref);
    if (known) {
      this.reads.delete(ref);
      this.reads.set(ref, known);
      return known.answer;
    }
    const read: SharedRead = { answer: (async () => download())() };
    this.reads.set(ref, read);
    // Attached before any reader's own handler, so none of them asks again while
    // an entry that is not kept still stands.
    read.answer.then(
      ({ text }) => {
        if (pinnedDigest(ref) === undefined) this.reads.delete(ref);
        else this.keep(read, Buffer.byteLength(text));
      },
      () => this.reads.delete(ref),
    );
    return read.answer;
  }

  private keep(read: SharedRead, bytes: number): void {
    read.bytes = bytes;
    this.kept += bytes;
    for (const [ref, oldest] of this.reads) {
      if (this.kept <= KEPT_BYTES) return;
      if (oldest.bytes === undefined) continue;
      this.reads.delete(ref);
      this.kept -= oldest.bytes;
    }
  }
}

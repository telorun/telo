/** How a fetched body is read: bounded, or abandoned unread. */

function iteratorOf(body: unknown): AsyncIterator<Uint8Array> | undefined {
  if (body !== null && typeof body === "object" && Symbol.asyncIterator in body) {
    return (body as AsyncIterable<Uint8Array>)[Symbol.asyncIterator]();
  }
  return undefined;
}

/**
 * Stops reading a streamed body: its connection is released once its next bytes
 * arrive. One chunk is pulled first, since ending an iterator nothing was pulled
 * from releases nothing and leaves a later reset unhandled, ending the process.
 * Not awaited, as those bytes may never come, and a failure to get them is
 * dropped: nobody wants this body.
 */
export function abandonBody(body: unknown): void {
  const iterator = iteratorOf(body);
  if (iterator) releaseUnread(iterator);
}

function releaseUnread(iterator: AsyncIterator<Uint8Array>): void {
  void iterator
    .next()
    .then(() => iterator.return?.())
    .catch(() => undefined);
}

/** The leading bytes of a body its type is read from; a file nobody reads is downloaded no further. */
export const FILE_WINDOW = 4096;

/** The leading bytes of a body, and whether the body ended within them. */
export interface LeadingBytes {
  readonly bytes: Uint8Array;
  readonly ended: boolean;
}

/** A body as far as a reader asked for it. */
export interface ReadBytes {
  readonly bytes: Uint8Array;
  /** False when the body goes on past what was read. */
  readonly whole: boolean;
}

/**
 * A response body read in steps — its first bytes, then as much as its reader
 * bounds — keeping what was read, so that a type is judged before a body is
 * downloaded. Whoever holds one reads it past its bound or abandons it.
 */
export class ResponseBody {
  private chunks: Uint8Array[] = [];
  private read = 0;
  private readonly iterator: AsyncIterator<Uint8Array> | undefined;
  /** The body's end was reached. */
  private ended = false;
  /** Reading was given up before the end. */
  private closed = false;
  /** The one chunk held is the whole body. */
  private joined = false;

  constructor(source: unknown) {
    if (source instanceof Uint8Array) this.hold(source);
    else if (typeof source === "string") this.hold(new TextEncoder().encode(source));
    else {
      this.iterator = iteratorOf(source);
      this.ended = this.iterator === undefined;
    }
  }

  /** At most the first `FILE_WINDOW` bytes. */
  async leading(): Promise<LeadingBytes> {
    await this.pull(FILE_WINDOW);
    // A body exactly the window long reads as not ended: its end was never pulled.
    return { bytes: this.taken(FILE_WINDOW), ended: this.ended && this.read <= FILE_WINDOW };
  }

  /** What has arrived of the first `FILE_WINDOW` bytes once anything has. */
  async first(): Promise<Uint8Array> {
    await this.pull(1);
    return this.taken(FILE_WINDOW);
  }

  /** At most the first `maxBytes`; past them the rest is abandoned. */
  async upTo(maxBytes: number): Promise<ReadBytes> {
    // One byte past the bound is what says the body goes on.
    await this.pull(maxBytes + 1);
    if (this.read > maxBytes && !this.ended) await this.close();
    const bytes = this.taken(maxBytes);
    const whole = this.ended && this.read <= maxBytes;
    // Kept once: a page is held whole for as long as it is worked.
    if (whole) {
      this.chunks = [bytes];
      this.joined = true;
    }
    return { bytes, whole };
  }

  /** Gives up on the rest, which nothing reads; what was read stays. */
  abandon(): void {
    if (this.ended || this.closed) return;
    this.closed = true;
    if (this.read === 0) releaseUnread(this.iterator!);
    else void this.iterator!.return?.().catch(() => undefined);
  }

  private hold(bytes: Uint8Array): void {
    this.chunks.push(bytes);
    this.read = bytes.byteLength;
    this.ended = true;
    this.joined = true;
  }

  private async pull(wanted: number): Promise<void> {
    while (this.read < wanted && !this.ended && !this.closed) {
      const step = await this.iterator!.next();
      if (step.done) {
        this.ended = true;
        return;
      }
      this.chunks.push(step.value);
      this.read += step.value.byteLength;
    }
  }

  private async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    await this.iterator?.return?.();
  }

  private taken(maxBytes: number): Uint8Array {
    if (this.joined && this.read <= maxBytes) return this.chunks[0]!;
    const bytes = new Uint8Array(Math.min(this.read, maxBytes));
    let offset = 0;
    for (const chunk of this.chunks) {
      if (offset === bytes.byteLength) break;
      const part = chunk.subarray(0, bytes.byteLength - offset);
      bytes.set(part, offset);
      offset += part.byteLength;
    }
    return bytes;
  }
}

/** The file name a `Content-Disposition` gives (`filename*` before `filename`), cut at 500 characters; null when none. */
export function fileNameOf(disposition: string | undefined): string | null {
  if (disposition === undefined) return null;
  const extended = /filename\*\s*=\s*([^']*)'[^']*'([^;]+)/i.exec(disposition);
  if (extended) {
    try {
      return Array.from(decodeURIComponent(extended[2]!.trim())).slice(0, 500).join("");
    } catch {
      // A malformed escape is no name; the plain parameter is read instead.
    }
  }
  const plain = /filename\s*=\s*(?:"((?:[^"\\]|\\.)*)"|([^;]+))/i.exec(disposition);
  if (!plain) return null;
  const name = (plain[1] !== undefined ? plain[1].replace(/\\(.)/g, "$1") : plain[2]!.trim());
  return name === "" ? null : Array.from(name).slice(0, 500).join("");
}

/** A Content-Type's media type, lower-cased and without parameters. */
export function mediaTypeOf(contentType: string | undefined): string {
  return (contentType ?? "application/octet-stream").split(";")[0]!.trim().toLowerCase();
}

/** A Content-Type's `charset` parameter, when it names an encoding this runtime decodes. */
export function charsetOf(contentType: string | undefined): string | undefined {
  const match = /;\s*charset\s*=\s*"?([^";\s]+)"?/i.exec(contentType ?? "");
  if (!match) return undefined;
  const label = match[1]!.toLowerCase();
  try {
    new TextDecoder(label);
    return label;
  } catch {
    // The decoder refusing the label is the answer: the page is sniffed instead.
    return undefined;
  }
}

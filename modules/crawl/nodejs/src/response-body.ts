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
  void iterator
    ?.next()
    .then(() => iterator.return?.())
    .catch(() => undefined);
}

/** The body's bytes, or undefined once it passes `maxBytes` — reading stops there. */
export async function readBody(body: unknown, maxBytes: number): Promise<Uint8Array | undefined> {
  if (body instanceof Uint8Array) return body.byteLength > maxBytes ? undefined : body;
  if (typeof body === "string") {
    const bytes = new TextEncoder().encode(body);
    return bytes.byteLength > maxBytes ? undefined : bytes;
  }
  const iterator = iteratorOf(body);
  if (!iterator) return new Uint8Array();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const step = await iterator.next();
    if (step.done) break;
    total += step.value.byteLength;
    if (total > maxBytes) {
      await iterator.return?.();
      return undefined;
    }
    chunks.push(step.value);
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}

/** The leading bytes of a file that are read to identify it; the rest is never downloaded. */
export const FILE_WINDOW = 4096;

/** The leading bytes of a body, and whether the body ended within them. */
export interface LeadingBytes {
  readonly bytes: Uint8Array;
  readonly ended: boolean;
}

/** Reads at most `maxBytes` of a body and abandons the rest unread. */
export async function readLeading(body: unknown, maxBytes: number): Promise<LeadingBytes> {
  if (body instanceof Uint8Array || typeof body === "string") {
    const bytes = typeof body === "string" ? new TextEncoder().encode(body) : body;
    return { bytes: bytes.subarray(0, maxBytes), ended: bytes.byteLength <= maxBytes };
  }
  const iterator = iteratorOf(body);
  if (!iterator) return { bytes: new Uint8Array(), ended: true };
  const chunks: Uint8Array[] = [];
  let total = 0;
  let ended = false;
  while (total < maxBytes) {
    const step = await iterator.next();
    if (step.done) {
      ended = true;
      break;
    }
    chunks.push(step.value);
    total += step.value.byteLength;
  }
  if (!ended) await iterator.return?.();
  const bytes = new Uint8Array(Math.min(total, maxBytes));
  let offset = 0;
  for (const chunk of chunks) {
    const part = chunk.subarray(0, bytes.byteLength - offset);
    bytes.set(part, offset);
    offset += part.byteLength;
  }
  // A body exactly `maxBytes` long reads as not ended: its end was never pulled.
  return { bytes, ended: ended && total <= maxBytes };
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

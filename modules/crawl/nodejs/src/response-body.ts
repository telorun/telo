/** How a fetched body is read: bounded, or abandoned unread. */

function iteratorOf(body: unknown): AsyncIterator<Uint8Array> | undefined {
  if (body !== null && typeof body === "object" && Symbol.asyncIterator in body) {
    return (body as AsyncIterable<Uint8Array>)[Symbol.asyncIterator]();
  }
  return undefined;
}

/** Stops reading a streamed body, so its connection is released at once. */
export async function abandonBody(body: unknown): Promise<void> {
  await iteratorOf(body)?.return?.();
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

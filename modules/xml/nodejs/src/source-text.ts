import { xmlError, ERR_XML_MALFORMED, ERR_XML_TOO_LARGE } from "./xml-error.js";

/** Characters handed to the parser at once, so a document held whole is still read in bounded steps. */
const SLICE = 65536;
const SNIFF_BYTES = 256;

export type XmlContent = string | Uint8Array | AsyncIterable<unknown>;

/**
 * The decoder for a document's bytes: a byte-order mark, else the charset declared
 * for the content, else the prolog's `encoding`, else UTF-8 (RFC 7303).
 */
function decoderFor(head: Uint8Array, charset?: string): TextDecoder {
  let label = "utf-8";
  if (head[0] === 0xfe && head[1] === 0xff) label = "utf-16be";
  else if (head[0] === 0xff && head[1] === 0xfe) label = "utf-16le";
  else if (head[0] === 0xef && head[1] === 0xbb && head[2] === 0xbf) label = "utf-8";
  else if (charset !== undefined) label = charset;
  else if (head[0] === 0x00 && head[1] === 0x3c) label = "utf-16be";
  else if (head[0] === 0x3c && head[1] === 0x00) label = "utf-16le";
  else {
    const prolog = /^<\?xml[^>]*?encoding\s*=\s*["']([A-Za-z][\w.-]*)["']/.exec(
      new TextDecoder("latin1").decode(head.subarray(0, SNIFF_BYTES)),
    );
    if (prolog) label = prolog[1]!;
  }
  try {
    return new TextDecoder(label, { fatal: true });
  } catch {
    throw xmlError(ERR_XML_MALFORMED, `The document declares the encoding '${label}', which is not supported.`, { encoding: label });
  }
}

function tooLarge(maxBytes: number): Error {
  return xmlError(ERR_XML_TOO_LARGE, `The document is larger than maxBytes (${maxBytes}).`, { maxBytes });
}

function* slices(text: string): Generator<string> {
  for (let at = 0; at < text.length; at += SLICE) yield text.slice(at, at + SLICE);
}

function isChunkSource(value: unknown): value is AsyncIterable<unknown> {
  return typeof value === "object" && value !== null && typeof (value as AsyncIterable<unknown>)[Symbol.asyncIterator] === "function";
}

function bytesOf(chunk: unknown): Uint8Array {
  if (chunk instanceof Uint8Array) return chunk;
  throw xmlError("ERR_INPUT_INVALID", "`content` is a stream whose chunk is not bytes.");
}

/**
 * The document's text in bounded slices, refusing past `maxBytes` (bytes read, for
 * a string its UTF-8 size). `charset` is the one declared for bytes held whole.
 */
export async function* textSlices(
  content: unknown,
  maxBytes: number | undefined,
  charset?: string,
): AsyncGenerator<string> {
  if (typeof content === "string") {
    if (maxBytes !== undefined && Buffer.byteLength(content, "utf8") > maxBytes) throw tooLarge(maxBytes);
    yield* slices(content);
    return;
  }
  let total = 0;
  const count = (chunk: Uint8Array) => {
    total += chunk.byteLength;
    if (maxBytes !== undefined && total > maxBytes) throw tooLarge(maxBytes);
  };
  const decode = (decoder: TextDecoder, chunk: Uint8Array, last: boolean): string => {
    try {
      return decoder.decode(chunk, { stream: !last });
    } catch {
      throw xmlError(ERR_XML_MALFORMED, "The document holds bytes its encoding does not allow.");
    }
  };
  if (content instanceof Uint8Array) {
    count(content);
    yield* slices(decode(decoderFor(content, charset), content, true));
    return;
  }
  if (!isChunkSource(content)) {
    throw xmlError("ERR_INPUT_INVALID", "`content` must be text, bytes or a stream of bytes.");
  }
  let decoder: TextDecoder | undefined;
  let head: Uint8Array[] = [];
  let headSize = 0;
  for await (const raw of content) {
    const chunk = bytesOf(raw);
    count(chunk);
    if (decoder === undefined) {
      head.push(chunk);
      headSize += chunk.byteLength;
      if (headSize < SNIFF_BYTES) continue;
      const first = Buffer.concat(head);
      head = [];
      decoder = decoderFor(first);
      yield* slices(decode(decoder, first, false));
      continue;
    }
    yield* slices(decode(decoder, chunk, false));
  }
  if (decoder === undefined) {
    const first = Buffer.concat(head);
    yield* slices(decode(decoderFor(first), first, true));
  } else {
    yield* slices(decode(decoder, new Uint8Array(0), true));
  }
}

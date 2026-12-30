/**
 * A JSON document read without losing a digit: every number keeps its source
 * text, so what a field converts is what the document wrote.
 */
import { malformed } from "./json-error.js";

export class JsonNumber {
  constructor(readonly literal: string) {}
}

export type JsonValue = null | boolean | string | JsonNumber | JsonValue[] | { [member: string]: JsonValue };

/** The text of bytes: a byte-order mark's encoding, else the declared charset, else UTF-8. */
function decode(bytes: Uint8Array, charset: string | undefined): string {
  let label = charset ?? "utf-8";
  if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) label = "utf-8";
  else if (bytes[0] === 0xfe && bytes[1] === 0xff) label = "utf-16be";
  else if (bytes[0] === 0xff && bytes[1] === 0xfe) label = "utf-16le";
  let decoder: TextDecoder;
  try {
    decoder = new TextDecoder(label, { fatal: true });
  } catch (error) {
    if (!(error instanceof RangeError)) throw error;
    throw malformed(`The document declares the encoding '${label}', which is not supported.`);
  }
  try {
    return decoder.decode(bytes);
  } catch (error) {
    if (!(error instanceof TypeError)) throw error;
    throw malformed(`The document holds bytes its encoding '${label}' does not allow.`);
  }
}

// `context.source`, the text a primitive was written as, is not yet in the
// TypeScript library's `JSON.parse` declaration.
type SourceReviver = (key: string, value: unknown, context: { source: string }) => unknown;

export function readJsonDocument(content: string | Uint8Array, charset?: string): JsonValue {
  const text = typeof content === "string" ? content.replace(/^\uFEFF/, "") : decode(content, charset);
  const keepSource: SourceReviver = (_key, value, context) =>
    typeof value === "number" ? new JsonNumber(context.source) : value;
  try {
    return JSON.parse(text, keepSource as (key: string, value: unknown) => unknown) as JsonValue;
  } catch (error) {
    if (error instanceof SyntaxError) throw malformed(`The document is not JSON: ${error.message}`);
    // The parser walks a document recursively, so one nested past the stack cannot be read.
    if (error instanceof RangeError) throw malformed(`The document is nested too deeply to read.`);
    throw error;
  }
}

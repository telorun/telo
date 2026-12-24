import type { Readable } from "node:stream";
import { StringDecoder } from "node:string_decoder";
import type { SecretRedaction } from "./secret-redaction.js";

/** A line is handed on in pieces of this length, so a program writing no line break holds no memory. */
const LONGEST_PIECE = 64 * 1024;

/** Reads a program's output stream by the line, redacted, until it ends. */
export function readLines(stream: Readable, redaction: SecretRedaction, line: (text: string) => void): void {
  const decoder = new StringDecoder("utf8");
  let pending = "";
  const emit = (text: string) => line(redaction.apply(text));

  const read = (text: string) => {
    pending += text;
    const lines = pending.split("\n");
    pending = lines.pop()!;
    for (const complete of lines) emit(complete.endsWith("\r") ? complete.slice(0, -1) : complete);
    if (pending.length < LONGEST_PIECE + redaction.longest) return;
    // Redacted before it is cut, and cut before what may be the beginning of a value.
    const redacted = redaction.apply(pending);
    const cut = Math.max(redacted.length - redaction.longest, 0);
    pending = redacted.slice(cut);
    if (cut > 0) line(redacted.slice(0, cut));
  };

  let ended = false;
  const end = () => {
    if (ended) return;
    ended = true;
    read(decoder.end());
    if (pending !== "") emit(pending);
  };
  stream.on("data", (chunk: Buffer) => read(decoder.write(chunk)));
  stream.once("end", end);
  // A stream destroyed while something still held it has no end.
  stream.once("close", end);
}

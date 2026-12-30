/** Bytes into manifest text, for every source. A manifest is UTF-8 text holding
 *  no character below U+0020 but tab, line feed and carriage return. Browser-safe. */

import { ManifestSourceFailure, type ManifestTextProblem } from "./source-failure.js";

/** `ignoreBOM` KEEPS a leading byte order mark, so text and bytes convert back
 *  exactly and a copy of a pinned module still matches its pin. */
const UTF8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

const CONTROL = /[\u0000-\u0008\u000B\u000C\u000E-\u001F]/;

/** The exact decoding of `bytes`, or the `unreadable` source failure saying why
 *  they are no manifest text. `location` is the source's canonical URL. */
export function manifestTextOf(bytes: Uint8Array, location: string): string {
  const refusal = (textProblem: ManifestTextProblem) =>
    new ManifestSourceFailure("unreadable", location, { textProblem });
  if ((bytes[0] === 0xff && bytes[1] === 0xfe) || (bytes[0] === 0xfe && bytes[1] === 0xff)) {
    throw refusal({ problem: "utf-16" });
  }
  let text: string;
  try {
    text = UTF8.decode(bytes);
  } catch (error) {
    const end = illFormedAt(bytes);
    if (end === undefined) throw error;
    const valid = UTF8.decode(bytes.subarray(0, end));
    throw refusal(
      controlProblem(valid) ?? { problem: "invalid-utf-8", value: bytes[end], ...positionAt(valid, valid.length) },
    );
  }
  const problem = controlProblem(text);
  if (problem) throw refusal(problem);
  return text;
}

function controlProblem(text: string): ManifestTextProblem | undefined {
  const found = CONTROL.exec(text);
  return found
    ? { problem: "control-character", value: found[0].charCodeAt(0), ...positionAt(text, found.index) }
    : undefined;
}

function positionAt(text: string, index: number): { line: number; column: number } {
  let line = 1;
  let start = text.charCodeAt(0) === 0xfeff ? 1 : 0;
  for (let at = text.indexOf("\n"); at !== -1 && at < index; at = text.indexOf("\n", at + 1)) {
    line++;
    start = at + 1;
  }
  return { line, column: index - start + 1 };
}

/** Where the first ill-formed UTF-8 sequence starts (Rust's `valid_up_to`), by
 *  the well-formed byte ranges of the Unicode standard, table 3-7. */
function illFormedAt(bytes: Uint8Array): number | undefined {
  let at = 0;
  while (at < bytes.length) {
    const lead = bytes[at]!;
    if (lead < 0x80) {
      at++;
      continue;
    }
    if (lead < 0xc2 || lead > 0xf4) return at;
    const length = lead < 0xe0 ? 2 : lead < 0xf0 ? 3 : 4;
    const low = lead === 0xe0 ? 0xa0 : lead === 0xf0 ? 0x90 : 0x80;
    const high = lead === 0xed ? 0x9f : lead === 0xf4 ? 0x8f : 0xbf;
    for (let i = 1; i < length; i++) {
      const next = bytes[at + i];
      if (next === undefined || next < (i === 1 ? low : 0x80) || next > (i === 1 ? high : 0xbf)) return at;
    }
    at += length;
  }
  return undefined;
}

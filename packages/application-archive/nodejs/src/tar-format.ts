import { malformed } from "./errors.js";

export const BLOCK = 512;
/** The largest size a ustar header's eleven octal digits hold. */
export const MAX_ENTRY_BYTES = 8 ** 11 - 1;
/** A pax record block (the only extended header read) is never larger than this. */
export const MAX_PAX_BYTES = 8192;

export type TarType = "0" | "2" | "x";

export interface TarHeader {
  type: string;
  /** `prefix/name` as bytes, before any pax `path`. */
  path: Uint8Array;
  linkname: Uint8Array;
  size: number;
  /** The owner execute bit. */
  executable: boolean;
}

const OFFSET = { name: 0, mode: 100, uid: 108, gid: 116, size: 124, mtime: 136, chksum: 148, type: 156, link: 157, magic: 257, version: 263, uname: 265, gname: 297, devmajor: 329, devminor: 337, prefix: 345 } as const;

function writeOctal(block: Uint8Array, at: number, width: number, value: number): void {
  const digits = value.toString(8).padStart(width - 1, "0");
  for (let i = 0; i < width - 1; i++) block[at + i] = digits.charCodeAt(i);
  block[at + width - 1] = 0;
}

function writeBytes(block: Uint8Array, at: number, bytes: Uint8Array): void {
  block.set(bytes, at);
}

/** Splits a path across ustar's `prefix` and `name`, or `null` when ustar cannot hold it. */
export function splitUstarName(path: Uint8Array): { name: Uint8Array; prefix: Uint8Array } | null {
  if (path.length <= 100) return { name: path, prefix: new Uint8Array(0) };
  for (let i = 0; i < path.length; i++) {
    if (path[i] !== 0x2f) continue;
    const name = path.subarray(i + 1);
    const prefix = path.subarray(0, i);
    if (name.length <= 100 && prefix.length <= 155) return { name, prefix };
  }
  return null;
}

export function encodeHeader(input: { name: Uint8Array; prefix?: Uint8Array; type: TarType; size: number; executable: boolean; linkname?: Uint8Array }): Uint8Array {
  const block = new Uint8Array(BLOCK);
  writeBytes(block, OFFSET.name, input.name);
  writeOctal(block, OFFSET.mode, 8, input.executable ? 0o755 : 0o644);
  writeOctal(block, OFFSET.uid, 8, 0);
  writeOctal(block, OFFSET.gid, 8, 0);
  writeOctal(block, OFFSET.size, 12, input.size);
  writeOctal(block, OFFSET.mtime, 12, 0);
  block.fill(0x20, OFFSET.chksum, OFFSET.chksum + 8);
  block[OFFSET.type] = input.type.charCodeAt(0);
  if (input.linkname) writeBytes(block, OFFSET.link, input.linkname);
  writeBytes(block, OFFSET.magic, new TextEncoder().encode("ustar\0"));
  block[OFFSET.version] = 0x30;
  block[OFFSET.version + 1] = 0x30;
  writeOctal(block, OFFSET.devmajor, 8, 0);
  writeOctal(block, OFFSET.devminor, 8, 0);
  if (input.prefix) writeBytes(block, OFFSET.prefix, input.prefix);
  let sum = 0;
  for (const byte of block) sum += byte;
  const digits = sum.toString(8).padStart(6, "0");
  for (let i = 0; i < 6; i++) block[OFFSET.chksum + i] = digits.charCodeAt(i);
  block[OFFSET.chksum + 6] = 0;
  block[OFFSET.chksum + 7] = 0x20;
  return block;
}

export function isZeroBlock(block: Uint8Array): boolean {
  for (const byte of block) if (byte !== 0) return false;
  return true;
}

function readOctal(block: Uint8Array, at: number, width: number, field: string): number {
  if (block[at] & 0x80) throw malformed("tar-header-invalid", `The ${field} field is not octal.`);
  let end = at + width;
  while (end > at && (block[end - 1] === 0 || block[end - 1] === 0x20)) end--;
  let start = at;
  while (start < end && block[start] === 0x20) start++;
  if (start === end) throw malformed("tar-header-invalid", `The ${field} field is empty.`);
  let value = 0;
  for (let i = start; i < end; i++) {
    const digit = block[i] - 0x30;
    if (digit < 0 || digit > 7) throw malformed("tar-header-invalid", `The ${field} field is not octal.`);
    value = value * 8 + digit;
  }
  return value;
}

function cString(block: Uint8Array, at: number, width: number): Uint8Array {
  let end = at;
  while (end < at + width && block[end] !== 0) end++;
  return block.slice(at, end);
}

/** Reads one header block, refusing what is not a well-formed ustar header. */
export function decodeHeader(block: Uint8Array): TarHeader {
  const magic = new TextDecoder("latin1").decode(block.subarray(OFFSET.magic, OFFSET.magic + 8));
  if (magic !== "ustar\u000000") throw malformed("tar-header-invalid", "A header is not ustar.");
  const stored = readOctal(block, OFFSET.chksum, 8, "checksum");
  let sum = 0;
  for (let i = 0; i < BLOCK; i++) sum += i >= OFFSET.chksum && i < OFFSET.chksum + 8 ? 0x20 : block[i];
  if (sum !== stored) throw malformed("tar-checksum-invalid", "A header's checksum does not match.");
  const mode = readOctal(block, OFFSET.mode, 8, "mode");
  readOctal(block, OFFSET.uid, 8, "uid");
  readOctal(block, OFFSET.gid, 8, "gid");
  readOctal(block, OFFSET.mtime, 12, "mtime");
  const size = readOctal(block, OFFSET.size, 12, "size");
  const name = cString(block, OFFSET.name, 100);
  const prefix = cString(block, OFFSET.prefix, 155);
  let path = name;
  if (prefix.length > 0) {
    path = new Uint8Array(prefix.length + 1 + name.length);
    path.set(prefix, 0);
    path[prefix.length] = 0x2f;
    path.set(name, prefix.length + 1);
  }
  return {
    type: String.fromCharCode(block[OFFSET.type]),
    path,
    linkname: cString(block, OFFSET.link, 100),
    size,
    executable: (mode & 0o100) !== 0,
  };
}

/** One pax record: `<length> <key>=<value>\n`, the length counting itself. */
export function encodePaxRecord(key: string, value: Uint8Array): Uint8Array {
  const body = new Uint8Array([...new TextEncoder().encode(` ${key}=`), ...value, 0x0a]);
  let length = body.length + 1;
  while (String(length).length + body.length !== length) length = String(length).length + body.length;
  return new Uint8Array([...new TextEncoder().encode(String(length)), ...body]);
}

/** The records of a pax block, each key once; `allowed` names the keys read, any other refuses. */
export function decodePax(data: Uint8Array, allowed: readonly string[]): Map<string, Uint8Array> {
  const records = new Map<string, Uint8Array>();
  let at = 0;
  while (at < data.length) {
    let space = at;
    while (space < data.length && data[space] !== 0x20) space++;
    const digits = new TextDecoder("latin1").decode(data.subarray(at, space));
    if (!/^[1-9][0-9]{0,5}$/.test(digits)) throw malformed("pax-invalid", "A pax record has no valid length.");
    const length = Number(digits);
    const end = at + length;
    if (end > data.length || data[end - 1] !== 0x0a || space + 1 >= end) throw malformed("pax-invalid", "A pax record's length is wrong.");
    const record = data.subarray(space + 1, end - 1);
    const equals = record.indexOf(0x3d);
    if (equals <= 0) throw malformed("pax-invalid", "A pax record has no key.");
    const key = new TextDecoder("latin1").decode(record.subarray(0, equals));
    if (!allowed.includes(key)) throw malformed("pax-key-refused", `The pax key ${JSON.stringify(key)} is not read.`);
    if (records.has(key)) throw malformed("pax-invalid", `The pax key ${JSON.stringify(key)} appears twice.`);
    records.set(key, record.slice(equals + 1));
    at = end;
  }
  return records;
}

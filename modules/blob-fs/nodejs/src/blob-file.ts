import { createHash } from "node:crypto";
import type { FileHandle } from "node:fs/promises";

/** The longest a header line may be, its newline included. */
export const HEADER_LIMIT = 4096;

const HEADER_VERSION = 1;
const NEWLINE = 0x0a;

/** The header line a blob file starts with: one line of JSON, then the content. */
export function encodeHeader(key: string, contentType: string): Buffer {
  const header = Buffer.from(
    `${JSON.stringify({ v: HEADER_VERSION, key, contentType })}\n`,
    "utf8",
  );
  if (header.byteLength > HEADER_LIMIT) {
    throw new Error(
      `BlobFs.Store: the header for '${key}' is ${header.byteLength} bytes, over the ${HEADER_LIMIT} a blob file holds.`,
    );
  }
  return header;
}

export interface BlobHeader {
  contentType: string;
  /** The header line as stored, newline included; the content starts after it. */
  line: Buffer;
}

/** What stands where a blob file should has no header to read. */
export class NotABlobFile extends Error {}

/** Reads the header of the open blob file at `file`, stored for `key`, or for
 *  whatever key it names when none is given. */
export async function readHeader(
  handle: FileHandle,
  file: string,
  key: string | undefined,
): Promise<BlobHeader> {
  const buffer = Buffer.alloc(HEADER_LIMIT);
  let filled = 0;
  let end = -1;
  while (end === -1 && filled < HEADER_LIMIT) {
    const { bytesRead } = await handle.read(buffer, filled, HEADER_LIMIT - filled, filled);
    if (bytesRead === 0) break;
    end = buffer.subarray(filled, filled + bytesRead).indexOf(NEWLINE);
    if (end !== -1) end += filled;
    filled += bytesRead;
  }
  if (end === -1) {
    throw new NotABlobFile(
      `BlobFs.Store: '${file}' is not a blob file — no header line within its first ${HEADER_LIMIT} bytes.`,
    );
  }
  let header: unknown;
  try {
    header = JSON.parse(buffer.subarray(0, end).toString("utf8"));
  } catch (err) {
    throw new NotABlobFile(`BlobFs.Store: '${file}' is not a blob file — its header line is not JSON.`, {
      cause: err,
    });
  }
  const { v, key: stored, contentType } = (header ?? {}) as Record<string, unknown>;
  if (v !== HEADER_VERSION || typeof stored !== "string" || typeof contentType !== "string") {
    throw new Error(
      `BlobFs.Store: '${file}' has a header this version does not read (expected v ${HEADER_VERSION} with 'key' and 'contentType').`,
    );
  }
  if (key !== undefined && stored !== key) {
    throw new Error(
      `BlobFs.Store: '${file}' holds the blob '${stored}', not the requested '${key}'.`,
    );
  }
  return { contentType, line: buffer.subarray(0, end + 1) };
}

/** The entity-tag, unquoted, of a blob stored in a file no version names: 32 hex
 *  digits of the SHA-256 of its header line followed by its content length in
 *  decimal. No content is read, and every mount of the file answers the same. */
export function unversionedTag(header: BlobHeader, size: number): string {
  const digest = createHash("sha256").update(header.line).update(String(size)).digest("hex");
  return `v1-${digest.slice(0, 32)}`;
}

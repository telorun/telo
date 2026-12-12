import { createHash } from "crypto";

/** The longest segment written as itself; a longer one is shortened. */
const MAX_SEGMENT_BYTES = 128;
/** How much of a shortened segment is kept before its hash. */
const KEPT_PREFIX_BYTES = 64;
/** The longest final `.<ext>` a shortened segment keeps. */
const MAX_KEPT_EXTENSION_BYTES = 16;

const UNRESERVED = /^[a-z0-9._-]$/;
const DIGEST_FOLDER = /^sha256-[0-9a-f]{64}$/;
const DEVICE_NAME = /^(?:con|prn|aux|nul|com[0-9]|lpt[0-9])$/;

const escapeByte = (byte: number): string => `%${byte.toString(16).toUpperCase().padStart(2, "0")}`;

/**
 * One directory or file name taken from a ref — a host, an OCI repository
 * component, a tag, a URL path segment or its file name — as the manifest cache
 * writes it, on every OS (`kernel/specs/runtime-seam.md` §9). Every byte outside
 * `a-z 0-9 - . _` becomes `%XX`, trailing dots `%2E`, an empty segment `%`; a
 * result starting with `.`, spelled `sha256-<64 hex>` or naming a Windows device
 * has its first character escaped; one longer than 128 bytes keeps its first 64,
 * `~`, 32 hex of SHA-256 over the segment and its short extension. So no such
 * segment is `.`, `..`, a name the layout owns, or one a filesystem refuses.
 */
export function encodeCachePathSegment(segment: string): string {
  const bytes = Buffer.from(segment, "utf8");
  let result = "";
  for (const byte of bytes) {
    const char = String.fromCharCode(byte);
    result += byte < 0x80 && UNRESERVED.test(char) ? char : escapeByte(byte);
  }
  let trailing = 0;
  while (result[result.length - 1 - trailing] === ".") trailing += 1;
  if (trailing > 0) result = result.slice(0, result.length - trailing) + "%2E".repeat(trailing);
  if (result === "") return "%";
  if (result.startsWith(".") || DIGEST_FOLDER.test(result) || DEVICE_NAME.test(result.split(".")[0]!)) {
    result = escapeByte(result.charCodeAt(0)) + result.slice(1);
  }
  if (result.length <= MAX_SEGMENT_BYTES) return result;
  let cut = KEPT_PREFIX_BYTES;
  if (result[cut - 2] === "%") cut -= 2;
  else if (result[cut - 1] === "%") cut -= 1;
  const hash = createHash("sha256").update(bytes).digest("hex").slice(0, 32);
  const dot = result.lastIndexOf(".");
  const extension = dot >= 0 && result.length - dot <= MAX_KEPT_EXTENSION_BYTES ? result.slice(dot) : "";
  return `${result.slice(0, cut)}~${hash}${extension}`;
}

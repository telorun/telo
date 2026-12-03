import { ArchiveBounds } from "./bounds.js";
import { malformed, tooLarge } from "./errors.js";

const encoder = new TextEncoder();

export const MAX_PATH_BYTES = 1024;
export const MAX_SEGMENT_BYTES = 255;

export function utf8(text: string): Uint8Array {
  return encoder.encode(text);
}

/** Orders by UTF-8 bytes, the order the digest listing and the tar both follow. */
export function compareUtf8(a: string, b: string): number {
  const x = utf8(a);
  const y = utf8(b);
  const n = Math.min(x.length, y.length);
  for (let i = 0; i < n; i++) if (x[i] !== y[i]) return x[i] - y[i];
  return x.length - y.length;
}

function hasControl(text: string): boolean {
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (c < 0x20 || (c >= 0x7f && c <= 0x9f)) return true;
  }
  return false;
}

export function hasLoneSurrogate(text: string): boolean {
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (c >= 0xd800 && c <= 0xdbff) {
      const next = text.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) i++;
      else return true;
    } else if (c >= 0xdc00 && c <= 0xdfff) return true;
  }
  return false;
}

/** The rule an archive path breaks, as a stable word, or `null` when it is valid. */
export function pathViolation(path: string): string | null {
  if (path.length === 0) return "path-empty";
  if (path.startsWith("/")) return "path-absolute";
  if (path.includes("\\")) return "path-backslash";
  if (hasControl(path)) return "path-control-character";
  if (hasLoneSurrogate(path)) return "path-not-unicode";
  if (path.normalize("NFC") !== path) return "path-not-nfc";
  if (utf8(path).length > MAX_PATH_BYTES) return "path-too-long";
  for (const segment of path.split("/")) {
    if (segment === "") return "path-empty-segment";
    if (segment === ".") return "path-dot-segment";
    if (segment === "..") return "path-dotdot-segment";
    if (utf8(segment).length > MAX_SEGMENT_BYTES) return "path-segment-too-long";
  }
  return null;
}

export function assertPath(path: string): void {
  const reason = pathViolation(path);
  if (reason !== null) throw malformed(reason, `The path ${JSON.stringify(path)} is refused (${reason}).`);
}

/** The rule a link target breaks, or `null`. A target is relative text that may climb with `..`. */
export function linkTargetViolation(target: string): string | null {
  if (target.length === 0) return "link-target-empty";
  if (target.startsWith("/")) return "link-target-absolute";
  if (target.includes("\\")) return "link-target-backslash";
  if (hasControl(target)) return "link-target-control-character";
  if (hasLoneSurrogate(target)) return "link-target-not-unicode";
  if (utf8(target).length > MAX_PATH_BYTES) return "link-target-too-long";
  for (const segment of target.split("/")) {
    if (segment === "") return "link-target-empty-segment";
    if (segment === ".") return "link-target-dot-segment";
  }
  return null;
}

/** Equal after NFC and case folding: two paths with one fold cannot share a case-insensitive filesystem. */
export function foldPath(path: string): string {
  return path.toUpperCase().toLowerCase().normalize("NFC");
}

/**
 * What the tree built so far holds, so a new path can be refused when it equals an earlier one after
 * folding, sits below a file, or is a directory of a file. The distinct directories are held to the
 * entry bound, so what it holds is bounded whatever the paths' depth.
 */
export class PathRegistry {
  private readonly files = new Set<string>();
  private readonly directories = new Set<string>();
  private readonly exact = new Set<string>();

  constructor(private readonly bounds: ArchiveBounds) {}

  add(path: string): void {
    if (this.exact.has(path)) throw malformed("path-duplicate", `The path ${JSON.stringify(path)} appears twice.`);
    const folded = foldPath(path);
    if (this.directories.has(folded)) {
      throw malformed("path-file-and-directory", `The path ${JSON.stringify(path)} is also a directory of another path.`);
    }
    if (this.files.has(folded)) {
      throw malformed(
        "path-collision",
        `The path ${JSON.stringify(path)} equals another after Unicode normalization and case folding.`,
      );
    }
    const parts = folded.split("/");
    for (let i = 1; i < parts.length; i++) {
      if (this.files.has(parts.slice(0, i).join("/"))) {
        throw malformed("path-file-and-directory", `The path ${JSON.stringify(path)} lies below a file.`);
      }
    }
    for (let i = 1; i < parts.length; i++) {
      this.directories.add(parts.slice(0, i).join("/"));
      if (this.directories.size > this.bounds.maxEntries) {
        throw tooLarge("too-many-entries", `The archive holds more than ${this.bounds.maxEntries} directories.`);
      }
    }
    this.exact.add(path);
    this.files.add(folded);
  }
}

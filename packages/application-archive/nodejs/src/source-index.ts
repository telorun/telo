import { malformed } from "./errors.js";
import { holdsLoneSurrogateEscape } from "./index-file.js";
import { hasLoneSurrogate, pathViolation, utf8 } from "./paths.js";

/** The path of the index, the first entry of a source archive. */
export const SOURCE_INDEX_PATH = "telo-source.json";
/** Every other path of a source archive sits below this directory: the workspace's root. */
export const SOURCE_ROOT = "src";
/** Directory names a source archive never holds at any depth: what a session's workspace sync leaves out. */
export const SOURCE_EXCLUDED_NAMES: readonly string[] = ["node_modules", ".telo", ".git"];

/** `telo-source.json`, format 1: which file of the workspace is the application. */
export interface SourceIndex {
  format: 1;
  /** The application's manifest, `src/…`, a file of the archive. */
  entry: string;
}

function refuse(reason: string, message: string): never {
  throw malformed(reason, `${SOURCE_INDEX_PATH}: ${message}`);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Whether `path` lies in a directory a source archive never holds. */
export function excludedSourceName(path: string): string | undefined {
  return path.split("/").find((segment) => SOURCE_EXCLUDED_NAMES.includes(segment));
}

/** Validates a source index read from JSON and returns it typed; every refusal is `archive_malformed`. */
export function validateSourceIndex(value: unknown): SourceIndex {
  if (!isRecord(value)) refuse("index-invalid", "the document must be an object.");
  if (value.format !== 1) refuse("index-format-unsupported", `format ${JSON.stringify(value.format)} is not 1.`);
  const entry = value.entry;
  if (typeof entry !== "string" || entry.length === 0) refuse("index-invalid", "entry must be a non-empty string.");
  if (hasLoneSurrogate(entry)) refuse("index-invalid", "entry holds a lone surrogate.");
  const violation = pathViolation(entry);
  if (violation !== null) refuse("index-invalid", `entry ${JSON.stringify(entry)} is refused (${violation}).`);
  if (!entry.startsWith(`${SOURCE_ROOT}/`)) refuse("index-invalid", `entry ${JSON.stringify(entry)} is not below ${SOURCE_ROOT}/.`);
  return { format: 1, entry };
}

/** The one serialization of a source index: fixed member order, two-space indent, a final newline. */
export function serializeSourceIndex(index: SourceIndex): Uint8Array {
  return utf8(`${JSON.stringify({ format: 1, entry: index.entry }, null, 2)}\n`);
}

/** Parses a source index's bytes and holds them to the one serialization, so one content has one digest. */
export function parseSourceIndex(bytes: Uint8Array): SourceIndex {
  let text: string;
  let value: unknown;
  try {
    text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
    value = JSON.parse(text);
  } catch {
    refuse("index-invalid", "the document is not JSON.");
  }
  if (holdsLoneSurrogateEscape(text)) refuse("index-invalid", "a string holds a lone surrogate.");
  const index = validateSourceIndex(value);
  const canonical = serializeSourceIndex(index);
  if (canonical.length !== bytes.length || canonical.some((byte, i) => byte !== bytes[i])) {
    refuse("index-not-canonical", "the document is not the one serialization of its content.");
  }
  return index;
}

import { malformed } from "./errors.js";
import { compareUtf8, hasLoneSurrogate, pathViolation, utf8 } from "./paths.js";

/** The path of the index, the first entry of an application archive. */
export const INDEX_PATH = "telo-archive.json";
/** Every other path of an application archive sits below this directory. */
export const APP_ROOT = "app";
const MAX_INDEX_BYTES = 1024 * 1024;

export interface ArchiveModule {
  /** `app/…/telo.yaml` */
  path: string;
  name: string;
  kind: "application" | "library";
}

/** `telo-archive.json`, format 1. It holds no timestamp, host, absolute path or git fact. */
export interface ArchiveIndex {
  format: 1;
  /** The telo version that built the archive. */
  builtBy: string;
  application: { name: string; version?: string };
  /** The root application's `telo.yaml`, one of `modules`. */
  entry: string;
  modules: ArchiveModule[];
}

export function assertIndexSize(bytes: number, path: string = INDEX_PATH): void {
  if (bytes > MAX_INDEX_BYTES) throw malformed("index-invalid", `${path} is larger than ${MAX_INDEX_BYTES} bytes.`);
}

function refuse(reason: string, message: string): never {
  throw malformed(reason, `${INDEX_PATH}: ${message}`);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function nonEmptyString(value: unknown, where: string): string {
  if (typeof value !== "string" || value.length === 0) refuse("index-invalid", `${where} must be a non-empty string.`);
  if (hasLoneSurrogate(value)) refuse("index-invalid", `${where} holds a lone surrogate.`);
  return value;
}

function appPath(value: unknown, where: string): string {
  const path = nonEmptyString(value, where);
  const violation = pathViolation(path);
  if (violation !== null) refuse("index-invalid", `${where} ${JSON.stringify(path)} is refused (${violation}).`);
  if (!path.startsWith(`${APP_ROOT}/`)) refuse("index-invalid", `${where} ${JSON.stringify(path)} is not below ${APP_ROOT}/.`);
  return path;
}

/** Validates an index read from JSON and returns it typed; every refusal is `archive_malformed`. */
export function validateArchiveIndex(value: unknown): ArchiveIndex {
  if (!isRecord(value)) refuse("index-invalid", "the document must be an object.");
  if (value.format !== 1) refuse("index-format-unsupported", `format ${JSON.stringify(value.format)} is not 1.`);
  const builtBy = nonEmptyString(value.builtBy, "builtBy");
  if (!isRecord(value.application)) refuse("index-invalid", "application must be an object.");
  const name = nonEmptyString(value.application.name, "application.name");
  const application: ArchiveIndex["application"] = { name };
  if (value.application.version !== undefined) application.version = nonEmptyString(value.application.version, "application.version");
  const entry = appPath(value.entry, "entry");
  if (!Array.isArray(value.modules)) refuse("index-invalid", "modules must be a list.");
  const modules: ArchiveModule[] = value.modules.map((raw, i) => {
    if (!isRecord(raw)) refuse("index-invalid", `modules[${i}] must be an object.`);
    const kind = raw.kind;
    if (kind !== "application" && kind !== "library") refuse("index-invalid", `modules[${i}].kind must be application or library.`);
    return { path: appPath(raw.path, `modules[${i}].path`), name: nonEmptyString(raw.name, `modules[${i}].name`), kind };
  });
  for (let i = 1; i < modules.length; i++) {
    if (compareUtf8(modules[i - 1].path, modules[i].path) >= 0) {
      refuse("index-invalid", "modules must be sorted by path, without duplicates.");
    }
  }
  const root = modules.find((module) => module.path === entry);
  if (root === undefined || root.kind !== "application") refuse("index-invalid", "entry must be the path of a listed application module.");
  return { format: 1, builtBy, application, entry, modules };
}

/** The one serialization of an index: fixed member order, modules sorted by path, two-space indent, a final newline. */
export function serializeArchiveIndex(index: ArchiveIndex): Uint8Array {
  const sorted = [...index.modules].sort((a, b) => compareUtf8(a.path, b.path));
  const application: Record<string, string> = { name: index.application.name };
  if (index.application.version !== undefined) application.version = index.application.version;
  const document = {
    format: 1,
    builtBy: index.builtBy,
    application,
    entry: index.entry,
    modules: sorted.map((module) => ({ path: module.path, name: module.name, kind: module.kind })),
  };
  return utf8(`${JSON.stringify(document, null, 2)}\n`);
}

/** Whether a string of `json`, which is well-formed, escapes half of a surrogate pair, its members' names included. */
export function holdsLoneSurrogateEscape(json: string): boolean {
  let high = -1;
  for (const { 0: escape, 1: hex, index } of json.matchAll(/\\(?:u([0-9a-fA-F]{4})|[^u])/g)) {
    if (high !== -1 && high !== index) return true;
    const unit = hex === undefined ? 0 : parseInt(hex, 16);
    const low = unit >= 0xdc00 && unit <= 0xdfff;
    if (low !== (high !== -1)) return true;
    high = unit >= 0xd800 && unit <= 0xdbff ? index + escape.length : -1;
  }
  return high !== -1;
}

/** Parses an index's bytes and holds them to the one serialization, so one content has one digest. */
export function parseArchiveIndex(bytes: Uint8Array): ArchiveIndex {
  let text: string;
  let value: unknown;
  try {
    text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
    value = JSON.parse(text);
  } catch {
    refuse("index-invalid", "the document is not JSON.");
  }
  if (holdsLoneSurrogateEscape(text)) refuse("index-invalid", "a string holds a lone surrogate.");
  const index = validateArchiveIndex(value);
  const canonical = serializeArchiveIndex(index);
  if (canonical.length !== bytes.length || canonical.some((byte, i) => byte !== bytes[i])) {
    refuse("index-not-canonical", "the document is not the one serialization of its content.");
  }
  return index;
}

/**
 * **`Telo.HostPath` at runtime** — the kernel's half of the value type whose
 * values are absolute paths on the host.
 *
 * Two rules, one per direction a value arrives from:
 *
 *  - text the HOST supplies (an Application variable's env value, or the
 *    `default:` standing in for one) may be relative, and is resolved against
 *    the entry's `fromHost` anchor — the one place a relative path is read;
 *  - everything else must already be absolute. A literal is refused by the
 *    `x-telo-type` keyword at validation; a compile-eval expression is only a
 *    placeholder then, so its RESULT is checked here, once it exists.
 */
import fs from "node:fs";
import path from "node:path";
import {
  HOST_ENTRY_KINDS,
  HOST_MEDIA_HEAD_LENGTH,
  isAbsoluteHostPath,
  RuntimeError,
  VALUE_TYPES,
  type HostEntryKind,
} from "@telorun/sdk";
import {
  decodePlainLiterals,
  describeHostEntry,
  type ExternalSchemaResolver,
  hostAnchorFor,
  hostChildMissingFinding,
  hostContainsAt,
  hostEntryAt,
  hostMediaTypeAt,
  hostMediaTypeFinding,
  hostMediaTypeMismatchAt,
  hostPathRelativeMessage,
  mapTextLeaves,
  pointerToPath,
} from "@telorun/analyzer";

/** The one host-path value type, named in the refusal. */
const HOST_PATH_TYPE = VALUE_TYPES.get("Telo.HostPath")!;

/** Each `fromHost` anchor mapped to what it means in this runtime. */
const HOST_ANCHOR_RESOLVERS: Readonly<Record<string, (text: string) => string>> = {
  "working-directory": (text) => path.resolve(process.cwd(), text),
};

// An anchor this runtime cannot map would leave a relative host value relative,
// and every slot of that type would then refuse the operator's input — so it is
// a startup error, the rule an unmapped value-type binding follows.
for (const entry of VALUE_TYPES.values()) {
  if (entry.fromHost !== undefined && !(entry.fromHost in HOST_ANCHOR_RESOLVERS)) {
    throw new Error(
      `Value type '${entry.name}' anchors host values at '${entry.fromHost}', which this ` +
        `kernel cannot resolve (it knows: ${Object.keys(HOST_ANCHOR_RESOLVERS).join(", ")}).`,
    );
  }
}

/** Each host-entry token mapped to this runtime's filesystem query, links followed. */
const HOST_ENTRY_QUERIES: Readonly<Record<string, (stat: fs.Stats) => boolean>> = {
  file: (stat) => !stat.isDirectory(),
  directory: (stat) => stat.isDirectory(),
};

// A token this runtime cannot map would leave every slot declaring it unchecked.
for (const kind of HOST_ENTRY_KINDS) {
  if (!(kind in HOST_ENTRY_QUERIES)) {
    throw new Error(`Host-entry '${kind}' has no filesystem query in this kernel.`);
  }
}

/** What is at an absolute path: the token whose query it answers, undefined
 *  when nothing is there, or why the filesystem would not say. */
function hostEntryAtPath(text: string): HostEntryKind | { unreadable: string } | undefined {
  let stat: fs.Stats;
  try {
    stat = fs.statSync(text);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "ENOTDIR") return undefined;
    return { unreadable: code ?? (error as Error).message };
  }
  return HOST_ENTRY_KINDS.find((kind) => HOST_ENTRY_QUERIES[kind]!(stat));
}

/** The leading bytes of the file at an absolute path that exists, as many as
 *  decide every media type, or why they could not be read. */
function headAtPath(text: string): Uint8Array | { unreadable: string } {
  let descriptor: number | undefined;
  try {
    descriptor = fs.openSync(text, "r");
    const head = new Uint8Array(HOST_MEDIA_HEAD_LENGTH);
    return head.subarray(0, fs.readSync(descriptor, head, 0, head.length, 0));
  } catch (error) {
    return { unreadable: (error as NodeJS.ErrnoException).code ?? (error as Error).message };
  } finally {
    if (descriptor !== undefined) fs.closeSync(descriptor);
  }
}

/** One host path in a value that is not what its slot says — the other kind of
 *  entry, a file of another media type, something lacking an entry its directory
 *  must hold — or that the filesystem would not tell about. */
export interface HostPathMismatch {
  pointer: string;
  text: string;
  /** What the slot says the path names, when it says. */
  wanted?: HostEntryKind;
  /** What is there, when it is the other kind of entry. */
  found?: HostEntryKind;
  /** The media type the slot says the file holds, when what is there does not
   *  hold it: the media type found, or a directory. */
  content?: { declared: string; found: { mediaType: string | undefined } | "directory" };
  /** The entries the slot says the directory holds, when what is there does not
   *  hold them: a file, or the entries missing. */
  children?: { declared: readonly string[]; found: { missing: readonly string[] } | "file" };
  /** Why the path could not be read (`EACCES`), when it could not. */
  unreadable?: string;
}

/**
 * Every absolute host path in `value` whose slot declares what it names
 * (`entry: file | directory`) and that exists as the other kind, whose slot
 * declares a media type (`mediaType: image/png`) its file's leading bytes do not
 * carry, whose slot lists entries its directory holds (`contains: [index.html]`)
 * that are not there, or that cannot be read. An absent path is never one: what
 * uses it may create it.
 */
export function hostPathMismatches(
  value: unknown,
  schema: Record<string, any>,
  external?: ExternalSchemaResolver,
): HostPathMismatch[] {
  const out: HostPathMismatch[] = [];
  mapTextLeaves(
    value,
    schema,
    (slot, text, pointer) => {
      if (hostAnchorFor(slot, text) === undefined || !isAbsoluteHostPath(text)) return text;
      const wanted = hostEntryAt(slot);
      const mediaType = hostMediaTypeAt(slot);
      const contains = hostContainsAt(slot);
      if (wanted === undefined && mediaType === undefined && contains === undefined) return text;
      const found = hostEntryAtPath(text);
      if (found === undefined) return text;
      if (typeof found === "object") {
        out.push({
          pointer,
          text,
          ...(wanted
            ? { wanted }
            : mediaType !== undefined
              ? { content: { declared: mediaType, found: { mediaType: undefined } } }
              : { children: { declared: contains!, found: { missing: contains! } } }),
          unreadable: found.unreadable,
        });
        return text;
      }
      if (wanted !== undefined && found !== wanted) {
        out.push({ pointer, text, wanted, found });
        return text;
      }
      if (contains !== undefined) {
        if (found === "file") {
          out.push({ pointer, text, children: { declared: contains, found: "file" } });
          return text;
        }
        const missing: string[] = [];
        for (const entry of contains) {
          const there = hostEntryAtPath(path.join(text, ...entry.split("/")));
          if (typeof there === "object") {
            out.push({
              pointer,
              text: path.join(text, ...entry.split("/")),
              children: { declared: contains, found: { missing: [entry] } },
              unreadable: there.unreadable,
            });
            return text;
          }
          if (there === undefined) missing.push(entry);
        }
        if (missing.length > 0) {
          out.push({ pointer, text, children: { declared: contains, found: { missing } } });
          return text;
        }
      }
      if (mediaType === undefined) return text;
      if (found === "directory") {
        out.push({ pointer, text, content: { declared: mediaType, found: "directory" } });
        return text;
      }
      const head = headAtPath(text);
      if (!(head instanceof Uint8Array)) {
        out.push({ pointer, text, content: { declared: mediaType, found: { mediaType: undefined } }, ...head });
        return text;
      }
      const mismatch = hostMediaTypeMismatchAt(slot, head);
      if (mismatch) out.push({ pointer, text, content: { declared: mediaType, found: { mediaType: mismatch.found } } });
      return text;
    },
    external,
  );
  return out;
}

const declaringSchemas = new WeakMap<object, boolean>();

/** Whether a schema — through every reference it makes — declares a host path's
 *  entry, media type or contained entries anywhere, so a kind declaring none walks
 *  nothing at creation. */
function declaresHostPathCheck(schema: Record<string, any>, external?: ExternalSchemaResolver): boolean {
  const known = declaringSchemas.get(schema);
  if (known !== undefined) return known;
  const declares = findHostPathCheck(schema, external);
  declaringSchemas.set(schema, declares);
  return declares;
}

function findHostPathCheck(schema: Record<string, any>, external?: ExternalSchemaResolver): boolean {
  const seen = new Set<object>();
  const pending: unknown[] = [schema];
  while (pending.length > 0) {
    const node = pending.pop();
    if (!node || typeof node !== "object" || seen.has(node)) continue;
    seen.add(node);
    if (!Array.isArray(node)) {
      const record = node as Record<string, unknown>;
      if (
        hostEntryAt(record) !== undefined ||
        hostMediaTypeAt(record) !== undefined ||
        hostContainsAt(record) !== undefined
      ) {
        return true;
      }
      const ref = record.$ref;
      if (typeof ref === "string" && !ref.startsWith("#")) pending.push(external?.(ref));
    }
    for (const value of Object.values(node)) pending.push(value);
  }
  return false;
}

/** The code a mismatch is refused under. */
export function hostPathMismatchCode(mismatch: HostPathMismatch): string {
  return mismatch.unreadable !== undefined
    ? "ERR_HOST_PATH_UNREADABLE"
    : mismatch.content
      ? "ERR_HOST_PATH_CONTENT_MISMATCH"
      : mismatch.children
        ? "ERR_HOST_PATH_CHILD_MISSING"
        : "ERR_HOST_PATH_ENTRY_MISMATCH";
}

/** How a mismatch reads, naming where it is (`'/root'`, or `it` for the whole value). */
export function hostPathMismatchText(mismatch: HostPathMismatch): string {
  const subject = mismatch.pointer ? `'${mismatch.pointer}'` : "it";
  if (mismatch.content && mismatch.unreadable === undefined) {
    const at = mismatch.pointer ? `${pointerToPath(mismatch.pointer)}: ` : "";
    return hostMediaTypeFinding(`${at}'${mismatch.text}'`, mismatch.content.found, mismatch.content.declared);
  }
  if (mismatch.children && mismatch.unreadable === undefined) {
    const at = mismatch.pointer ? `${pointerToPath(mismatch.pointer)}: ` : "";
    return hostChildMissingFinding(`${at}'${mismatch.text}'`, mismatch.children.found, mismatch.children.declared);
  }
  const wanted = mismatch.wanted
    ? `takes the path of ${describeHostEntry(mismatch.wanted)}`
    : mismatch.content
      ? `takes a file of ${mismatch.content.declared}`
      : `takes a directory holding ${mismatch.children!.declared.map((entry) => `'${entry}'`).join(", ")}`;
  return mismatch.found === undefined
    ? `${subject} ${wanted}, but what is at '${mismatch.text}' cannot be read (${mismatch.unreadable})`
    : `${subject} ${wanted}, but '${mismatch.text}' is ${describeHostEntry(mismatch.found)}`;
}

/**
 * Refuse a host path a resource holds — written as a module file, computed by a
 * compile-eval expression, or read from a variable — that exists and is the
 * other kind of entry than its slot names (`ERR_HOST_PATH_ENTRY_MISMATCH`), is a
 * file of another media type than its slot declares
 * (`ERR_HOST_PATH_CONTENT_MISMATCH`), lacks an entry its slot says its directory
 * holds (`ERR_HOST_PATH_CHILD_MISSING`), or that the filesystem would not tell
 * about (`ERR_HOST_PATH_UNREADABLE`).
 */
export function refuseMismatchedHostPaths(
  resource: Record<string, unknown>,
  schema: Record<string, any>,
  label: string,
  external?: ExternalSchemaResolver,
): void {
  if (!declaresHostPathCheck(schema, external)) return;
  const [mismatch] = hostPathMismatches(resource, schema, external);
  if (!mismatch) return;
  throw new RuntimeError(hostPathMismatchCode(mismatch), `${label}: ${hostPathMismatchText(mismatch)}.`);
}

/**
 * Decode a host-supplied value's plain-encoded text AND resolve every relative
 * host path in it against its anchor, in place. The whole value may be the path
 * (`x-telo-type: Telo.HostPath`), or a field of a JSON-decoded one.
 */
export function decodeHostValue(
  value: unknown,
  schema: Record<string, any>,
  external?: ExternalSchemaResolver,
): unknown {
  const decoded = decodePlainLiterals(value, schema, external);
  return mapTextLeaves(
    decoded,
    schema,
    (slot, text) => {
      const anchor = hostAnchorFor(slot, text);
      return anchor === undefined ? text : HOST_ANCHOR_RESOLVERS[anchor]!(text);
    },
    external,
  );
}

/**
 * Refuse a relative host path a compile-eval expression produced, naming where.
 * Literals never reach this — validation refused them first — so what is left
 * is an expression whose result the placeholder could not predict.
 */
export function refuseRelativeHostPaths(
  resource: Record<string, unknown>,
  schema: Record<string, any>,
  label: string,
  external?: ExternalSchemaResolver,
): void {
  mapTextLeaves(
    resource,
    schema,
    (slot, text) => {
      if (hostAnchorFor(slot, text) === undefined || isAbsoluteHostPath(text)) return text;
      throw new RuntimeError(
        "ERR_HOST_PATH_RELATIVE",
        `${label}: '${text}' ${hostPathRelativeMessage(HOST_PATH_TYPE)}.`,
      );
    },
    external,
  );
}

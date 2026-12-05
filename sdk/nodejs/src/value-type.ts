/**
 * `x-telo-type` — the one annotation that says what the value at a slot IS,
 * beyond what JSON Schema's `type` vocabulary can express, and the single
 * accessor every surface reads it through (the `ref-slot.ts` precedent).
 *
 * It replaced three keywords that answered one question differently: a nominal
 * brand from a closed kernel table (`x-telo-type: TcpPort`), raw bytes
 * (`x-telo-binary: true`), and a live handle (`x-telo-stream: true`). They
 * differed in POSTURE toward the JSON Schema layer — refine, replace, exempt —
 * not in kind, so each spelled as its own keyword meant a fourth cost eleven
 * files across four packages, and left three defects: a typo'd brand degraded
 * silently, bytes had no CEL identity, and a module string-matched the keyword
 * because there was nothing on its surface to read.
 *
 * THE VOCABULARY IS DATA; THE BINDING TO A LANGUAGE IS NOT. Entries live at
 * `sdk/value-types/*.json` (see the README there) and are copied in by the SDK's
 * `prepare`. Every runtime that hosts Telo reads the same files — the Rust half
 * types an `!include-bytes` slot from them in a kernel with no CEL engine — so
 * an entry declares a symbolic `binding`, never a constructor name, and each
 * runtime carries its own table mapping that key to its own identity.
 *
 * THE REGISTRY IS IN THE SDK because it is Node-built-in-free (so a browser-side
 * analyzer can read it), because `Stream` and the CEL value classes live here,
 * and because it is the only placement a module controller can reach: a module
 * may import `@telorun/sdk` and nothing else.
 */

import {
  celDurationFromNanos,
  celTimestampFromMillis,
  durationNanos,
  isCelDuration,
  isCelTimestamp,
  isCelUint,
} from "./cel-value-identity.js";
import { celTypeNameOf } from "@telorun/cel";
import { PLAIN_ENCODINGS, type PlainEncoding } from "./plain-encoding.js";
import { Stream } from "./stream.js";
import { composeUrl, isUrlValue, URL_TYPE_KEY } from "./url-text.js";
import { VALUE_TYPE_ENTRY_FILES } from "./value-types/entries/index.js";

export const X_TELO_TYPE = "x-telo-type";

/** How a value is represented, which is the one thing an entry declares.
 *
 *  - `json`     — an ordinary value its declared schema already validates. The
 *                 name adds nominal identity for static wiring, nothing else.
 *  - `instance` — not JSON at all. A YAML literal reaches such a slot only
 *                 through the entry's plain `encoding`, and a live one never. */
export type ValueTypeRepresentation = "json" | "instance";

/** A named type parameter. Every parameter is optional and defaults to *any*,
 *  so an unparameterized use of a generic type stays legal. Named rather than
 *  positional so a diagnostic can say `of` instead of "argument 0", and so a
 *  second parameter can be added without a migration. */
export interface ValueTypeParameter {
  readonly name: string;
  /** This parameter's argument is what ITERATING a value of the type yields.
   *  Declared here so "what is the element of this collection" is answered by
   *  the vocabulary rather than by a consumer that knows one type's name — the
   *  same reason `live` is a field and not a check against `Telo.Stream`. At
   *  most one parameter per entry may carry it. */
  readonly element?: boolean;
  /** The member this parameter's argument constrains: the argument is a schema the
   *  member's value must satisfy, while the member's CEL type stays what `members`
   *  declares. Only on an entry declaring `members`. */
  readonly member?: string;
  /** This parameter's argument is a TOKEN from {@link HOST_ENTRY_KINDS} saying what
   *  a host path names when something is there — only on a `fromHost` entry, at
   *  most one per entry. Found by this flag, never by the parameter's name. */
  readonly hostEntry?: boolean;
  /** This parameter's argument is a MEDIA TYPE, a key of {@link signatures}, saying
   *  what the file a host path names starts with — only on a `fromHost` entry, at
   *  most one per entry. Found by this flag, never by the parameter's name. */
  readonly hostMediaType?: boolean;
  /** A host-media-type parameter's vocabulary: each media type with its alternative
   *  signatures, each a byte pattern read from the file's first byte (`null` any byte). */
  readonly signatures?: Readonly<Record<string, readonly MediaSignature[]>>;
  /** This parameter's argument is a LIST of relative entries a directory a host
   *  path names must hold — only on a `fromHost` entry, at most one per entry.
   *  Found by this flag, never by the parameter's name. */
  readonly hostContains?: boolean;
  /** This parameter's argument is a BOUND on the value: a value of the type itself,
   *  written in its plain encoding (or its integer form), that every value at the slot
   *  must be at least / at most / above / below — compared through the binding's
   *  ordering ({@link ValueTypeBinding.compare}). Only on a non-live instance with an
   *  encoding whose binding is ordered; each bound kind at most once per entry. */
  readonly bound?: ValueTypeBound;
  readonly description?: string;
}

/** The closed vocabulary of a bound parameter, named as JSON Schema names the same
 *  bounds on a number. */
export const VALUE_TYPE_BOUNDS = ["minimum", "maximum", "exclusiveMinimum", "exclusiveMaximum"] as const;
export type ValueTypeBound = (typeof VALUE_TYPE_BOUNDS)[number];

/** The closed vocabulary of a host-entry argument: `directory` names a directory,
 *  `file` anything that is not one, links followed. Each runtime maps a token to
 *  its own filesystem query; a runtime that cannot map one fails at startup. */
export const HOST_ENTRY_KINDS = ["file", "directory"] as const;
export type HostEntryKind = (typeof HOST_ENTRY_KINDS)[number];

/** A media type's signature: the bytes a file starts with, `null` where any byte stands. */
export type MediaSignature = readonly (number | null)[];

/** One value type, exactly as its entry file declares it. */
export interface ValueTypeEntry {
  /** `Telo.`-qualified. The closed vocabulary an author writes at the name slot. */
  readonly name: string;
  readonly representation: ValueTypeRepresentation;
  /** `json` only — the JSON Schema type this name refines. */
  readonly base?: string;
  /** `json` only — the CEL type a value carries when it is one JSON Schema
   *  cannot name (`uint` over `integer`). Absent means the name is a nominal
   *  brand over `base`. */
  readonly celType?: string;
  /** `instance` only — the symbolic key a runtime's binding table maps. */
  readonly binding?: string;
  /** Non-live `instance` only — the symbolic name of the one canonical plain JSON
   *  form, which each runtime maps to its own codec ({@link PLAIN_ENCODINGS}). */
  readonly encoding?: string;
  /** Non-live `instance` only, beside `encoding` — the JSON Schema of the written text, which
   *  stands for a node of the type in its plain form ({@link plainSchemaNode}). */
  readonly plainSchema?: Readonly<Record<string, unknown>>;
  /** `json` over `string` only — the anchor ({@link HOST_ANCHORS}) a value
   *  supplied by the host is resolved against. Its presence makes the type a
   *  HOST PATH: every value of it must be absolute ({@link isAbsoluteHostPath}). */
  readonly fromHost?: string;
  /** An instance whose consumption has effects, so it is exempt from validation
   *  rather than asserted. Exemption is from VALIDATION, never from TYPING. */
  readonly live: boolean;
  /** Non-live `instance` only — the members a value holds, each a JSON Schema: the
   *  CEL fields of its type, the object authoring form beside its text, and, through
   *  `x-telo-sensitive: true`, which members are redacted. Its encoding builds a value
   *  from them ({@link PlainEncoding.members}). */
  readonly members?: Readonly<Record<string, Readonly<Record<string, unknown>>>>;
  /** Non-live `instance` with an encoding only — a CEL `string` stands at a slot of the
   *  type and is read through the encoding when the resource holding it is created. A
   *  value that does not read is refused under `code` (statically) and `ERR_<code>` at
   *  runtime. */
  readonly acceptsText?: { readonly code: string };
  /** Non-live `instance` with an encoding only — a JSON integer is also a plain form of
   *  the type: the integer `n` is read as the text `<n><unit>` through the encoding, so
   *  the encoding's own grammar and range decide what it holds. */
  readonly integerForm?: { readonly unit: string };
  readonly parameters: readonly ValueTypeParameter[];
  readonly description: string;
}

/** What one runtime can say about an `instance` representation. Node's identity
 *  is a PREDICATE plus the CEL type an expression at such a slot carries.
 *
 *  It was a constructor, and `instanceof` was the assertion. A CEL value says
 *  what it is under a string type key rather than by its class — two copies of
 *  the engine would otherwise disagree about a duration — so a brand has no
 *  constructor to test and the predicate is the only shape that covers both
 *  kinds of identity. A host class still answers with `instanceof`. */
export interface ValueTypeBinding {
  /** Whether a value IS of this representation. `Buffer` extends `Uint8Array`,
   *  so a Node buffer satisfies `bytes` without a second rule. */
  readonly holds: (value: unknown) => boolean;
  /** The CEL type a value of this representation carries. */
  readonly celType: string;
  /** A stand-in the analyzer substitutes for a CEL leaf at such a slot, so the
   *  static check and the runtime assertion agree BY CONSTRUCTION rather than by
   *  two rules kept in step. A `live` type declares one too: its value is never
   *  validated, but static analysis still asserts it like any instance type, so
   *  the leaf's stand-in has to satisfy `holds`. Building it belongs HERE
   *  because the binding is the only place that knows what the value is — the
   *  analyzer previously reached through the constructor's prototype, which a
   *  brand does not have. */
  readonly placeholder?: () => unknown;
  /** The ordering of two values of this representation (negative, zero, positive),
   *  for a representation that has one — what a bound parameter compares through. */
  readonly compare?: (a: unknown, b: unknown) => number;
}

/**
 * Node's binding table — the ONLY per-language artifact in the whole mechanism.
 *
 * Keyed by an entry's symbolic `binding`, never by its name, so a runtime that
 * represents two entries the same way says so once and a rename of a type does
 * not touch any table.
 */
export const VALUE_TYPE_BINDINGS: Readonly<Record<string, ValueTypeBinding>> = {
  bytes: {
    holds: (value) => value instanceof Uint8Array,
    celType: "bytes",
    placeholder: () => new Uint8Array(),
  },
  duration: {
    holds: isCelDuration,
    celType: "google.protobuf.Duration",
    placeholder: () => celDurationFromNanos(0n),
    compare: (a, b) => {
      const difference = durationNanos(a as never) - durationNanos(b as never);
      return difference < 0n ? -1 : difference > 0n ? 1 : 0;
    },
  },
  stream: {
    holds: (value) => value instanceof Stream,
    celType: "Stream",
    // Never constructed for real: a live value is never validated, and this only
    // has to satisfy `holds` where the analyzer stands in for a CEL leaf.
    placeholder: () => Object.create(Stream.prototype) as unknown,
  },
  timestamp: {
    holds: isCelTimestamp,
    celType: "google.protobuf.Timestamp",
    placeholder: () => celTimestampFromMillis(0),
  },
  url: {
    holds: isUrlValue,
    celType: URL_TYPE_KEY,
    placeholder: () => (composeUrl({ scheme: "x" }) as { value: unknown }).value,
  },
};

/** The CEL type a `json` representation's declared base carries. A brand's own
 *  name is the CEL type; this is what it degrades to when the consuming slot
 *  declares no brand of its own (gradual typing). */
const CEL_TYPE_FOR_BASE: Readonly<Record<string, string>> = {
  integer: "int",
  number: "double",
  string: "string",
  boolean: "bool",
  array: "list",
  object: "map",
};

/** The CEL types a `json` base can carry beyond its own, which only `celType`
 *  can state. */
const CEL_TYPES_BEYOND_BASE: Readonly<Record<string, readonly string[]>> = {
  integer: ["uint"],
};

/**
 * The closed vocabulary of `fromHost` anchors: what a host-supplied relative
 * path is resolved against. Symbolic, like `encoding` — each runtime maps the
 * name to its own implementation, and one it cannot map is a hard error there.
 */
export const HOST_ANCHORS: readonly string[] = ["working-directory"];

/**
 * True when `text` is an absolute path on SOME host: POSIX `/…`, a drive letter
 * (`C:\…`, `C:/…`) or a UNC share (`\\server\…`).
 *
 * Host-neutral on purpose, because the static check and the runtime assertion
 * run the same rule: a manifest written on Linux is checked in a browser and
 * run on Windows. `./x`, `x` and `../x` are relative everywhere.
 */
export function isAbsoluteHostPath(text: string): boolean {
  return /^(?:\/|\\\\|[A-Za-z]:[\\/])/.test(text);
}

/** The runtime form a declared scalar output is normalized to. */
export type ScalarForm = "int64" | "uint64" | "double";

/** How a scalar CEL type is held at runtime, and — where JSON Schema cannot state
 *  it — the range a value must fall in. */
export interface CelScalarForm {
  readonly form: ScalarForm;
  readonly range?: {
    /** What an accepted value is, for a refusal message. */
    readonly describe: string;
    /** `container` and `key` locate the value inside the data being validated,
     *  for a check that must tell a view's exact rendering from a written one. */
    readonly accepts: (value: unknown, container?: unknown, key?: string | number) => boolean;
  };
}

const MAX_UINT64 = 2n ** 64n - 1n;

/** Where a validator's view rendered an exact wide integer as a double: the
 *  view's container, and the keys inside it. */
const exactRenderings = new WeakMap<object, Set<string | number>>();

/**
 * Record that `container[key]` holds a double a validator's view rendered from an
 * exact integer (an int64 or a CEL uint) — the one way a number beyond 2^53 can
 * still stand for the value that was written. A host that validates such a view
 * marks each rendering; everything else holding a wide number never was exact.
 */
export function markExactRendering(container: object, key: string | number): void {
  let keys = exactRenderings.get(container);
  if (!keys) exactRenderings.set(container, (keys = new Set()));
  keys.add(key);
}

/**
 * An unsigned 64-bit integer in any of its representations: a JSON number, an
 * int64, or a CEL uint.
 *
 * A number is accepted only while it is exact — `Number.isSafeInteger` — because
 * a wider one is already some other integer: the literal `18446744073709551615`
 * reads as 2^64, and would reach CEL a different uint with nothing reported. The
 * exception is a double a validator's view rendered from an exact value, which
 * the view marks ({@link markExactRendering}); `container` and `key` locate it,
 * and it is judged against the bound as a double, which is what the largest
 * legal uints round to.
 */
function isUint64(value: unknown, container?: unknown, key?: string | number): boolean {
  const exact =
    isCelUint(value) ? value.value : typeof value === "bigint" ? value : undefined;
  if (exact !== undefined) return exact >= 0n && exact <= MAX_UINT64;
  if (typeof value !== "number" || value < 0) return false;
  if (Number.isSafeInteger(value)) return true;
  const rendered =
    container !== null &&
    typeof container === "object" &&
    key !== undefined &&
    exactRenderings.get(container)?.has(key) === true;
  return rendered && Number.isInteger(value) && value <= Number(MAX_UINT64);
}

/** The one table every scalar a declaration names goes through — a plain JSON
 *  type through its CEL type, a `json` value type through its `celType` or base.
 *  Keyed by CEL type, so no consumer compares one by name. */
export const CEL_SCALAR_FORMS: Readonly<Record<string, CelScalarForm>> = {
  int: { form: "int64" },
  uint: {
    form: "uint64",
    range: {
      describe:
        `an integer from 0 to ${MAX_UINT64}; a plain number beyond ${Number.MAX_SAFE_INTEGER} ` +
        `is not exact, so write a wider one as a CEL uint (!cel "${MAX_UINT64}u")`,
      accepts: isUint64,
    },
  },
  double: { form: "double" },
};

/** The CEL scalar type a `json` value type carries — its `celType`, else its
 *  base's — or undefined for an instance. */
export function celScalarTypeOf(entry: ValueTypeEntry): string | undefined {
  if (entry.representation !== "json") return undefined;
  return entry.celType ?? CEL_TYPE_FOR_BASE[entry.base!];
}

/** The scalar form a plain JSON Schema `type` names, or undefined. */
export function scalarFormOfJsonType(type: string): CelScalarForm | undefined {
  const celType = CEL_TYPE_FOR_BASE[type];
  return celType === undefined ? undefined : CEL_SCALAR_FORMS[celType];
}

class ValueTypeEntryError extends Error {
  constructor(file: string, detail: string) {
    super(`Invalid value-type entry '${file}': ${detail}`);
    this.name = "ValueTypeEntryError";
  }
}

const ENTRY_KEYS = [
  "name",
  "representation",
  "base",
  "celType",
  "binding",
  "encoding",
  "plainSchema",
  "fromHost",
  "live",
  "members",
  "acceptsText",
  "integerForm",
  "parameters",
  "description",
  "$comment",
] as const;

/** How a member is named: it is read in CEL as a field. */
const MEMBER_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
/** How a refusal code is spelled — the static code; `ERR_` prefixes it at runtime. */
const REFUSAL_CODE = /^[A-Z][A-Z0-9_]*$/;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function requireString(file: string, node: Record<string, unknown>, key: string): string {
  const value = node[key];
  if (typeof value !== "string" || value.length === 0) {
    throw new ValueTypeEntryError(file, `'${key}' must be a non-empty string`);
  }
  return value;
}

function readParameters(file: string, raw: unknown): ValueTypeParameter[] {
  if (raw === undefined) return [];
  if (!Array.isArray(raw)) throw new ValueTypeEntryError(file, "'parameters' must be a sequence");
  const params = raw.map((entry, i) => {
    if (!isPlainObject(entry)) {
      throw new ValueTypeEntryError(file, `parameters[${i}] must be a mapping`);
    }
    for (const key of Object.keys(entry)) {
      if (
        key !== "name" &&
        key !== "description" &&
        key !== "element" &&
        key !== "member" &&
        key !== "hostEntry" &&
        key !== "hostMediaType" &&
        key !== "signatures" &&
        key !== "hostContains" &&
        key !== "bound"
      ) {
        throw new ValueTypeEntryError(file, `parameters[${i}] has no key '${key}'`);
      }
    }
    if (entry.element !== undefined && typeof entry.element !== "boolean") {
      throw new ValueTypeEntryError(file, `parameters[${i}].element must be a boolean when present`);
    }
    if (entry.hostEntry !== undefined && typeof entry.hostEntry !== "boolean") {
      throw new ValueTypeEntryError(file, `parameters[${i}].hostEntry must be a boolean when present`);
    }
    if (entry.hostMediaType !== undefined && typeof entry.hostMediaType !== "boolean") {
      throw new ValueTypeEntryError(file, `parameters[${i}].hostMediaType must be a boolean when present`);
    }
    if (entry.hostContains !== undefined && typeof entry.hostContains !== "boolean") {
      throw new ValueTypeEntryError(file, `parameters[${i}].hostContains must be a boolean when present`);
    }
    if ((entry.hostMediaType === true) !== (entry.signatures !== undefined)) {
      throw new ValueTypeEntryError(file, `parameters[${i}] declares 'signatures' exactly when it declares 'hostMediaType'`);
    }
    if (entry.bound !== undefined && !(VALUE_TYPE_BOUNDS as readonly unknown[]).includes(entry.bound)) {
      throw new ValueTypeEntryError(
        file,
        `parameters[${i}].bound must be one of ${VALUE_TYPE_BOUNDS.join(", ")} when present`,
      );
    }
    const name = requireString(file, entry, "name");
    return {
      name,
      ...(entry.element === true ? { element: true as const } : {}),
      ...(entry.bound === undefined ? {} : { bound: entry.bound as ValueTypeBound }),
      ...(entry.member === undefined ? {} : { member: requireString(file, entry, "member") }),
      ...(entry.hostEntry === true ? { hostEntry: true as const } : {}),
      ...(entry.hostMediaType === true
        ? { hostMediaType: true as const, signatures: readSignatures(file, i, entry.signatures) }
        : {}),
      ...(entry.hostContains === true ? { hostContains: true as const } : {}),
      ...(entry.description === undefined
        ? {}
        : { description: requireString(file, entry, "description") }),
    };
  });
  // Two element parameters would make "the element of this value" ambiguous, and
  // the reader is the only place that can refuse it — every consumer takes the
  // first match and would silently pick one.
  if (params.filter((p) => p.element).length > 1) {
    throw new ValueTypeEntryError(file, "at most one parameter may declare 'element'");
  }
  if (params.filter((p) => p.hostEntry).length > 1) {
    throw new ValueTypeEntryError(file, "at most one parameter may declare 'hostEntry'");
  }
  if (params.filter((p) => p.hostMediaType).length > 1) {
    throw new ValueTypeEntryError(file, "at most one parameter may declare 'hostMediaType'");
  }
  if (params.filter((p) => p.hostContains).length > 1) {
    throw new ValueTypeEntryError(file, "at most one parameter may declare 'hostContains'");
  }
  for (const bound of VALUE_TYPE_BOUNDS) {
    if (params.filter((p) => p.bound === bound).length > 1) {
      throw new ValueTypeEntryError(file, `at most one parameter may declare 'bound: ${bound}'`);
    }
  }
  return params;
}

/** A media type as RFC 6838 spells one, in lower case. */
const MEDIA_TYPE_TOKEN = /^[a-z0-9][a-z0-9!#$&^_.+-]*\/[a-z0-9][a-z0-9!#$&^_.+-]*$/;
/** A signature: lower-case hex byte pairs, `??` standing for any byte. */
const SIGNATURE_PATTERN = /^(?:[0-9a-f]{2}|\?\?)+$/;

function readSignatures(file: string, i: number, raw: unknown): Record<string, MediaSignature[]> {
  const at = `parameters[${i}].signatures`;
  if (!isPlainObject(raw) || Object.keys(raw).length === 0) {
    throw new ValueTypeEntryError(file, `${at} must be a non-empty mapping of media types to signatures`);
  }
  const out: Record<string, MediaSignature[]> = {};
  for (const [mediaType, patterns] of Object.entries(raw)) {
    if (!MEDIA_TYPE_TOKEN.test(mediaType)) {
      throw new ValueTypeEntryError(file, `${at} key '${mediaType}' is not a lower-case media type (type/subtype)`);
    }
    if (!Array.isArray(patterns) || patterns.length === 0) {
      throw new ValueTypeEntryError(file, `${at}.${mediaType} must be a non-empty sequence of signatures`);
    }
    out[mediaType] = patterns.map((pattern) => {
      if (typeof pattern !== "string" || !SIGNATURE_PATTERN.test(pattern) || /^(?:\?\?)+$/.test(pattern)) {
        throw new ValueTypeEntryError(
          file,
          `${at}.${mediaType} signature ${JSON.stringify(pattern)} must be lower-case hex byte pairs, '??' for any byte, at least one byte fixed`,
        );
      }
      const bytes: (number | null)[] = [];
      for (let k = 0; k < pattern.length; k += 2) {
        const pair = pattern.slice(k, k + 2);
        bytes.push(pair === "??" ? null : parseInt(pair, 16));
      }
      return bytes;
    });
  }
  return out;
}

/**
 * Read one entry file's parsed data.
 *
 * Reading is STRICT and the vocabulary is closed at every level. A malformed or
 * typo'd entry is an authoring mistake whose only other outcome is a type that
 * quietly is not in the vocabulary — which reads to an author as "unknown name",
 * pointing at their manifest instead of at the entry.
 */
export function parseValueTypeEntry(file: string, data: unknown): ValueTypeEntry {
  if (!isPlainObject(data)) throw new ValueTypeEntryError(file, "an entry must be a mapping");
  for (const key of Object.keys(data)) {
    if (!(ENTRY_KEYS as readonly string[]).includes(key)) {
      throw new ValueTypeEntryError(
        file,
        `an entry has no key '${key}'. Known keys: ${ENTRY_KEYS.join(", ")}.`,
      );
    }
  }

  const name = requireString(file, data, "name");
  if (!name.startsWith("Telo.")) {
    throw new ValueTypeEntryError(
      file,
      `'name' must be Telo.-qualified — a representation is kernel-owned and cannot be module-defined`,
    );
  }
  const representation = requireString(file, data, "representation");
  if (representation !== "json" && representation !== "instance") {
    throw new ValueTypeEntryError(file, `'representation' must be 'json' or 'instance'`);
  }
  if (data.live !== undefined && typeof data.live !== "boolean") {
    throw new ValueTypeEntryError(file, "'live' must be a boolean when present");
  }

  // The two representations take disjoint parameters, and mixing them is a
  // statement with no meaning: a `json` value has no constructor to assert, and
  // an `instance` has no JSON base to refine.
  if (representation === "json") {
    if (data.binding !== undefined || data.encoding !== undefined || data.plainSchema !== undefined) {
      throw new ValueTypeEntryError(
        file,
        "a 'json' representation takes no 'binding', 'encoding' or 'plainSchema' — it is its own JSON form",
      );
    }
    const base = requireString(file, data, "base");
    if (!(base in CEL_TYPE_FOR_BASE)) {
      throw new ValueTypeEntryError(
        file,
        `'base' '${base}' is not a JSON Schema type (${Object.keys(CEL_TYPE_FOR_BASE).join(", ")})`,
      );
    }
    if (data.celType !== undefined) {
      const celType = requireString(file, data, "celType");
      const beyond = CEL_TYPES_BEYOND_BASE[base] ?? [];
      if (!beyond.includes(celType)) {
        throw new ValueTypeEntryError(
          file,
          `'celType' '${celType}' is not a CEL type a '${base}' base carries beyond its own` +
            (beyond.length > 0 ? ` (${beyond.join(", ")})` : " — this base has none"),
        );
      }
    }
    if (data.fromHost !== undefined) {
      const anchor = requireString(file, data, "fromHost");
      if (base !== "string") {
        throw new ValueTypeEntryError(file, "'fromHost' needs a 'string' base — it anchors a path");
      }
      if (!HOST_ANCHORS.includes(anchor)) {
        throw new ValueTypeEntryError(
          file,
          `fromHost '${anchor}' is not an anchor this runtime knows (${HOST_ANCHORS.join(", ")})`,
        );
      }
    }
    if (data.live === true) {
      throw new ValueTypeEntryError(file, "a 'json' representation cannot be 'live' — it is data");
    }
  } else {
    if (data.base !== undefined || data.celType !== undefined) {
      throw new ValueTypeEntryError(
        file,
        "an 'instance' representation takes no 'base' or 'celType' — its binding carries both",
      );
    }
    if (data.fromHost !== undefined) {
      throw new ValueTypeEntryError(file, "an 'instance' representation takes no 'fromHost'");
    }
    requireString(file, data, "binding");
    // A live value is never serialized, so it has no plain form; every other
    // instance has exactly one, or a boundary reading it would have to guess.
    if (data.live === true) {
      if (data.encoding !== undefined || data.plainSchema !== undefined) {
        throw new ValueTypeEntryError(
          file,
          "a 'live' representation takes no 'encoding' or 'plainSchema' — it is never serialized",
        );
      }
    } else {
      const encoding = requireString(file, data, "encoding");
      if (!(encoding in PLAIN_ENCODINGS)) {
        throw new ValueTypeEntryError(
          file,
          `encoding '${encoding}' has no codec in this runtime (${Object.keys(PLAIN_ENCODINGS).join(", ")})`,
        );
      }
      if (!isPlainObject(data.plainSchema)) {
        throw new ValueTypeEntryError(
          file,
          "a non-live 'instance' representation needs 'plainSchema' — the JSON Schema of the text its encoding writes",
        );
      }
    }
  }

  const members = readMembers(file, data, representation);
  const acceptsText = readAcceptsText(file, data, representation);
  const integerForm = readIntegerForm(file, data, representation);
  const parameters = readParameters(file, data.parameters);
  if (parameters.some((p) => p.hostEntry) && data.fromHost === undefined) {
    throw new ValueTypeEntryError(file, "'hostEntry' belongs to a parameter of a type declaring 'fromHost'");
  }
  if (parameters.some((p) => p.hostMediaType) && data.fromHost === undefined) {
    throw new ValueTypeEntryError(file, "'hostMediaType' belongs to a parameter of a type declaring 'fromHost'");
  }
  if (parameters.some((p) => p.hostContains) && data.fromHost === undefined) {
    throw new ValueTypeEntryError(file, "'hostContains' belongs to a parameter of a type declaring 'fromHost'");
  }
  if (
    parameters.some((p) => p.bound !== undefined) &&
    (representation !== "instance" || data.live === true || data.encoding === undefined)
  ) {
    throw new ValueTypeEntryError(
      file,
      "'bound' belongs to a parameter of a non-live 'instance' with an 'encoding' — its argument is written in it",
    );
  }
  for (const parameter of parameters) {
    if (parameter.member !== undefined && !(members && parameter.member in members)) {
      throw new ValueTypeEntryError(
        file,
        `parameter '${parameter.name}' binds 'member: ${parameter.member}', which is not one of its 'members'`,
      );
    }
  }

  const entry: ValueTypeEntry = {
    name,
    representation,
    ...(representation === "json"
      ? {
          base: data.base as string,
          ...(data.celType === undefined ? {} : { celType: data.celType as string }),
          ...(data.fromHost === undefined ? {} : { fromHost: data.fromHost as string }),
        }
      : {
          binding: data.binding as string,
          ...(data.encoding === undefined ? {} : { encoding: data.encoding as string }),
          ...(data.plainSchema === undefined
            ? {}
            : { plainSchema: data.plainSchema as Readonly<Record<string, unknown>> }),
        }),
    live: data.live === true,
    ...(members === undefined ? {} : { members }),
    ...(acceptsText === undefined ? {} : { acceptsText }),
    ...(integerForm === undefined ? {} : { integerForm }),
    parameters,
    description: requireString(file, data, "description"),
  };
  return entry;
}

/** A non-live instance's members, each a schema node, or nothing when it declares none. */
function readMembers(
  file: string,
  data: Record<string, unknown>,
  representation: string,
): Record<string, Record<string, unknown>> | undefined {
  if (data.members === undefined) return undefined;
  if (representation !== "instance" || data.live === true) {
    throw new ValueTypeEntryError(file, "'members' belongs to a non-live 'instance' representation");
  }
  if (!isPlainObject(data.members) || Object.keys(data.members).length === 0) {
    throw new ValueTypeEntryError(file, "'members' must be a non-empty mapping of member names to schemas");
  }
  const members: Record<string, Record<string, unknown>> = {};
  for (const [member, schema] of Object.entries(data.members)) {
    if (!MEMBER_NAME.test(member)) {
      throw new ValueTypeEntryError(file, `member '${member}' is not spelled as a name, which a CEL field must be`);
    }
    if (!isPlainObject(schema)) throw new ValueTypeEntryError(file, `member '${member}' must be a schema`);
    members[member] = schema;
  }
  // A value built from members is built by the encoding, so an encoding that cannot is a
  // type whose object form nothing could read.
  const encoding = typeof data.encoding === "string" ? PLAIN_ENCODINGS[data.encoding] : undefined;
  if (encoding && !encoding.members) {
    throw new ValueTypeEntryError(
      file,
      `encoding '${data.encoding as string}' builds no value from members, so 'members' could not be authored`,
    );
  }
  return members;
}

/** Whether a CEL string stands at the type's slot, and the code its refusal carries. */
function readAcceptsText(
  file: string,
  data: Record<string, unknown>,
  representation: string,
): { code: string } | undefined {
  if (data.acceptsText === undefined) return undefined;
  if (representation !== "instance" || data.live === true || data.encoding === undefined) {
    throw new ValueTypeEntryError(file, "'acceptsText' belongs to a non-live 'instance' with an 'encoding'");
  }
  const raw = data.acceptsText;
  if (!isPlainObject(raw) || Object.keys(raw).some((key) => key !== "code")) {
    throw new ValueTypeEntryError(file, "'acceptsText' is a mapping holding exactly 'code'");
  }
  const code = requireString(file, raw, "code");
  if (!REFUSAL_CODE.test(code)) {
    throw new ValueTypeEntryError(file, `'acceptsText.code' '${code}' is not spelled as a diagnostic code`);
  }
  return { code };
}

/** The unit a JSON integer is read in, when the type has an integer form. The encoding
 *  must read `0<unit>`, or every integer the form admits would be refused. */
function readIntegerForm(
  file: string,
  data: Record<string, unknown>,
  representation: string,
): { unit: string } | undefined {
  if (data.integerForm === undefined) return undefined;
  if (representation !== "instance" || data.live === true || typeof data.encoding !== "string") {
    throw new ValueTypeEntryError(file, "'integerForm' belongs to a non-live 'instance' with an 'encoding'");
  }
  const raw = data.integerForm;
  if (!isPlainObject(raw) || Object.keys(raw).some((key) => key !== "unit")) {
    throw new ValueTypeEntryError(file, "'integerForm' is a mapping holding exactly 'unit'");
  }
  const unit = requireString(file, raw, "unit");
  if (PLAIN_ENCODINGS[data.encoding]?.decode(`0${unit}`) === undefined) {
    throw new ValueTypeEntryError(
      file,
      `'integerForm.unit' '${unit}' is not a unit encoding '${data.encoding}' reads ('0${unit}' does not decode)`,
    );
  }
  return { unit };
}

function buildRegistry(): ReadonlyMap<string, ValueTypeEntry> {
  const registry = new Map<string, ValueTypeEntry>();
  for (const [file, data] of VALUE_TYPE_ENTRY_FILES) {
    const entry = parseValueTypeEntry(file, data);
    if (registry.has(entry.name)) {
      throw new ValueTypeEntryError(file, `'${entry.name}' is already declared by another entry`);
    }
    // A binding with no row in THIS host's table is a hard error, never a
    // skipped assertion: a type that cannot be asserted would silently exempt
    // every slot declaring it, converting a contract into a hole. The same class
    // of failure as an unrecognized `use` token degrading to the legacy reading.
    if (entry.binding !== undefined && !(entry.binding in VALUE_TYPE_BINDINGS)) {
      throw new ValueTypeEntryError(
        file,
        `binding '${entry.binding}' has no row in this runtime's table — a value type ` +
          `whose assertion cannot be produced would silently exempt every slot that declares it`,
      );
    }
    // A bound nothing can compare would silently admit every value.
    if (entry.parameters.some((p) => p.bound) && !VALUE_TYPE_BINDINGS[entry.binding!]?.compare) {
      throw new ValueTypeEntryError(
        file,
        `a parameter declares 'bound', but binding '${entry.binding}' has no ordering in this runtime`,
      );
    }
    registry.set(entry.name, entry);
  }
  // Defence in depth against the packaging mistake, because the failure it
  // produces is indistinguishable from an author's typo: every `x-telo-type`
  // becomes an unknown name, reported against manifests that are correct. The
  // build script refuses a missing source directory; this refuses the state that
  // would reach a user if some other path ever produced it.
  if (registry.size === 0) {
    throw new Error(
      "The value-type vocabulary is empty. `sdk/value-types/*.json` did not reach this " +
        "build — check the file allowlist of whatever packaged it. Continuing would report " +
        "every declared value type as an unknown name.",
    );
  }
  return registry;
}

/** Every declared value type, keyed by its `Telo.`-qualified name. */
export const VALUE_TYPES: ReadonlyMap<string, ValueTypeEntry> = buildRegistry();

/** The declared names, in entry order — what `telo cel types` and the generated
 *  docs section enumerate. */
export function valueTypeNames(): string[] {
  return [...VALUE_TYPES.keys()];
}

/** A read `x-telo-type` annotation: the type it names plus its type arguments. */
export interface ValueTypeSlot {
  /** The name exactly as written, which is also the canonical one — the
   *  vocabulary is closed, so there is nothing to resolve. */
  readonly name: string;
  /** The registry entry, or undefined when the name is not a declared type.
   *  Present separately from `name` so a diagnostic can report the name the
   *  author wrote rather than swallowing an unknown one. */
  readonly entry: ValueTypeEntry | undefined;
  /** Type arguments by parameter name. Each value is a schema node. */
  readonly args: Readonly<Record<string, unknown>>;
}

/**
 * Read the annotation off a schema node.
 *
 * Two spellings, one meaning: a bare name (`x-telo-type: Telo.Bytes`) and the
 * object form carrying arguments (`{ name: Telo.Stream, of: … }`). Returns
 * undefined when the node carries no annotation at all — an unknown NAME still
 * returns a slot, with `entry` undefined, because silently reading it as "no
 * value type" is the degrade this annotation replaced.
 */
export function readValueTypeSlot(schema: unknown): ValueTypeSlot | undefined {
  if (!isPlainObject(schema)) return undefined;
  const raw = schema[X_TELO_TYPE];
  if (raw === undefined) return undefined;

  if (typeof raw === "string") {
    return { name: raw, entry: VALUE_TYPES.get(raw), args: {} };
  }
  if (isPlainObject(raw)) {
    const name = typeof raw.name === "string" ? raw.name : "";
    const entry = VALUE_TYPES.get(name);
    const args: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(raw)) {
      if (key === "name") continue;
      // A host-entry or media-type argument is a token, a contained-entries argument a
      // list of paths and a bound a written value, never a schema.
      if (entry?.parameters.some((p) => (p.hostEntry || p.hostMediaType || p.hostContains || p.bound) && p.name === key)) {
        args[key] = value;
        continue;
      }
      // A bare NAME as an argument is sugar for a schema node carrying only that
      // annotation, so `of: Telo.Bytes` and `of: { x-telo-type: Telo.Bytes }`
      // are one thing. Normalized HERE, in the single reader, so no consumer
      // re-derives it — a comparator that saw the string form would compare a
      // string against a schema and quietly conclude nothing.
      args[key] = typeof value === "string" ? { [X_TELO_TYPE]: value } : value;
    }
    return { name, entry, args };
  }
  return { name: "", entry: undefined, args: {} };
}

/** The host-entry parameter of a slot's declared type, when it has one. */
export function hostEntryParameter(slot: ValueTypeSlot | undefined): ValueTypeParameter | undefined {
  return slot?.entry?.parameters.find((p) => p.hostEntry);
}

/** What a host-path slot says its path names — `file` or `directory` — or
 *  undefined when it says nothing (or something outside the vocabulary, which
 *  `X_TELO_TYPE_ARGUMENT_INVALID` reports). */
export function hostEntryOf(schema: unknown): HostEntryKind | undefined {
  const slot = readValueTypeSlot(schema);
  const parameter = hostEntryParameter(slot);
  const token = parameter ? slot!.args[parameter.name] : undefined;
  return (HOST_ENTRY_KINDS as readonly unknown[]).includes(token) ? (token as HostEntryKind) : undefined;
}

/** The host-media-type parameter of a slot's declared type, when it has one. */
export function hostMediaTypeParameter(slot: ValueTypeSlot | undefined): ValueTypeParameter | undefined {
  return slot?.entry?.parameters.find((p) => p.hostMediaType);
}

/** The media type a host-path slot says its file holds, or undefined when it says
 *  nothing (or names one with no signature, which `X_TELO_TYPE_ARGUMENT_INVALID`
 *  reports). */
export function hostMediaTypeOf(schema: unknown): string | undefined {
  const slot = readValueTypeSlot(schema);
  const parameter = hostMediaTypeParameter(slot);
  const token = parameter ? slot!.args[parameter.name] : undefined;
  return typeof token === "string" && Object.hasOwn(parameter!.signatures!, token) ? token : undefined;
}

/** The host-contains parameter of a slot's declared type, when it has one. */
export function hostContainsParameter(slot: ValueTypeSlot | undefined): ValueTypeParameter | undefined {
  return slot?.entry?.parameters.find((p) => p.hostContains);
}

/**
 * Why an entry of a host-contains argument is not one, or undefined when it is: a
 * relative path of `/`-separated segments, none empty, `.` or `..`, holding no
 * backslash or colon — a spelling every host joins onto a directory the same way.
 */
export function hostContainedEntryRefusal(entry: unknown): string | undefined {
  if (typeof entry !== "string" || entry.length === 0) return "must be a non-empty string";
  if (entry.includes("\\") || entry.includes(":")) return "must hold no '\\' or ':'";
  if (entry.startsWith("/")) return "must be relative, with no leading '/'";
  if (entry.split("/").some((segment) => segment === "" || segment === "." || segment === "..")) {
    return "must have no empty, '.' or '..' segment";
  }
  return undefined;
}

/**
 * Why a host-contains argument is not one — not a non-empty list, an entry
 * {@link hostContainedEntryRefusal} refuses, or an entry twice — or undefined.
 */
export function hostContainsArgumentRefusal(argument: unknown): string | undefined {
  if (!Array.isArray(argument) || argument.length === 0) return "must be a non-empty list of relative paths";
  for (const [i, entry] of argument.entries()) {
    const refusal = hostContainedEntryRefusal(entry);
    if (refusal) return `[${i}] ${JSON.stringify(entry)} ${refusal}`;
    if (argument.indexOf(entry) !== i) return `[${i}] ${JSON.stringify(entry)} is listed twice`;
  }
  return undefined;
}

/** The entries a host-path slot says its directory holds (`contains: [index.html]`),
 *  or undefined when it says nothing (or something malformed, which
 *  `X_TELO_TYPE_ARGUMENT_INVALID` reports). */
export function hostContainsOf(schema: unknown): readonly string[] | undefined {
  const slot = readValueTypeSlot(schema);
  const parameter = hostContainsParameter(slot);
  const argument = parameter ? slot!.args[parameter.name] : undefined;
  if (argument === undefined || hostContainsArgumentRefusal(argument) !== undefined) return undefined;
  return argument as string[];
}

/** How many leading bytes decide every media type of every value type: what a
 *  reader of a file's head reads. */
export const HOST_MEDIA_HEAD_LENGTH: number = Math.max(
  0,
  ...[...VALUE_TYPES.values()].flatMap((entry) =>
    entry.parameters.flatMap((p) => Object.values(p.signatures ?? {}).flat().map((signature) => signature.length)),
  ),
);

function carries(head: Uint8Array, signatures: readonly MediaSignature[]): boolean {
  return signatures.some(
    (signature) =>
      head.length >= signature.length && signature.every((byte, i) => byte === null || head[i] === byte),
  );
}

/** A file's head that does not carry the media type its slot declares. */
export interface HostMediaTypeMismatch {
  readonly declared: string;
  /** The media type of the slot's vocabulary the head does carry, or undefined
   *  when it carries none of them. */
  readonly found: string | undefined;
}

/**
 * Judge a file's leading bytes against the media type a host-path node declares:
 * undefined when it declares none or the head carries it, else what was found.
 */
export function hostMediaTypeMismatch(schema: unknown, head: Uint8Array): HostMediaTypeMismatch | undefined {
  const declared = hostMediaTypeOf(schema);
  if (declared === undefined) return undefined;
  const signatures = hostMediaTypeParameter(readValueTypeSlot(schema))!.signatures!;
  if (carries(head, signatures[declared]!)) return undefined;
  const found = Object.keys(signatures).find((mediaType) => carries(head, signatures[mediaType]!));
  return { declared, found };
}

/** The entry a schema node declares, or undefined. The common read. */
export function valueTypeOf(schema: unknown): ValueTypeEntry | undefined {
  return readValueTypeSlot(schema)?.entry;
}

/** True when this node declares a value type at all (known or not). */
export function isValueTypeSlot(schema: unknown): boolean {
  return readValueTypeSlot(schema) !== undefined;
}

/** True when the node declares a `live` type, so its value is exempt from
 *  validation — never traversed, never asserted. Typing is unaffected. */
export function isLiveSlot(schema: unknown): boolean {
  return valueTypeOf(schema)?.live === true;
}

/** True when the node declares a type represented as a runtime instance —
 *  the values a manifest literal is only ever decoded into, never is. */
export function isInstanceSlot(schema: unknown): boolean {
  return valueTypeOf(schema)?.representation === "instance";
}

/**
 * The schema of what iterating a value at this slot yields, or undefined when
 * the slot declares no value type, or one with no element parameter.
 *
 * The whole point of reading it from the entry is that no consumer names a type:
 * a future iterable value type is covered by declaring `element` on its own
 * parameter, with nothing to change here or in the analyzer. An element
 * parameter left unsupplied means *any*, exactly as every other omitted argument
 * does, so an unparameterized use degrades to permissive rather than to nothing.
 */
export function elementSchemaOf(schema: unknown): unknown | undefined {
  const slot = readValueTypeSlot(schema);
  const parameter = slot?.entry?.parameters.find((p) => p.element);
  if (!parameter) return undefined;
  return slot!.args[parameter.name] ?? {};
}

/** The binding row for a schema node's declared type, or undefined when it
 *  declares none / declares a `json` one. */
export function bindingOf(schema: unknown): ValueTypeBinding | undefined {
  const binding = valueTypeOf(schema)?.binding;
  return binding === undefined ? undefined : VALUE_TYPE_BINDINGS[binding];
}

/** The stand-in for a CEL leaf at this slot, or undefined when the slot declares
 *  no instance type (ordinary JSON, so the schema's own shape decides) or a live
 *  one (nothing validates it, so nothing has to satisfy anything). */
export function valueTypePlaceholder(schema: unknown): unknown | undefined {
  return bindingOf(schema)?.placeholder?.();
}

/**
 * The CEL type a value at this slot carries.
 *
 * A `json` representation carries its own NAME as a nominal brand — which is the
 * whole point of one, since a `Telo.TcpPort` and a `Telo.UdpPort` are structurally
 * identical. An `instance` carries whatever its binding says.
 */
export function celTypeOfValueType(entry: ValueTypeEntry): string {
  if (entry.representation === "json") return entry.celType ?? entry.name;
  const binding = VALUE_TYPE_BINDINGS[entry.binding!];
  return binding!.celType;
}

/** The `fromHost` anchor of the value type a schema node declares — present
 *  exactly when the slot holds a host path — or undefined. */
export function hostAnchorOf(schema: unknown): string | undefined {
  return valueTypeOf(schema)?.fromHost;
}

/** The plain encoding of the value type a schema node declares, or undefined
 *  when it declares none, a `json` one, or a `live` one. */
export function plainEncodingOf(schema: unknown): PlainEncoding | undefined {
  const encoding = valueTypeOf(schema)?.encoding;
  return encoding === undefined ? undefined : PLAIN_ENCODINGS[encoding];
}

/** What text arriving from outside at this slot holds: the instance it decodes
 *  to, or the text unchanged when the slot declares no plain encoding or the text
 *  is not in it — which the slot's assertion then refuses. The one leaf rule
 *  every decoding walk applies. */
export function decodePlainText(schema: unknown, text: string): unknown {
  const decoded = plainEncodingOf(schema)?.decode(text);
  return decoded === undefined ? text : decoded;
}

/** What a JSON number arriving from outside at this slot holds: the instance its type's
 *  integer form reads it as, or the number unchanged when the slot declares no integer
 *  form or the number is not an integer that form reads — which the slot's assertion
 *  then refuses. Only an integer exact in a double counts, so every runtime reads the
 *  same set; a wider one is already some other integer. The leaf rule every decoding
 *  walk applies to a number. */
export function decodePlainInteger(schema: unknown, value: number): unknown {
  const entry = valueTypeOf(schema);
  if (!entry?.integerForm || !Number.isSafeInteger(value)) return value;
  const decoded = PLAIN_ENCODINGS[entry.encoding!]?.decode(`${value}${entry.integerForm.unit}`);
  return decoded === undefined ? value : decoded;
}

/** A value of `entry` as it is written outside: its encoding's text, or an integer read
 *  through its integer form — or undefined when the written value reads as neither. */
function decodeWritten(entry: ValueTypeEntry, written: unknown): unknown {
  const encoding = entry.encoding === undefined ? undefined : PLAIN_ENCODINGS[entry.encoding];
  if (!encoding) return undefined;
  if (typeof written === "string") return encoding.decode(written);
  if (typeof written === "number" && entry.integerForm && Number.isSafeInteger(written)) {
    return encoding.decode(`${written}${entry.integerForm.unit}`);
  }
  return undefined;
}

/** One bound a slot declares: the parameter, its argument as written, and the value it
 *  reads as. */
export interface ValueTypeBoundArgument {
  readonly parameter: string;
  readonly bound: ValueTypeBound;
  readonly written: unknown;
  readonly value: unknown;
}

/**
 * The bounds a slot's annotation states, each argument read through its type's own
 * encoding. A bound whose argument does not read is left out — the analyzer reports it
 * (`X_TELO_TYPE_ARGUMENT_INVALID`) where it is written — so `invalid` lists those.
 */
export function valueTypeBoundsOf(slot: ValueTypeSlot | undefined): {
  bounds: ValueTypeBoundArgument[];
  invalid: string[];
} {
  const bounds: ValueTypeBoundArgument[] = [];
  const invalid: string[] = [];
  for (const parameter of slot?.entry?.parameters ?? []) {
    if (!parameter.bound || !(parameter.name in slot!.args)) continue;
    const written = slot!.args[parameter.name];
    const value = decodeWritten(slot!.entry!, written);
    if (value === undefined) invalid.push(parameter.name);
    else bounds.push({ parameter: parameter.name, bound: parameter.bound, written, value });
  }
  return { bounds, invalid };
}

/** Whether `value` holds a bound read from what was written — the comparison the
 *  `x-telo-type` keyword emits into a validator, by the type's name so a cached
 *  validator reaches it again. A bound that does not read admits every value: it is
 *  reported where it is written, and the keyword never emits a call for one. */
export function valueTypeBoundHolds(
  typeName: string,
  bound: ValueTypeBound,
  written: unknown,
  value: unknown,
): boolean {
  const entry = VALUE_TYPES.get(typeName);
  const compare = entry?.binding === undefined ? undefined : VALUE_TYPE_BINDINGS[entry.binding]?.compare;
  if (!entry || !compare) return true;
  const limit = decodeWritten(entry, written);
  if (limit === undefined) return true;
  const order = compare(value, limit);
  switch (bound) {
    case "minimum":
      return order >= 0;
    case "maximum":
      return order <= 0;
    case "exclusiveMinimum":
      return order > 0;
    case "exclusiveMaximum":
      return order < 0;
  }
}

const BOUND_WORDS: Readonly<Record<ValueTypeBound, string>> = {
  minimum: "at least",
  maximum: "at most",
  exclusiveMinimum: "greater than",
  exclusiveMaximum: "less than",
};

/** How a slot's bounds read to an author (`at least 0s and at most 1h`), each limit in
 *  its type's own encoding — or the empty string when it states none. */
export function valueTypeBoundsText(slot: ValueTypeSlot | undefined): string {
  const encoding =
    slot?.entry?.encoding === undefined ? undefined : PLAIN_ENCODINGS[slot.entry.encoding];
  if (!encoding) return "";
  return valueTypeBoundsOf(slot)
    .bounds.map(({ bound, value }) => `${BOUND_WORDS[bound]} ${encoding.encode(value)}`)
    .join(" and ");
}

/** Why `value` — a value of the slot's type — is outside the slot's bounds
 *  (`must be a Telo.Duration greater than 0s, not 0s`), or undefined when it is within
 *  them (or is no value of the type, which the type itself refuses). */
export function valueTypeBoundRefusal(slot: ValueTypeSlot | undefined, value: unknown): string | undefined {
  const entry = slot?.entry;
  const binding = entry?.binding === undefined ? undefined : VALUE_TYPE_BINDINGS[entry.binding];
  if (!entry || !binding?.holds(value)) return undefined;
  const missed = valueTypeBoundsOf(slot).bounds.some(
    ({ bound, written }) => !valueTypeBoundHolds(entry.name, bound, written, value),
  );
  if (!missed) return undefined;
  return `must be a ${entry.name} ${valueTypeBoundsText(slot)}, not ${PLAIN_ENCODINGS[entry.encoding!]!.encode(value)}`;
}

/** How a slot's integer form is described to an author, or nothing when it has none —
 *  beside the encoding's own form wherever a refusal names what may be written. */
export function integerFormText(entry: ValueTypeEntry): string | undefined {
  return entry.integerForm && `an integer, read as that many ${entry.integerForm.unit}`;
}

/** The members of the value type a schema node declares, or undefined when it declares
 *  none or a type without members. */
export function membersOf(schema: unknown): Readonly<Record<string, Readonly<Record<string, unknown>>>> | undefined {
  return valueTypeOf(schema)?.members;
}

/** The members an entry marks `x-telo-sensitive: true` — what is redacted of a value. */
export function sensitiveMembersOf(entry: ValueTypeEntry): string[] {
  return Object.entries(entry.members ?? {})
    .filter(([, schema]) => schema["x-telo-sensitive"] === true)
    .map(([member]) => member);
}

/** Each declared type with members, by the CEL type its values carry. */
const MEMBERS_ENTRIES: ReadonlyMap<string, ValueTypeEntry> = new Map(
  [...VALUE_TYPES.values()]
    .filter((entry) => entry.members !== undefined)
    .map((entry) => [celTypeOfValueType(entry), entry] as const),
);

/** The entry a value is an instance of, where its type declares members — read off the
 *  value's own type key. */
export function membersEntryOfValue(value: unknown): ValueTypeEntry | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const key = celTypeNameOf(value);
  return key === undefined ? undefined : MEMBERS_ENTRIES.get(key);
}

/** The sensitive members a value of a type declaring members holds, as their texts. */
function sensitiveTextsHeld(value: unknown, entry: ValueTypeEntry): string[] {
  return sensitiveMembersOf(entry)
    .map((member) => (value as Record<string, unknown>)[member])
    .filter((text): text is string => typeof text === "string" && text.length > 0);
}

/**
 * Whether a value holds a member its type's entry marks `x-telo-sensitive` (a URL holding
 * a password) — what every observability writer asks before writing a value, wherever it
 * was built. Read from the entry, never from a type name.
 */
export function holdsSensitiveMember(value: unknown): boolean {
  const entry = membersEntryOfValue(value);
  return entry !== undefined && sensitiveTextsHeld(value, entry).length > 0;
}

/**
 * The texts that must never be printed of a value whose type declares members: its whole
 * text, and each sensitive member it holds — or nothing, when it holds none. A value of a
 * type with no sensitive member is not secret by its type.
 */
export function redactedTextsOf(value: unknown): string[] {
  const entry = membersEntryOfValue(value);
  if (!entry) return [];
  const held = sensitiveTextsHeld(value, entry);
  if (held.length === 0) return [];
  return [PLAIN_ENCODINGS[entry.encoding!]!.encode(value), ...held];
}

/** The CEL type a brand degrades to where the consuming slot declares none —
 *  gradual typing, so a `Telo.TcpPort` flows freely into a plain integer field.
 *  Undefined for an `instance`, which has no base to fall back to. */
export function celBaseOfValueType(entry: ValueTypeEntry): string | undefined {
  return entry.representation === "json" ? CEL_TYPE_FOR_BASE[entry.base!] : undefined;
}

/** Every `json` representation's CEL brand → the base type it refines. The
 *  gradual-typing table, derived rather than hand-written. An entry declaring a
 *  `celType` is not a brand: its values carry that CEL type itself. */
export function valueBrandBases(): Record<string, string> {
  const out: Record<string, string> = {};
  for (const entry of VALUE_TYPES.values()) {
    if (entry.celType !== undefined) continue;
    const base = celBaseOfValueType(entry);
    if (base !== undefined) out[entry.name] = base;
  }
  return out;
}

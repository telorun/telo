/**
 * The plain JSON writer — what every boundary read OUTSIDE Telo writes.
 *
 * A transport body, a log line, a debug-wire payload or a CLI document is read by
 * something that is not a Telo runtime, so it gets no type tags: each CEL value
 * is written as the one plain form its type declares, keyed on the VALUE, and a
 * reader recovers the type from the schema it was promised. The typed frame
 * (`typed-frame.ts`) is the other half, for readers that are a Telo runtime.
 *
 * - a timestamp, a duration, bytes and a value of a type declaring `members` (a URL)
 *   are their plain encoding's text ({@link PLAIN_ENCODINGS});
 * - a `uint` is its decimal digits, as an int64 is;
 * - NaN and ±Infinity are the strings `"NaN"`, `"Infinity"` and `"-Infinity"` —
 *   JSON has no number for them, and these are the spellings the protobuf JSON
 *   mapping (and so OTLP/JSON) uses; a negative zero is `0`, as RFC 8785 writes
 *   it;
 * - a map whose keys are not strings is an object keyed by each key's text
 *   (`1`, `true`), the protobuf JSON rule for map keys. Two keys with one text
 *   cannot both be written and are refused rather than one silently dropped.
 *   **A map is a `CelMap`** — the value domain's own container, keyed by each
 *   key's typed value; a host `Map` is not one and is left to the serializer,
 *   which is what the typed frame refuses by name.
 *
 * Anything outside the CEL value domain is left for the serializer, so a host
 * object keeps its own `toJSON` — this writer adds forms, it does not narrow what
 * a boundary accepts.
 */
import { isCelDuration, isCelMap, isCelRecord, isCelTimestamp, isCelUint } from "./cel-value-identity.js";
import { hostValueOf } from "./cel-host-value.js";
import { InvokeError } from "./invoke-error.js";
import { PLAIN_ENCODINGS, requirePlainEncoding } from "./plain-encoding.js";
import { membersEntryOfValue, plainEncodingOf, valueTypeOf, X_TELO_TYPE } from "./value-type.js";
import { parseCanonicalTypeSchemaId } from "./type-schema-ref.js";

const bytesEncoding = requirePlainEncoding("base64url", "The plain JSON writer");
const timestampEncoding = requirePlainEncoding("rfc3339", "The plain JSON writer");
const durationEncoding = requirePlainEncoding("cel-duration", "The plain JSON writer");

/**
 * The plain form of a CEL scalar JSON cannot carry as itself, or `undefined` when
 * `value` is not one — a string, a finite number, a boolean, a container or a
 * host object is already its own form. A `uint` becomes a `bigint`, which every
 * JSON boundary in a Telo process writes as its exact digits.
 */
export function plainScalar(value: unknown): string | number | bigint | undefined {
  if (typeof value === "number") {
    if (Number.isNaN(value)) return "NaN";
    if (value === Number.POSITIVE_INFINITY) return "Infinity";
    if (value === Number.NEGATIVE_INFINITY) return "-Infinity";
    return Object.is(value, -0) ? 0 : undefined;
  }
  if (typeof value !== "object" || value === null) return undefined;
  if (isCelUint(value)) return value.value;
  if (isCelDuration(value)) return durationEncoding.encode(value);
  if (isCelTimestamp(value)) return timestampEncoding.encode(value);
  if (value instanceof Uint8Array) return bytesEncoding.encode(value);
  const members = membersEntryOfValue(value);
  if (members) return PLAIN_ENCODINGS[members.encoding!]!.encode(value);
  return undefined;
}

/** The text a map key is written under: a string as itself, an int or uint as
 *  its digits, a bool as `true` / `false`. */
export function plainMapKey(key: unknown): string {
  if (typeof key === "string") return key;
  if (typeof key === "bigint" || typeof key === "boolean") return String(key);
  if (isCelUint(key)) return String(key.value);
  throw new InvokeError(
    "ERR_PLAIN_JSON_UNWRITABLE",
    `Cannot write a map key that is ${typeof key === "number" ? `the number ${key}` : typeof key} as plain JSON; a CEL map key is an int, uint, bool or string.`,
  );
}

/**
 * `value` with every CEL value JSON cannot carry replaced by its plain form, and
 * every `Map` by an object — a tree any JSON serializer writes correctly, a
 * schema-driven one included. Containers are copied only where something inside
 * them changed.
 */
export function toPlainJson(value: unknown): unknown {
  return walk(value, []);
}

function walk(value: unknown, ancestors: object[]): unknown {
  const scalar = plainScalar(value);
  if (scalar !== undefined) return scalar;
  if (typeof value !== "object" || value === null) return value;
  if (ancestors.includes(value)) {
    throw new InvokeError("ERR_PLAIN_JSON_UNWRITABLE", "Cannot write a value that contains itself as plain JSON.");
  }
  ancestors.push(value);
  try {
    if (Array.isArray(value)) {
      let copy: unknown[] | undefined;
      value.forEach((item, index) => {
        const written = walk(item, ancestors);
        if (written !== item) (copy ??= value.slice())[index] = written;
      });
      return copy ?? value;
    }
    if (isCelMap(value)) {
      const out: Record<string, unknown> = {};
      for (const { key, value: item } of value.entries.values()) {
        const text = plainMapKey(key);
        if (Object.prototype.hasOwnProperty.call(out, text)) {
          throw new InvokeError(
            "ERR_PLAIN_JSON_UNWRITABLE",
            `Cannot write a map as plain JSON: two of its keys are written as '${text}'.`,
          );
        }
        Object.defineProperty(out, text, {
          value: walk(item, ancestors),
          enumerable: true,
          writable: true,
          configurable: true,
        });
      }
      return out;
    }
    // The value domain decides, not the prototype: a branded value (an optional, a type, a
    // host's own named type) is a PLAIN object, so a prototype test would rebuild it
    // without its brand — the one regression a string type key can cause, and a silent one.
    if (!isCelRecord(value)) return value;
    let copy: Record<string, unknown> | undefined;
    for (const [key, item] of Object.entries(value)) {
      const written = walk(item, ancestors);
      if (written !== item) (copy ??= { ...(value as Record<string, unknown>) })[key] = written;
    }
    return copy ?? value;
  } finally {
    ancestors.pop();
  }
}

/** JSON text of `value` in the plain form, independent of whether the process
 *  has installed the kernel's `BigInt` JSON form. */
export function writePlainJson(value: unknown, space?: number): string {
  return JSON.stringify(
    toPlainJson(value),
    function (this: Record<string, unknown>, key, item) {
      const source = this[key];
      return typeof source === "bigint" ? rawJson(source.toString()) : item;
    },
    space,
  );
}

function rawJson(text: string): unknown {
  const raw = (JSON as unknown as { rawJSON?: (text: string) => unknown }).rawJSON;
  if (!raw) throw new Error("Writing a 64-bit integer as plain JSON needs JSON.rawJSON, which this runtime lacks.");
  return raw(text);
}

const SCHEMA_MAPS = ["properties", "patternProperties", "$defs", "definitions", "dependentSchemas"] as const;
const SCHEMA_LISTS = ["anyOf", "oneOf", "allOf", "prefixItems"] as const;
const SCHEMA_NODES = [
  "items",
  "additionalProperties",
  "additionalItems",
  "contains",
  "not",
  "if",
  "then",
  "else",
  "propertyNames",
  "unevaluatedProperties",
  "unevaluatedItems",
] as const;

/**
 * One schema node in its PLAIN JSON form — the one definition of what a value type
 * stands as where its values are written as JSON, read from the value-type entries:
 *
 * - a non-live instance is its entry's `plainSchema` (the schema of the text its
 *   encoding writes), keeping the node's other keywords (title, description);
 * - a `json` type is its `base` — the written `type` kept where there is one —
 *   with `format: uint64` where its values are CEL uints;
 * - a live type is left as written.
 *
 * Either way `x-telo-type` and its arguments (a bound included) are dropped, and
 * `child` answers the plain form of each sub-schema the node holds. A node is
 * returned by identity wherever nothing beneath it changes, so the form is
 * idempotent and an unchanged schema costs no allocation.
 */
export function plainSchemaNode<T>(schema: T, child: (sub: unknown) => unknown): T {
  if (!isCelRecord(schema)) return schema;
  const node = schema as Record<string, unknown>;
  const entry = valueTypeOf(node);
  if (entry && !entry.live) {
    const { [X_TELO_TYPE]: annotation, ...rest } = node;
    const plain =
      entry.representation === "instance"
        ? { ...rest, ...entry.plainSchema }
        : { ...rest, type: rest.type ?? entry.base, ...(entry.celType === "uint" ? { format: "uint64" } : {}) };
    return plainChildren(plain, child) as T;
  }
  return plainChildren(node, child) as T;
}

/**
 * The schema a reader outside Telo is given for a slot: {@link plainSchemaNode} at
 * every depth. A `$ref` is left as it is (see {@link plainSchemaWithShapes} to
 * follow one). Returns `schema` itself when no node changes.
 */
export function plainSchemaOf<T>(schema: T): T {
  return plainNode(schema, undefined);
}

/**
 * {@link plainSchemaOf} over a CEL value — what the catalog's `plainSchema(map)`
 * answers: the argument crosses the host seam ({@link hostValueOf}) and the plain
 * form is a map a CEL expression reads.
 */
export function plainSchemaOfValue(value: unknown): unknown {
  return plainSchemaOf(hostValueOf(value));
}

/** The named shape a `$ref` names — its base, without a fragment — or
 *  undefined when the reference names none. */
export type PlainShapeLookup = (ref: string) => Record<string, unknown> | undefined;

/** A slot's plain schema with the named shapes it references. */
export interface PlainSchemaWithShapes<T> {
  readonly schema: T;
  /** Every named shape the schema reaches, keyed by the `$id` each reference
   *  now names: a shape reaching a plain-encoded node as its plain twin, any
   *  other as it is. */
  readonly shapes: Readonly<Record<string, Record<string, unknown>>>;
  /** Whether the slot, or a shape it reaches, holds a node with a plain
   *  encoding — whether it reads anything from its plain encoding. */
  readonly decodes: boolean;
}

/**
 * {@link plainSchemaOf}, following every `$ref` `lookup` answers. A named shape
 * that reaches a node with a plain encoding — itself or through a shape it
 * references — gets one plain twin under `<shape id>/plain`, and every
 * reference to it names the twin, so a recursive shape stays a reference; any
 * other shape is referenced by its id. Every `x-telo-*` annotation is left out
 * of what it returns, since no reader outside Telo applies one. A shape's id is its `$id`, else the
 * canonical `telo:<Module>/<Type>` a reference names it by, else
 * `telo-ref:<the reference, percent-encoded>`. Each shape is read once.
 */
export function plainSchemaWithShapes<T>(schema: T, lookup: PlainShapeLookup): PlainSchemaWithShapes<T> {
  interface Shape {
    readonly bases: string[];
    readonly schema: Record<string, unknown>;
    readonly referrers: Set<Shape | undefined>;
    reaches: boolean;
  }
  const byBase = new Map<string, Shape | undefined>();
  const bySchema = new Map<object, Shape>();
  const pending: Shape[] = [];
  const shapeOf = (ref: string): Shape | undefined => {
    const base = ref.split("#")[0]!;
    if (base === "") return undefined;
    if (byBase.has(base)) return byBase.get(base);
    const found = lookup(base);
    let shape = found && bySchema.get(found);
    if (found && !shape) {
      shape = { bases: [], schema: found, referrers: new Set(), reaches: false };
      bySchema.set(found, shape);
      pending.push(shape);
    }
    shape?.bases.push(base);
    byBase.set(base, shape);
    return shape;
  };
  // Whether `document` holds a plain-encoded node itself; every shape it
  // references records it (undefined for the slot's own schema) as a referrer.
  const holdsPlain = (document: unknown, holder: Shape | undefined): boolean => {
    let found = false;
    eachSchemaNode(document, (node) => {
      if (plainEncodingOf(node)) {
        found = true;
        return false;
      }
      if (typeof node.$ref === "string") shapeOf(node.$ref)?.referrers.add(holder);
      return true;
    });
    return found;
  };

  let rootReaches = holdsPlain(schema, undefined);
  const reaching: Shape[] = [];
  for (let shape = pending.shift(); shape; shape = pending.shift()) {
    if (holdsPlain(shape.schema, shape)) reaching.push(shape);
  }
  for (const shape of reaching) shape.reaches = true;
  for (let shape = reaching.shift(); shape; shape = reaching.shift()) {
    for (const referrer of shape.referrers) {
      if (referrer === undefined) rootReaches = true;
      else if (!referrer.reaches) {
        referrer.reaches = true;
        reaching.push(referrer);
      }
    }
  }
  // A shape is named by its own `$id`, else by a canonical id a reference
  // names it by, else by the first reference's text — kept free of a URI
  // authority, which a validator would normalize away from the reference.
  const ids = new Map<Shape, string>();
  for (const shape of bySchema.values()) {
    const own = shape.schema.$id;
    const canonical = shape.bases.find((base) => parseCanonicalTypeSchemaId(base));
    const id = typeof own === "string" ? own : (canonical ?? `telo-ref:${encodeURIComponent(shape.bases[0]!)}`);
    ids.set(shape, shape.reaches ? `${id}/plain` : id);
  }
  const idOf = (shape: Shape) => ids.get(shape)!;
  const rewrite = (ref: string): string | undefined => {
    const target = shapeOf(ref);
    if (!target) return undefined;
    const hash = ref.indexOf("#");
    return `${idOf(target)}${hash < 0 ? "" : ref.slice(hash)}`;
  };
  const documents: Record<string, Record<string, unknown>> = {};
  for (const shape of bySchema.values()) {
    documents[idOf(shape)] = { ...plainNode(shape.schema, rewrite), $id: idOf(shape) };
  }
  return { schema: plainNode(schema, rewrite), shapes: documents, decodes: rootReaches };
}

/** Calls `visit` on every schema node under `schema`, descending only where
 *  `visit` answers true. */
function eachSchemaNode(schema: unknown, visit: (node: Record<string, unknown>) => boolean): void {
  if (typeof schema !== "object" || schema === null || Array.isArray(schema)) return;
  const node = schema as Record<string, unknown>;
  if (!visit(node)) return;
  for (const key of SCHEMA_NODES) eachSchemaNode(node[key], visit);
  for (const key of SCHEMA_LISTS) {
    const list = node[key];
    if (Array.isArray(list)) for (const item of list) eachSchemaNode(item, visit);
  }
  for (const key of SCHEMA_MAPS) {
    const map = node[key];
    if (typeof map === "object" && map !== null && !Array.isArray(map)) {
      for (const child of Object.values(map)) eachSchemaNode(child, visit);
    }
  }
  if (Array.isArray(node.items)) for (const item of node.items) eachSchemaNode(item, visit);
}

function plainNode<T>(schema: T, rewrite: ((ref: string) => string | undefined) | undefined): T {
  const step = (sub: unknown): unknown => {
    const plain = plainSchemaNode(sub, step);
    if (!rewrite || !isCelRecord(plain)) return plain;
    const node = plain as Record<string, unknown>;
    let copy: Record<string, unknown> | undefined;
    for (const key of Object.keys(node)) {
      if (key.startsWith("x-telo-")) delete (copy ??= { ...node })[key];
    }
    if (typeof node.$ref === "string") {
      const ref = rewrite(node.$ref);
      if (ref !== undefined && ref !== node.$ref) (copy ??= { ...node }).$ref = ref;
    }
    return copy ?? node;
  };
  return step(schema) as T;
}

/** `node` with each sub-schema replaced by what `child` answers for it, copied only
 *  where one changes. */
function plainChildren(node: Record<string, unknown>, child: (sub: unknown) => unknown): Record<string, unknown> {
  let copy: Record<string, unknown> | undefined;
  const set = (key: string, next: unknown) => {
    if (next !== node[key]) (copy ??= { ...node })[key] = next;
  };
  const mapList = (list: unknown[]) => {
    const mapped = list.map(child);
    return mapped.some((item, index) => item !== list[index]) ? mapped : list;
  };
  for (const key of SCHEMA_NODES) {
    const held = node[key];
    if (held === undefined) continue;
    set(key, Array.isArray(held) ? (key === "items" ? mapList(held) : held) : child(held));
  }
  for (const key of SCHEMA_LISTS) {
    const list = node[key];
    if (Array.isArray(list)) set(key, mapList(list));
  }
  for (const key of SCHEMA_MAPS) {
    const map = node[key];
    if (!isCelRecord(map)) continue;
    let mapCopy: Record<string, unknown> | undefined;
    for (const [name, held] of Object.entries(map)) {
      const next = child(held);
      if (next !== held) (mapCopy ??= { ...map })[name] = next;
    }
    if (mapCopy) set(key, mapCopy);
  }
  return copy ?? node;
}

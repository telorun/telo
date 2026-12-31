/**
 * The schema of an RFC 7396 merge-patch document of a schema — what the
 * `mergePatch` operator of `x-telo-synthesized-schema` yields
 * (`synthesized-schema.ts`).
 *
 * An object node keeps its members, each becoming its own patch or `null`
 * (`properties`, `patternProperties`, an `additionalProperties` schema), stays
 * closed where it was, keeps `propertyNames` and drops what a partial document
 * cannot meet (`required`, `minProperties`, `maxProperties`, `dependencies`,
 * `dependentRequired`, `dependentSchemas`, `if` / `then` / `else`, `not`). A
 * union becomes the `anyOf` of its branches' patches, an `allOf` the `allOf` of
 * its parts'. An array, a node naming an `x-telo-type` and every other leaf is
 * replaced whole, so it is kept as written. `default` is removed at every depth,
 * so a validator filling defaults never adds a member the patch did not send.
 *
 * A `$ref` is followed: each node a reference reaches becomes one entry of the
 * result's `$defs`, so a recursive shape terminates. A named shape a node kept
 * whole references stays that reference; a local one is copied into `$defs`. A
 * reference that cannot be followed is dropped, so its node admits what its
 * other keywords do — doubt never refuses.
 *
 * Browser-safe: no Node built-ins.
 */
import { parseCanonicalTypeSchemaId } from "@telorun/sdk";
import {
  resolveSchemaReference,
  schemaReferenceParts,
  type NamedShapeLookup,
  type SchemaReferenceTarget,
} from "./schema-reference.js";

type Schema = Record<string, any>;

const isSchema = (node: unknown): node is Schema => !!node && typeof node === "object" && !Array.isArray(node);

/** Keywords holding one schema, a map of schemas, or a list of schemas. */
const ONE = new Set([
  "additionalItems",
  "contains",
  "not",
  "if",
  "then",
  "else",
  "additionalProperties",
  "propertyNames",
  "unevaluatedProperties",
  "unevaluatedItems",
]);
const MAP = new Set(["properties", "patternProperties", "dependentSchemas", "$defs", "definitions", "dependencies"]);
const LIST = new Set(["allOf", "anyOf", "oneOf", "prefixItems"]);

/** A schema being built, asking for each entry of the result's `$defs` where it first
 *  names one: the entry is built before the schema goes on, so entries are named in the
 *  order a reader meets them. */
type Building<T> = Generator<{ readonly key: string; readonly entry: Building<Schema> }, T, void>;

/** `node` with every schema it holds mapped by `child` and every other
 *  keyword's value copied; `skip` names keywords left out. */
function* mapSubschemas(node: Schema, child: (value: unknown) => Building<unknown>, skip: ReadonlySet<string>): Building<Schema> {
  const out: Schema = {};
  const each = function* (list: readonly unknown[]): Building<unknown[]> {
    const mapped: unknown[] = [];
    for (const value of list) mapped.push(yield* child(value));
    return mapped;
  };
  for (const [key, value] of Object.entries(node)) {
    if (skip.has(key)) continue;
    if (ONE.has(key) || (key === "items" && !Array.isArray(value))) out[key] = yield* child(value);
    else if (LIST.has(key) || key === "items") out[key] = Array.isArray(value) ? yield* each(value) : value;
    else if (MAP.has(key) && isSchema(value)) {
      // A `dependencies` entry may be a list of names, which is data.
      const map: [string, unknown][] = [];
      for (const [name, v] of Object.entries(value)) map.push([name, Array.isArray(v) ? [...v] : yield* child(v)]);
      out[key] = Object.fromEntries(map);
    } else out[key] = structuredClone(value);
  }
  return out;
}

/** What a reference names, where a whole copy keeps the reference as written:
 *  a named shape, which stays one document wherever it is read. */
const namesShape = (ref: string): boolean => schemaReferenceParts(ref).shape !== undefined;

/** Every local `#/$defs/<from>` reference in `schema` renamed to `<to>`. */
export function renameDefinitions(schema: unknown, renames: ReadonlyMap<string, string>): unknown {
  function* renamed(node: unknown): Building<unknown> {
    if (!isSchema(node)) return node;
    const out = yield* mapSubschemas(node, renamed, new Set());
    if (typeof out.$ref === "string" && out.$ref.startsWith("#/$defs/")) {
      const [head, ...rest] = out.$ref.slice("#/$defs/".length).split("/");
      const to = renames.get(unescapeSegment(head!));
      if (to !== undefined) out.$ref = ["#/$defs", escapeSegment(to), ...rest].join("/");
    }
    return out;
  }
  // It names no entry, so it is built in one step.
  return renamed(schema).next().value;
}

const escapeSegment = (segment: string): string => segment.replace(/~/g, "~0").replace(/\//g, "~1");
const unescapeSegment = (segment: string): string => segment.replace(/~1/g, "/").replace(/~0/g, "~");

const typesOf = (node: Schema): readonly string[] | undefined =>
  typeof node.type === "string" ? [node.type] : Array.isArray(node.type) ? node.type : undefined;

const OBJECT_KEYWORDS = [
  "properties",
  "additionalProperties",
  "patternProperties",
  "propertyNames",
  "required",
  "minProperties",
  "maxProperties",
  "dependencies",
  "dependentRequired",
  "dependentSchemas",
  "unevaluatedProperties",
];

/** What a partial object cannot be held to. */
const DROPPED_FROM_OBJECT = new Set([
  "required",
  "minProperties",
  "maxProperties",
  "dependencies",
  "dependentRequired",
  "dependentSchemas",
  "if",
  "then",
  "else",
  "not",
]);

/** Never carried into the result: its own identity and dialect, its own
 *  definitions (each reference into them is rewritten to the result's), and
 *  defaults. */
const NEVER_KEPT = new Set(["default", "$id", "$schema", "$defs", "definitions"]);

/** Whether a node describes an object value, so a patch of it is partial. */
const isObjectNode = (node: Schema): boolean =>
  typesOf(node)?.includes("object") === true || OBJECT_KEYWORDS.some((key) => key in node);

/** Whether a node is replaced whole by a patch: one naming a value type, an
 *  array, or a leaf — anything that is neither an object, a union nor a
 *  reference. */
function replacedWhole(node: Schema): boolean {
  if ("x-telo-type" in node) return true;
  const types = typesOf(node);
  if (types?.includes("array") && !types.includes("object")) return true;
  return !isObjectNode(node) && !["anyOf", "oneOf", "allOf"].some((key) => key in node) && typeof node.$ref !== "string";
}

/** `schema`, or `null`. */
export function orNull(schema: unknown): unknown {
  if (schema === true || schema === false) return schema;
  if (!isSchema(schema) || Object.keys(schema).length === 0) return schema;
  if (typesOf(schema)?.includes("null")) return schema;
  const keys = Object.keys(schema);
  // A union alone takes `null` as one more branch.
  if (keys.length === 1 && Array.isArray(schema.anyOf)) {
    const branches: unknown[] = schema.anyOf;
    return branches.some((branch) => isSchema(branch) && typesOf(branch)?.includes("null")) ? schema : { anyOf: [...branches, { type: "null" }] };
  }
  return { anyOf: [schema, { type: "null" }] };
}

/** One run of the derivation: the `$defs` it builds and the key each reached
 *  node holds there. */
export class MergePatchSchema {
  readonly definitions: Record<string, Schema> = {};
  private readonly patched = new Map<object, string>();
  private readonly copied = new Map<object, string>();
  /** A named shape's document → its key prefix, so a local definition inside
   *  it is named after the shape. */
  private readonly prefixes = new Map<object, string>();

  constructor(private readonly shapes: NamedShapeLookup | undefined) {}

  /** The schema of a member of a patch: its patch, or `null`. */
  member(node: unknown, document: Schema | undefined): unknown {
    return this.built(this.memberOf(node, document));
  }

  /** The schema of a patch of a value of `node`. */
  patch(node: unknown, document: Schema | undefined): unknown {
    return this.built(this.patchOf(node, document));
  }

  /** `node` as written, `default` removed at every depth and every local
   *  reference copied into the result's `$defs`. */
  whole(node: unknown, document: Schema | undefined): Schema {
    return this.built(this.wholeOf(node, document));
  }

  /** What `building` builds, each entry it asks for built on the way. */
  private built<T>(building: Building<T>): T {
    const entries: { readonly key: string; readonly entry: Building<Schema> }[] = [];
    for (;;) {
      const at = entries.at(-1);
      const next = (at?.entry ?? building).next();
      if (!next.done) {
        this.definitions[next.value.key] = {};
        entries.push(next.value);
      } else if (at) {
        this.definitions[at.key] = next.value as Schema;
        entries.pop();
      } else return next.value as T;
    }
  }

  private *memberOf(node: unknown, document: Schema | undefined): Building<unknown> {
    return orNull(yield* this.patchOf(node, document));
  }

  private *patchOf(node: unknown, document: Schema | undefined): Building<unknown> {
    if (!isSchema(node)) return node;
    if (replacedWhole(node)) return yield* this.wholeOf(node, document);
    const object = isObjectNode(node);
    const out: Schema = {};
    for (const [key, value] of Object.entries(node)) {
      if (NEVER_KEPT.has(key) || (object && DROPPED_FROM_OBJECT.has(key))) continue;
      switch (key) {
        case "$ref": {
          const ref = typeof value === "string" ? yield* this.reference(value, document, "patch") : undefined;
          if (ref !== undefined) out.$ref = ref;
          break;
        }
        case "properties":
        case "patternProperties":
          if (isSchema(value)) {
            const members: [string, unknown][] = [];
            for (const [name, v] of Object.entries(value)) members.push([name, yield* this.memberOf(v, document)]);
            out[key] = Object.fromEntries(members);
          }
          break;
        case "additionalProperties":
        case "unevaluatedProperties":
          out[key] = typeof value === "boolean" ? value : yield* this.memberOf(value, document);
          break;
        case "anyOf":
        case "oneOf":
        case "allOf":
          break;
        default:
          out[key] = (yield* this.wholeOf({ [key]: value }, document))[key];
      }
    }
    const unions: unknown[][] = [];
    for (const list of [node.anyOf, node.oneOf]) if (Array.isArray(list)) unions.push(yield* this.patchesOf(list, document));
    const parts = Array.isArray(node.allOf) ? yield* this.patchesOf(node.allOf, document) : [];
    // Two unions on one node both hold, so each becomes a part.
    if (unions.length === 1) out.anyOf = unions[0];
    else parts.push(...unions.map((anyOf) => ({ anyOf })));
    if (parts.length > 0) out.allOf = parts;
    return out;
  }

  private *patchesOf(list: readonly unknown[], document: Schema | undefined): Building<unknown[]> {
    const patches: unknown[] = [];
    for (const branch of list) patches.push(yield* this.patchOf(branch, document));
    return patches;
  }

  private *wholeOf(node: unknown, document: Schema | undefined): Building<Schema> {
    if (!isSchema(node)) return node as Schema;
    const out = yield* mapSubschemas(node, (value) => this.wholeOf(value, document), NEVER_KEPT);
    if (typeof node.$ref === "string" && !namesShape(node.$ref)) {
      const ref = yield* this.reference(node.$ref, document, "whole");
      if (ref === undefined) delete out.$ref;
      else out.$ref = ref;
    }
    return out;
  }

  /** The result-local reference to what `ref` names, its entry built once. */
  private *reference(ref: string, document: Schema | undefined, mode: "patch" | "whole"): Building<string | undefined> {
    const target = resolveSchemaReference(ref, document, this.shapes);
    if (!target) return undefined;
    const name = this.nameOf(ref, document, target);
    // A node a patch replaces whole is one entry, however it is reached.
    const copy = mode === "whole" || replacedWhole(target.node);
    const keys = copy ? this.copied : this.patched;
    let key = keys.get(target.node);
    if (key === undefined) {
      key = this.freshKey(copy ? name : `${name}Patch`);
      keys.set(target.node, key);
      const entry = copy ? this.wholeOf(target.node, target.document) : (this.patchOf(target.node, target.document) as Building<Schema>);
      yield { key, entry };
    }
    return `#/$defs/${escapeSegment(key)}`;
  }

  private nameOf(ref: string, document: Schema | undefined, target: SchemaReferenceTarget): string {
    const { shape, pointer } = schemaReferenceParts(ref);
    let prefix: string;
    if (shape !== undefined) {
      const id = parseCanonicalTypeSchemaId(shape);
      prefix = id ? `${id.moduleName}.${id.typeName}` : shape.replace(/[^A-Za-z0-9_.-]+/g, "_");
      this.prefixes.set(target.document, prefix);
    } else {
      prefix = (document && this.prefixes.get(document)) ?? "";
    }
    const segments = pointer
      .replace(/^#\/?/, "")
      .split("/")
      .filter((segment) => segment !== "" && segment !== "$defs" && segment !== "definitions")
      .map(unescapeSegment);
    return [prefix, ...segments].filter((part) => part !== "").join(".") || "Root";
  }

  private freshKey(name: string): string {
    if (!(name in this.definitions)) return name;
    let index = 2;
    while (`${name}${index}` in this.definitions) index++;
    return `${name}${index}`;
  }
}

/** Why a schema cannot be the root of a merge patch — a schema that admits no
 *  object — or undefined. */
export function mergePatchRootProblem(schema: Schema): string | undefined {
  const types = typesOf(schema);
  if (types) return types.includes("object") ? undefined : `admits ${types.join(" or ")} values, never an object`;
  if ("const" in schema && !isSchema(schema.const)) return "admits one value, which is no object";
  if (Array.isArray(schema.enum) && !schema.enum.some(isSchema)) return "admits values from a list holding no object";
  return undefined;
}

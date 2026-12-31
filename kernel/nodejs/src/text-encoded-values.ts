/**
 * A value whose every scalar arrived as text — a query string, path parameters,
 * headers, cookies — read into the types its plain schema declares, the way a
 * JSON Schema validator coercing types reads it: at a node whose `type` does not
 * admit a string, a string is read as the first declared type, in order, that
 * reads it — `number` / `integer` from its numeric text, `boolean` from `true` /
 * `false`, `null` from the empty string — and a value at a node declaring
 * `array` that is not a list becomes a one-item list. Nothing else changes; a
 * string no declared type reads stays as it is, for validation to refuse.
 *
 * Followed through `$ref` (a named shape through `lookup`, a local pointer in
 * its own document), `allOf`, `properties`, `patternProperties`,
 * `additionalProperties`, `items` and `additionalItems`; at `anyOf` / `oneOf`
 * the first branch whose declared type reads the value. Returns a copy: plain
 * containers are rebuilt from their own entries, so a transport's bag (a
 * null-prototype query object) arrives as a plain map.
 */
import { schemaPattern } from "@telorun/sdk";

type Schema = Record<string, any>;
export type TextShapeLookup = (id: string) => Schema | undefined;

interface Node {
  readonly schema: Schema;
  readonly root: Schema;
}

export function readTextEncoded(value: unknown, schema: Schema, lookup: TextShapeLookup): unknown {
  return read(value, [{ schema, root: schema }], lookup);
}

function read(value: unknown, nodes: readonly Node[], lookup: TextShapeLookup): unknown {
  const parts = conjuncts(nodes, lookup);
  let current = value;
  for (const part of parts) current = coerce(current, part.schema);
  if (Array.isArray(current)) {
    return current.map((item, index) => read(item, parts.flatMap((part) => itemNodes(part, index)), lookup));
  }
  if (current !== null && typeof current === "object") {
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(current)) {
      const member = (current as Record<string, unknown>)[key];
      out[key] = read(member, parts.flatMap((part) => memberNodes(part, key)), lookup);
    }
    return out;
  }
  return current;
}

/** Whether a schema is the conjunction of itself alone. */
const standsAlone = (schema: Schema): boolean => typeof schema.$ref !== "string" && !Array.isArray(schema.allOf);

/** Each of `nodes` as the conjunction it is: itself, then all its `$ref` target is, then
 *  all each `allOf` member is, one schema once. Read for every value of a request, so a
 *  single node standing alone is answered as given. */
function conjuncts(nodes: readonly Node[], lookup: TextShapeLookup): readonly Node[] {
  if (nodes.length === 0 || (nodes.length === 1 && standsAlone(nodes[0]!.schema))) return nodes;
  const out: Node[] = [];
  const entered = new Set<Schema>();
  /** What is still to read, the next last. */
  const pending = [...nodes].reverse();
  while (pending.length > 0) {
    const node = pending.pop()!;
    const { schema, root } = node;
    if (!schema || typeof schema !== "object" || entered.has(schema)) continue;
    entered.add(schema);
    out.push(node);
    if (standsAlone(schema)) continue;
    if (Array.isArray(schema.allOf)) {
      for (let i = schema.allOf.length - 1; i >= 0; i--) pending.push({ schema: schema.allOf[i], root });
    }
    if (typeof schema.$ref === "string") {
      const target = resolveRef(schema.$ref, root, lookup);
      if (target) pending.push(target);
    }
  }
  return out;
}

function resolveRef(ref: string, root: Schema, lookup: TextShapeLookup): Node | undefined {
  const hash = ref.indexOf("#");
  const base = hash < 0 ? ref : ref.slice(0, hash);
  const document = base === "" ? root : lookup(base);
  if (!document) return undefined;
  let target: unknown = document;
  const pointer = hash < 0 ? "" : ref.slice(hash + 1);
  for (const segment of pointer.split("/").slice(1)) {
    if (target === null || typeof target !== "object") return undefined;
    target = (target as Record<string, unknown>)[pointerSegment(segment)];
  }
  return target && typeof target === "object" ? { schema: target as Schema, root: document } : undefined;
}

/** A JSON Pointer segment of a URI fragment, unescaped. */
function pointerSegment(segment: string): string {
  return decodeURIComponent(segment).replace(/~1/g, "/").replace(/~0/g, "~");
}

/** The value read at `schema`'s own `type`, else by the first union branch
 *  declaring a type that reads it. */
function coerce(value: unknown, schema: Schema): unknown {
  const types = declaredTypes(schema);
  if (types) {
    const read = coerceTo(value, types);
    return read === NOT_READ ? value : read;
  }
  for (const key of ["anyOf", "oneOf"] as const) {
    const branches = schema[key];
    if (!Array.isArray(branches)) continue;
    for (const branch of branches) {
      const branchTypes = branch && typeof branch === "object" ? declaredTypes(branch as Schema) : undefined;
      if (!branchTypes) continue;
      const read = coerceTo(value, branchTypes);
      if (read !== NOT_READ) return read;
    }
  }
  return value;
}

const NOT_READ = Symbol("not read");

function declaredTypes(schema: Schema): string[] | undefined {
  if (typeof schema.type === "string") return [schema.type];
  if (Array.isArray(schema.type)) return schema.type.filter((type: unknown): type is string => typeof type === "string");
  return undefined;
}

/** `value` read as the first of `types` that reads it; the value itself when it
 *  already is one of them; {@link NOT_READ} when none reads it. */
function coerceTo(value: unknown, types: readonly string[]): unknown {
  if (types.some((type) => holdsType(value, type))) return value;
  for (const type of types) {
    const read = readAs(value, type);
    if (read !== NOT_READ) return read;
  }
  return NOT_READ;
}

function holdsType(value: unknown, type: string): boolean {
  switch (type) {
    case "string":
      return typeof value === "string";
    case "number":
      return typeof value === "number";
    case "integer":
      return typeof value === "number" && Number.isInteger(value);
    case "boolean":
      return typeof value === "boolean";
    case "null":
      return value === null;
    case "array":
      return Array.isArray(value);
    case "object":
      return value !== null && typeof value === "object" && !Array.isArray(value);
    default:
      return false;
  }
}

function readAs(value: unknown, type: string): unknown {
  if (type === "array") return Array.isArray(value) || value === undefined ? NOT_READ : [value];
  if (typeof value !== "string") return NOT_READ;
  switch (type) {
    case "number":
    case "integer": {
      if (value === "") return NOT_READ;
      const number = Number(value);
      if (Number.isNaN(number)) return NOT_READ;
      if (type === "integer" && number % 1 !== 0) return NOT_READ;
      return number;
    }
    case "boolean":
      return value === "true" ? true : value === "false" ? false : NOT_READ;
    case "null":
      return value === "" ? null : NOT_READ;
    default:
      return NOT_READ;
  }
}

function itemNodes(part: Node, index: number): Node[] {
  const { schema, root } = part;
  if (Array.isArray(schema.items)) {
    const positional = schema.items[index];
    if (positional && typeof positional === "object") return [{ schema: positional, root }];
    return schema.additionalItems && typeof schema.additionalItems === "object"
      ? [{ schema: schema.additionalItems, root }]
      : [];
  }
  return schema.items && typeof schema.items === "object" ? [{ schema: schema.items, root }] : [];
}

function memberNodes(part: Node, key: string): Node[] {
  const { schema, root } = part;
  const out: Node[] = [];
  const declared = schema.properties?.[key];
  if (declared && typeof declared === "object") out.push({ schema: declared, root });
  let matched = false;
  if (schema.patternProperties && typeof schema.patternProperties === "object") {
    for (const [pattern, member] of Object.entries(schema.patternProperties as Record<string, unknown>)) {
      if (!member || typeof member !== "object" || !schemaPattern(pattern, "u").test(key)) continue;
      matched = true;
      out.push({ schema: member as Schema, root });
    }
  }
  if (!declared && !matched && schema.additionalProperties && typeof schema.additionalProperties === "object") {
    out.push({ schema: schema.additionalProperties, root });
  }
  return out;
}

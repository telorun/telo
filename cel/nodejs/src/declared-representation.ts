/**
 * Putting a plain JSON value in the representation its schema declares.
 *
 * A value that arrives as JSON has one number type, while CEL has an int64 and a double: the
 * schema says which. An `integer` node holding a whole number that int64 can hold EXACTLY —
 * a JavaScript number within the safe-integer range, so the digits are the number's own —
 * becomes an int. Nothing else is converted: a number past that range, a fraction, a number
 * at a `number` node, text, and any value the schema does not describe are left as they
 * are, because a guess about what an inexact value meant is a wrong answer in disguise.
 *
 * Objects (`properties`, `patternProperties`, `additionalProperties`), arrays (`items`, a
 * tuple's `prefixItems`, `additionalItems`), `allOf` parts and `anyOf` / `oneOf` unions are
 * recursed; a union is read through the first branch that can hold the value's own shape.
 * References resolve inside the document the schema is given (`#/…`); one that leaves it,
 * or loops, leaves the value alone. Containers are copied only where something changed.
 */

import { celUint, isCelRecord } from "./cel-value.js";

type SchemaNode = boolean | { readonly [keyword: string]: unknown };

/** The node-and-document pair a schema is read in. */
export interface DeclaredRepresentationOptions {
  /** The document `#/…` references resolve in; the schema itself when absent. */
  readonly document?: unknown;
}

const MAX_REFERENCE_HOPS = 64;

/** `value` with each integer node's exact whole number as an int64, see the file header. */
export function representBySchema(value: unknown, schema: unknown, options: DeclaredRepresentationOptions = {}): unknown {
  return represent(value, schema as SchemaNode, options.document ?? schema);
}

function isObject(node: unknown): node is { readonly [keyword: string]: unknown } {
  return typeof node === "object" && node !== null && !Array.isArray(node);
}

function resolveLocal(node: { readonly [keyword: string]: unknown }, document: unknown): SchemaNode | undefined {
  let current: SchemaNode = node;
  for (let hops = 0; hops < MAX_REFERENCE_HOPS; hops++) {
    const reference = isObject(current) ? current.$ref : undefined;
    if (typeof reference !== "string") return current;
    if (reference !== "#" && !reference.startsWith("#/")) return undefined;
    let target: unknown = document;
    for (const raw of reference === "#" ? [] : reference.slice(2).split("/")) {
      const key = raw.replace(/~1/g, "/").replace(/~0/g, "~");
      if (!isObject(target) && !Array.isArray(target)) return undefined;
      target = (target as Record<string, unknown>)[key];
    }
    if (typeof target !== "boolean" && !isObject(target)) return undefined;
    current = target;
  }
  return undefined;
}

function typesOf(node: { readonly [keyword: string]: unknown }): readonly string[] {
  const type = node.type;
  return typeof type === "string" ? [type] : Array.isArray(type) ? type.filter((t): t is string => typeof t === "string") : [];
}

/** Whether the node could hold a value of this value's own JSON shape. */
function admitsShape(node: SchemaNode, value: unknown, document: unknown): boolean {
  if (!isObject(node)) return node === true;
  const resolved = resolveLocal(node, document);
  if (!isObject(resolved)) return resolved === true;
  const declared = typesOf(resolved);
  const kind =
    value === null ? "null" : Array.isArray(value) ? "array" : typeof value === "number" ? "number" : typeof value;
  if (declared.length > 0) {
    return declared.some((t) => t === kind || (t === "integer" && kind === "number" && Number.isInteger(value)));
  }
  return true;
}

function represent(value: unknown, schema: SchemaNode, document: unknown): unknown {
  if (!isObject(schema)) return value;
  const node = resolveLocal(schema, document);
  if (!isObject(node)) return value;

  let result = value;
  for (const part of Array.isArray(node.allOf) ? node.allOf : []) result = represent(result, part as SchemaNode, document);

  for (const key of ["anyOf", "oneOf"] as const) {
    const branches = node[key];
    if (!Array.isArray(branches)) continue;
    const branch = (branches as SchemaNode[]).find((candidate) => admitsShape(candidate, result, document));
    if (branch !== undefined) result = represent(result, branch, document);
  }

  if (typeof result === "number") {
    if (typesOf(node).includes("integer") && Number.isSafeInteger(result)) {
      return node.format === "uint64" && result >= 0 ? celUint(BigInt(result)) : BigInt(result);
    }
    return result;
  }
  if (Array.isArray(result)) return representItems(result, node, document);
  if (isCelRecord(result)) return representMembers(result, node, document);
  return result;
}

function representItems(items: unknown[], node: { readonly [keyword: string]: unknown }, document: unknown): unknown {
  const tuple = Array.isArray(node.prefixItems) ? node.prefixItems : Array.isArray(node.items) ? node.items : undefined;
  const rest = tuple === undefined ? node.items : Array.isArray(node.prefixItems) ? node.items : node.additionalItems;
  let copy: unknown[] | undefined;
  items.forEach((item, at) => {
    const slot = tuple !== undefined && at < tuple.length ? tuple[at] : rest;
    if (!isObject(slot)) return;
    const written = represent(item, slot as SchemaNode, document);
    if (written !== item) (copy ??= items.slice())[at] = written;
  });
  return copy ?? items;
}

function representMembers(
  object: { readonly [key: string]: unknown },
  node: { readonly [keyword: string]: unknown },
  document: unknown,
): unknown {
  const properties = isObject(node.properties) ? node.properties : {};
  const patterns = isObject(node.patternProperties) ? Object.entries(node.patternProperties) : [];
  let copy: Record<string, unknown> | undefined;
  for (const [key, member] of Object.entries(object)) {
    let slot: unknown;
    if (Object.prototype.hasOwnProperty.call(properties, key)) slot = properties[key];
    else {
      const matched = patterns.find(([pattern]) => {
        try {
          return new RegExp(pattern, "u").test(key);
        } catch {
          return false;
        }
      });
      slot = matched === undefined ? node.additionalProperties : matched[1];
    }
    if (!isObject(slot)) continue;
    const written = represent(member, slot as SchemaNode, document);
    if (written !== member) {
      copy ??= { ...object };
      Object.defineProperty(copy, key, { value: written, enumerable: true, writable: true, configurable: true });
    }
  }
  return copy ?? object;
}

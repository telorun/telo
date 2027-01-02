import { readValueTypeAnnotation } from "@telorun/sdk";
import { plainTypes, type JsonSchema } from "./model-schema.js";

const isNode = (value: unknown): value is JsonSchema => value !== null && typeof value === "object" && !Array.isArray(value);

/** Whether a schema node is a byte stream: `x-telo-type: { name: Telo.Stream, of: Telo.Bytes }`. */
export function isByteStream(node: unknown): boolean {
  const slot = readValueTypeAnnotation(node);
  return slot?.name === "Telo.Stream" && readValueTypeAnnotation(slot.args.of)?.name === "Telo.Bytes";
}

/** How many files a property holds: `one` for a byte stream, `many` for a list of them, else none. */
export function fileCardinality(property: unknown): "one" | "many" | undefined {
  if (isByteStream(property)) return "one";
  if (isNode(property) && plainTypes(property).join() === "array" && isByteStream(property.items)) return "many";
  return undefined;
}

/** Whether a property holds a password: `format: password` on it, on a branch of its union or on its items. */
function holdsPassword(property: unknown): boolean {
  if (!isNode(property)) return false;
  const branches = Array.isArray(property.anyOf) ? property.anyOf : [];
  return [property, ...branches, property.items].some((node) => isNode(node) && node.format === "password");
}

/** Whether a property is never kept — in the address or a state store: a `writeOnly`
 *  property, a password, a file or a list of files. */
export const isNeverKept = (property: unknown): boolean =>
  (isNode(property) && property.writeOnly === true) || holdsPassword(property) || fileCardinality(property) !== undefined;

/** Whether a record's schema holds a file at a top-level property not listed in `except`. */
export function holdsFile(schema: JsonSchema, except: readonly string[] = []): boolean {
  const properties = isNode(schema.properties) ? schema.properties : {};
  return Object.entries(properties).some(([name, property]) => !except.includes(name) && fileCardinality(property) !== undefined);
}

/** The words for what a property holds, in a refusal naming it. */
export function heldKind(property: unknown): string {
  if (!isNode(property)) return "no declared value";
  const types = plainTypes(property);
  if (types.length !== 1) return types.length === 0 ? "a value of no declared type" : `one of ${types.join(", ")}`;
  const [type] = types;
  if (type === "array") {
    const items = isNode(property.items) ? plainTypes(property.items) : [];
    return items.length === 1 ? `a list of ${items[0]} values` : "a list";
  }
  return type === "integer" || type === "object" ? `an ${type}` : `a ${type}`;
}

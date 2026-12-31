/**
 * The one reader of a path's TYPE TAIL: the segments of a location written
 * after it lands on a type field, read through the type that field holds
 * rather than through declaration data.
 *
 * A name is a member — through `$ref` (a named shape or a local pointer), and
 * each `allOf` part — and `*` is the element: an array's `items`, else the
 * argument of the parameter the value type marks `element`, so no value type is
 * named here. `x-telo-context-ref-from`, `x-telo-value-schema-from` and
 * `x-telo-context-from` all read their tail here.
 *
 * Browser-safe: no Node built-ins.
 */
import { elementSchemaOf } from "@telorun/sdk";
import { followSchemaReferences, type NamedShapeLookup } from "./schema-reference.js";

type Schema = Record<string, any>;

/** The segment a path names an element by. */
export const ELEMENT_SEGMENT = "*";

const isSchema = (value: unknown): value is Schema =>
  value !== null && typeof value === "object" && !Array.isArray(value);

/** The element of a collection type: an array's `items`, else the argument of
 *  the parameter its value type declares as its `element`. */
export function elementOfCollection(collection: Schema | undefined): Schema | undefined {
  if (!isSchema(collection)) return undefined;
  if (collection.type === "array") return isSchema(collection.items) ? collection.items : undefined;
  const element = elementSchemaOf(collection);
  return isSchema(element) ? element : undefined;
}

/** A node read where it stands: its references followed. */
interface Placed {
  readonly node: Schema;
  readonly document: Schema | undefined;
}

function placed(node: Schema, document: Schema | undefined, lookup: NamedShapeLookup | undefined): Placed {
  return followSchemaReferences(node, document, lookup) as Placed;
}

function memberOf(start: Placed, name: string, lookup: NamedShapeLookup | undefined): Placed | undefined {
  const seen = new Set<object>();
  const pending = [() => start];
  for (let next = pending.pop(); next; next = pending.pop()) {
    const { node, document } = next();
    if (seen.has(node)) continue;
    seen.add(node);
    const properties = node.properties;
    if (isSchema(properties) && isSchema(properties[name])) return placed(properties[name] as Schema, document, lookup);
    const parts = Array.isArray(node.allOf) ? (node.allOf as unknown[]).filter(isSchema) : [];
    for (const part of parts.reverse()) pending.push(() => placed(part, document, lookup));
  }
  return undefined;
}

/**
 * The type `tail` names inside `schema`, or undefined where a segment names no
 * member or element. `document` is the document `schema`'s own local
 * references resolve against (`schema` itself when omitted).
 */
export function schemaAtTypePath(
  schema: Schema,
  tail: readonly string[],
  lookup: NamedShapeLookup | undefined,
  document: Schema | undefined = schema,
): Schema | undefined {
  let at: Placed | undefined = placed(schema, document, lookup);
  for (const segment of tail) {
    if (!at) return undefined;
    if (segment === ELEMENT_SEGMENT) {
      const element = elementOfCollection(at.node);
      at = element ? placed(element, at.document, lookup) : undefined;
      continue;
    }
    at = memberOf(at, segment, lookup);
  }
  return at?.node;
}

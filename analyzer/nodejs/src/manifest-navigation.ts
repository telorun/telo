/**
 * Navigating a manifest value and a definition schema by path — the primitives
 * the call graph and the zone projection both need.
 *
 * They live here rather than in either consumer because they encode *rules*,
 * not conveniences: which object a JSON Pointer anchors at, and when a path
 * refuses to resolve. Two copies of a rule drift, and the drift is invisible —
 * a second `enclosingOf` that returned the resource root where the first
 * returned `undefined` would silently anchor a correlation pointer at the wrong
 * object rather than failing.
 *
 * Browser-safe: no Node built-ins.
 */
import { concretePathOf, parseConcretePath } from "@telorun/sdk";

/**
 * The object ENCLOSING a concrete site — its path with the last segment
 * dropped. `routes[2].handler` → the value at `routes[2]`.
 *
 * A slot that IS an array element (`targets[0]`) has no enclosing object: its
 * siblings are other elements, and a pointer must not cross an array boundary —
 * returning the root here would silently do exactly that, so a top-level
 * array path refuses too.
 */
export function enclosingOf(root: unknown, concretePath: string): unknown {
  const keys = parseConcretePath(concretePath);
  if (!keys || typeof keys[keys.length - 1] === "number") return undefined;
  return keys.length <= 1 ? root : navigateConcrete(root, concretePathOf(keys.slice(0, -1)));
}

/** Navigate a concrete path (`routes[2].handler`, `content.a/b.encoder`, `tokens["font.body"]`). */
export function navigateConcrete(root: unknown, path: string): unknown {
  const keys = parseConcretePath(path);
  if (!keys) return undefined;
  let current: unknown = root;
  for (const key of keys) {
    if (current == null || typeof current !== "object") return undefined;
    if (typeof key === "number") {
      if (!Array.isArray(current)) return undefined;
      current = current[key];
    } else current = (current as Record<string, unknown>)[key];
  }
  return current;
}

/** The node a document-local JSON Pointer reference (`#`, `#/$defs/F`,
 *  `#/definitions/F`, `#/properties/a~1b`) names in `root`, or undefined. The
 *  one reading of such a reference for every walk that follows one, so a slot
 *  the eval-path reader reaches is a slot the CEL type check types. */
export function resolveSchemaPointer(root: Record<string, any>, ref: string): unknown {
  if (!ref.startsWith("#")) return undefined;
  let node: unknown = root;
  for (const segment of ref.slice(1).split("/")) {
    if (segment === "") continue;
    if (!node || typeof node !== "object") return undefined;
    node = (node as Record<string, unknown>)[segment.replace(/~1/g, "/").replace(/~0/g, "~")];
  }
  return node;
}

/** Resolve a local `#/$defs/<name>` ref against the root schema; any other
 *  schema (including one with no `$ref`) is returned unchanged. */
export function resolveLocalRef(
  schema: Record<string, any> | undefined,
  root: Record<string, any>,
): Record<string, any> | undefined {
  if (!schema) return undefined;
  const ref = schema.$ref;
  if (typeof ref === "string" && ref.startsWith("#/$defs/")) {
    const resolved = root.$defs?.[ref.slice("#/$defs/".length)];
    if (resolved && typeof resolved === "object") return resolved as Record<string, any>;
  }
  return schema;
}

/** Property schemas of a possibly variant-bearing object schema — `properties`
 *  plus every `oneOf` / `anyOf` / `allOf` branch's. */
export function propertySchemas(
  schema: Record<string, any>,
): Array<[string, Record<string, any>]> {
  const out: Array<[string, Record<string, any>]> = [];
  if (schema.properties && typeof schema.properties === "object") {
    for (const [k, v] of Object.entries(schema.properties)) out.push([k, v as Record<string, any>]);
  }
  for (const key of ["oneOf", "anyOf", "allOf"] as const) {
    const variants = schema[key];
    if (!Array.isArray(variants)) continue;
    for (const variant of variants) {
      if (variant?.properties && typeof variant.properties === "object") {
        for (const [k, v] of Object.entries(variant.properties)) {
          out.push([k, v as Record<string, any>]);
        }
      }
    }
  }
  return out;
}

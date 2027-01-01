/**
 * The schema a kind declares for a place of a resource: a data path followed
 * through properties, list items and references, each node in the document its
 * own local references resolve against.
 *
 * Browser-safe: no Node built-ins.
 */
import { schemaPattern, schemaPatternRefusal } from "@telorun/sdk";
import { propertySchemas } from "./manifest-navigation.js";
import { followSchemaReferences, type NamedShapeLookup } from "./schema-reference.js";

type Schema = Record<string, any>;

const isSchema = (node: unknown): node is Schema => !!node && typeof node === "object" && !Array.isArray(node);

/** One step of a concrete data path: a member name or a list index. */
export type DataToken = string | number;

/** A schema node read through its `$ref`s, with the document its own local
 *  references resolve against. */
export function dereferenced(node: Schema, document: Schema, shapes: NamedShapeLookup | undefined): [Schema, Schema] {
  const reached = followSchemaReferences(node, document, shapes);
  return [reached.node, reached.document ?? document];
}

/** The schema a member name or list index reaches from `node` — with `maps`, a
 *  name no property declares being the key of a map's value. */
export function schemaMemberOf(
  node: Schema,
  document: Schema,
  segment: DataToken,
  shapes: NamedShapeLookup | undefined,
  maps = false,
): [Schema, Schema] | undefined {
  const [resolved, doc] = dereferenced(node, document, shapes);
  if (typeof segment === "number" || /^(0|[1-9][0-9]*)$/.test(segment)) {
    if (isSchema(resolved.items)) return [resolved.items, doc];
    if (typeof segment === "number") return undefined;
  }
  const member = propertySchemas(resolved).find(([key]) => key === segment)?.[1];
  if (isSchema(member)) return [member, doc];
  for (const conjunct of Array.isArray(resolved.allOf) ? resolved.allOf : []) {
    if (!isSchema(conjunct)) continue;
    const found = schemaMemberOf(conjunct, doc, segment, shapes, maps);
    if (found) return found;
  }
  const value = maps && typeof segment === "string" ? mapValueSchema(resolved, segment) : undefined;
  return value ? [value, doc] : undefined;
}

/** The schema a map declares for the value at `key`. */
function mapValueSchema(map: Schema, key: string): Schema | undefined {
  for (const [pattern, value] of Object.entries(isSchema(map.patternProperties) ? map.patternProperties : {})) {
    if (isSchema(value) && schemaPatternRefusal(pattern) === undefined && schemaPattern(pattern, "u").test(key)) return value;
  }
  return isSchema(map.additionalProperties) ? map.additionalProperties : undefined;
}

/** The schema `root` declares at a data path, through lists and members — and,
 *  with `maps`, through the values of a map. */
export function schemaAtData(
  root: Schema | undefined,
  tokens: readonly DataToken[],
  shapes: NamedShapeLookup | undefined,
  maps = false,
): Schema | undefined {
  if (!root) return undefined;
  let node: Schema = root;
  let doc: Schema = root;
  for (const token of tokens) {
    const found = schemaMemberOf(node, doc, token, shapes, maps);
    if (!found) return undefined;
    [node, doc] = found;
  }
  return dereferenced(node, doc, shapes)[0];
}

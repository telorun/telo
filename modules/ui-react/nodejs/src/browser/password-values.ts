import type { Field } from "./record-fields.js";
import type { JsonSchema } from "./validation.js";

/** A password is never kept in the page's address or a state store, wherever in a record it stands. */

const isNode = (value: unknown): value is JsonSchema => value !== null && typeof value === "object" && !Array.isArray(value);

/** Whether a property is a password, as a control enters it. */
export const isPassword = (schema: unknown): boolean => isNode(schema) && schema.format === "password";

/** A schema node read in the document its local references lead into. */
type Placed = readonly [node: JsonSchema, document: JsonSchema];

const COMPOSED = ["allOf", "anyOf", "oneOf"] as const;

/** Every node describing one value: each given, what it composes and what it references. */
function described(nodes: readonly Placed[]): Placed[] {
  const found = new Map<JsonSchema, Placed>();
  const visit = ([node, around]: Placed) => {
    if (found.has(node)) return;
    const document = isNode(node.$defs) ? node : around;
    found.set(node, [node, document]);
    for (const keyword of COMPOSED) for (const branch of Array.isArray(node[keyword]) ? node[keyword] : []) if (isNode(branch)) visit([branch, document]);
    const name = typeof node.$ref === "string" && node.$ref.startsWith("#/$defs/") ? node.$ref.slice("#/$defs/".length) : undefined;
    const target = name === undefined ? undefined : document.$defs?.[name];
    if (isNode(target)) visit([target, document]);
  };
  nodes.forEach(visit);
  return [...found.values()];
}

const membersOf = (nodes: readonly Placed[], read: (node: JsonSchema) => unknown): Placed[] =>
  nodes.flatMap(([node, document]): Placed[] => {
    const member = read(node);
    return isNode(member) ? [[member, document]] : [];
  });

const memberOf = (nodes: readonly Placed[], name: string): Placed[] =>
  membersOf(nodes, (node) => (isNode(node.properties) && Object.hasOwn(node.properties, name) ? node.properties[name] : node.additionalProperties));

/** `value` with every password in it left out; `undefined` where it is one itself. */
function stripped(nodes: readonly Placed[], value: unknown): unknown {
  const all = described(nodes);
  if (all.some(([node]) => isPassword(node) || isPassword(node.items))) return undefined;
  if (Array.isArray(value)) {
    const items = membersOf(all, (node) => node.items);
    return value.map((item) => stripped(items, item));
  }
  if (!isNode(value)) return value;
  return Object.fromEntries(
    Object.entries(value).flatMap(([name, member]) => {
      const kept = stripped(memberOf(all, name), member);
      return kept === undefined && member !== undefined ? [] : [[name, kept]];
    }),
  );
}

/** The record's schema with what only the nested fields' own models declare: a
 *  row's, and each variant's of a union. */
export function passwordSchema(schema: JsonSchema, fields: readonly Field[]): JsonSchema {
  const nested = fields.flatMap((field): [string, JsonSchema][] => {
    if (field.type === "object") return [[field.property, passwordSchema(field.model!, field.fields!)]];
    if (field.type === "repeater") {
      const row = passwordSchema(field.model!, field.fields!);
      return [[field.property, { items: row, additionalProperties: row }]];
    }
    if (field.type === "union") return [[field.property, { anyOf: field.variants!.map((variant) => passwordSchema(variant.model, variant.fields)) }]];
    return [];
  });
  return nested.length === 0 ? schema : { allOf: [schema, { properties: Object.fromEntries(nested) }] };
}

/** A record, or one of its properties, without its passwords. */
export const withoutPasswords = (schema: JsonSchema, value: unknown): unknown => stripped([[schema, schema]], value);

/** The schema a kept value is read back against: a password it leaves out is not required of it. */
export function withoutRequiredPasswords(schema: JsonSchema): JsonSchema {
  const walk = (node: unknown): unknown => {
    if (!isNode(node)) return node;
    const next: JsonSchema = { ...node };
    for (const keyword of COMPOSED) if (Array.isArray(next[keyword])) next[keyword] = next[keyword].map(walk);
    for (const keyword of ["items", "additionalProperties"]) if (isNode(next[keyword])) next[keyword] = walk(next[keyword]);
    for (const keyword of ["properties", "$defs"]) {
      if (isNode(next[keyword])) next[keyword] = Object.fromEntries(Object.entries(next[keyword]).map(([name, member]) => [name, walk(member)]));
    }
    if (Array.isArray(next.required) && isNode(node.properties)) {
      next.required = next.required.filter((name: string) => !isPassword(node.properties[name]));
    }
    return next;
  };
  return walk(schema) as JsonSchema;
}

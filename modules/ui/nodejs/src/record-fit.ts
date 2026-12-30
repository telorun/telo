import { plainTypes, type JsonSchema } from "./model-schema.js";

const isNode = (value: unknown): value is JsonSchema => value !== null && typeof value === "object" && !Array.isArray(value);

/** `node` of the closed schema `root`, each local reference — a `$defs` entry, or `#` for the
 *  root, which a shape leading back to itself is closed with — followed to what it names, the
 *  keywords beside the reference winning. `undefined` for a reference naming nothing, or one
 *  leading only back to itself. */
export function followed(node: JsonSchema, root: JsonSchema): JsonSchema | undefined {
  const seen = new Set<string>();
  let beside: JsonSchema = {};
  let at: unknown = node;
  while (isNode(at) && typeof at.$ref === "string") {
    const { $ref: reference, ...own } = at;
    if (seen.has(reference)) return undefined;
    seen.add(reference);
    beside = { ...own, ...beside };
    at = reference === "#" ? root : reference.startsWith("#/$defs/") ? (root.$defs as Record<string, unknown> | undefined)?.[reference.slice("#/$defs/".length)] : undefined;
  }
  return isNode(at) ? { ...at, ...beside } : undefined;
}

/** A schema's node with the document its local references resolve in. */
interface Placed {
  node: unknown;
  root: JsonSchema;
}

/** The keywords in force at a node: those beside a reference alone where it cannot be followed. */
const keywordsAt = ({ node, root }: Placed): JsonSchema => (isNode(node) ? (followed(node, root) ?? node) : {});

/** Whether two JSON values are one value. */
function sameJson(a: unknown, b: unknown): boolean {
  if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((item, index) => sameJson(item, b[index]));
  if (!isNode(a) || !isNode(b)) return a === b;
  const names = Object.keys(a);
  return names.length === Object.keys(b).length && names.every((name) => Object.hasOwn(b, name) && sameJson(a[name], b[name]));
}

const listed = (values: unknown[], value: unknown): boolean => values.some((each) => sameJson(each, value));

/** Whether a node's own keywords leave room for an object. */
function holdsObjects(placed: Placed): boolean {
  if (placed.node === false) return false;
  const node = keywordsAt(placed);
  if (node.type !== undefined && ![node.type].flat().includes("object")) return false;
  if (node.const !== undefined && !isNode(node.const)) return false;
  return !Array.isArray(node.enum) || node.enum.some(isNode);
}

/** The value a member's schema fixes it to, by `const` or a one-value `enum`, in a list. */
export function fixedValues(member: JsonSchema): unknown[] {
  if (member.const !== undefined) return [member.const];
  return Array.isArray(member.enum) && member.enum.length === 1 ? member.enum : [];
}

/** Whether records of the closed `model` may be held at a node: `false` only where they
 *  definitely may not — a member the two type differently, one the model fixes to a value the node
 *  excludes, one the node requires and the model, the `discriminator` aside, does not, and one a
 *  closed node refuses. The `recordFits` function of the manifest, over the schemas of a creation. */
function fitsAt(placed: Placed, model: JsonSchema, discriminator?: string): boolean {
  if (typeof placed.node === "boolean") return placed.node;
  const node = keywordsAt(placed);
  const record = keywordsAt({ node: model, root: model });
  const required = (record.required ?? []) as string[];
  if (((node.required ?? []) as string[]).some((name) => name !== discriminator && !required.includes(name))) return false;
  const held = isNode(node.properties) ? node.properties : {};
  const own = isNode(record.properties) ? record.properties : {};
  const closed = node.additionalProperties === false && node.patternProperties === undefined;
  if (closed && Object.keys(own).some((name) => !Object.hasOwn(held, name))) return false;
  return Object.entries(own).every(([name, member]) => {
    if (!Object.hasOwn(held, name) || !isNode(member) || !isNode(held[name])) return true;
    const mine = keywordsAt({ node: member, root: model });
    const its = keywordsAt({ node: held[name], root: placed.root });
    const have = plainTypes(mine);
    const want = plainTypes(its);
    if (have.length > 0 && want.length > 0 && !have.every((type) => want.includes(type) || (type === "integer" && want.includes("number")))) return false;
    return fixedValues(mine).every(
      (value) => (its.const === undefined || sameJson(its.const, value)) && (!Array.isArray(its.enum) || listed(its.enum, value)),
    );
  });
}

/** Whether records of the closed `model` may be held where the closed `property` stands. */
export const recordFits = (property: JsonSchema | boolean, model: JsonSchema): boolean => fitsAt({ node: property, root: isNode(property) ? property : {} }, model);

/** Why the closed `property` cannot hold the records of one variant's closed `model`: it holds no
 *  object, or no shape it allows fits the model. Each alternative of an `anyOf` or a `oneOf` is
 *  read as a shape; a union nested inside one is not. `undefined` where the records may be held. */
export function variantRefusal(property: JsonSchema | boolean, model: JsonSchema, discriminator: string): "noObject" | "noShape" | undefined {
  const root = isNode(property) ? property : {};
  const own: Placed = { node: property, root };
  const node = keywordsAt(own);
  const unions = [node.anyOf, node.oneOf].filter(Array.isArray).map((alternatives) => alternatives.map((alternative): Placed => ({ node: alternative, root })));
  if (!holdsObjects(own) || !unions.every((alternatives) => alternatives.some(holdsObjects))) return "noObject";
  const fits = (placed: Placed): boolean => fitsAt(placed, model, discriminator);
  if (!fits(own) || !unions.every((alternatives) => alternatives.some((each) => holdsObjects(each) && fits(each)))) return "noShape";
  return undefined;
}

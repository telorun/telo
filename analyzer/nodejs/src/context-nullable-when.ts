/**
 * `x-telo-context-nullable-when: { at, matches, absent }` — on a binding of an
 * `x-telo-context`, or a member beneath one: the node may be null where the
 * resource's own value at `at` passes the JSON Schema `matches`, or — `absent:
 * true` — where nothing is there. Whatever type the node resolves to (its own
 * keywords, a referrer's, any other typing annotation), null is added to it there.
 *
 * `at` is a Relative JSON Pointer anchored at the context holder — the object
 * holding the field the region is declared on, the item itself for a region
 * declared on a list's items (the holder `x-telo-context-ref-from` reads) —
 * read in `x-telo-context-element-from-item`'s grammar. It is resolved one
 * segment at a time, a schema `default:` filling a member only where the object
 * holding it is present, as validation fills it. `matches` is judged by the
 * three-valued judge deciding a schema default's `if` (`schema-if-judgement.ts`):
 * passing or undecided (a computed value, an unexpanded choice, anywhere in the
 * value) is a match — doubt means null — and only a definite failure is not.
 * `matches` is self-contained: it compiles on its own, naming no named shape.
 *
 * This file is the one reader of the value, of what it decides and of the
 * schema walk its strict half (`annotation-declarations.ts`) reports along —
 * a `matches` that does not compile on its own is that half's to refuse. The
 * scope rule applies it (`cel-scope.ts`).
 *
 * Browser-safe: no Node built-ins.
 */
import { expansionTagOf, isTaggedSentinel } from "@telorun/templating";
import { readRelativePointer, type RelativePointer, type SchemaLevel } from "./element-from-item.js";
import type { NamedShapeLookup } from "./eval-paths.js";
import { propertySchemas } from "./manifest-navigation.js";
import { schemaIfJudgement, shapeNodeValidator } from "./schema-if-judgement.js";
import { followSchemaReferences } from "./schema-reference.js";
import { compileErrorWithoutShapes } from "./schema-validation.js";
import { enclosingKeys, placeAt, type ReadPlace, type ReadReporter } from "./read-place.js";

export const NULLABLE_WHEN = "x-telo-context-nullable-when";

type Schema = Record<string, any>;

const isSchema = (node: unknown): node is Schema => !!node && typeof node === "object" && !Array.isArray(node);

export interface NullableWhen {
  readonly at: RelativePointer;
  /** As written, for a message. */
  readonly pointer: string;
  /** The schema a present value passes to make the node nullable; absent, no
   *  present value does. */
  readonly matches: Schema | undefined;
  readonly absent: boolean;
}

/** The rule `node` declares, or undefined — also for a malformed value, which
 *  the strict half reports. */
export function readNullableWhen(node: unknown): NullableWhen | undefined {
  if (!isSchema(node)) return undefined;
  const value = node[NULLABLE_WHEN];
  if (nullableWhenValueProblem(value) !== undefined) return undefined;
  const { at, matches, absent } = value as { at: string; matches?: Schema; absent: boolean };
  return { at: readRelativePointer(at)!, pointer: at, matches, absent };
}

/** Why a written value is not `{ at, matches, absent }`, or undefined. */
export function nullableWhenValueProblem(value: unknown): string | undefined {
  if (!isSchema(value)) return "it must be an object '{ at, matches, absent }'";
  const extra = Object.keys(value).filter((key) => key !== "at" && key !== "matches" && key !== "absent");
  if (extra.length > 0) return `'${extra[0]}' is not one of its keys — it takes 'at', 'matches' and 'absent'`;
  if (!readRelativePointer(value.at)) {
    return "'at' must be a relative JSON pointer — the levels to climb from the context holder, then a JSON Pointer ('0/options/mode')";
  }
  if (typeof value.absent !== "boolean") return "'absent' must be true or false — whether a value missing at 'at' makes the node nullable";
  if (!("matches" in value)) return value.absent ? undefined : "'matches' is omitted and 'absent' is false, so it never applies";
  if (!isSchema(value.matches)) return "'matches' must be a JSON Schema object the value at 'at' passes to make the node nullable";
  return undefined;
}

/** One step of a concrete data path: a member name or a list index. */
export type DataToken = string | number;

/**
 * Whether `rule` holds for an expression whose region's holder sits at
 * `holder` in `root`; `schemaAt` answers the schema declared at a data path,
 * whose `default:` fills a member the value leaves out.
 */
export function nullableWhenHolds(
  rule: NullableWhen,
  root: unknown,
  holder: readonly DataToken[],
  schemaAt: (tokens: readonly DataToken[]) => Schema | undefined,
): boolean {
  if (rule.at.up > holder.length) return true;
  const tokens: DataToken[] = holder.slice(0, holder.length - rule.at.up);
  let current: unknown = root;
  for (const token of tokens) {
    if (undecided(current)) return true;
    current = current !== null && typeof current === "object" ? (current as Record<string, unknown>)[token as string] : undefined;
  }
  for (const segment of rule.at.segments) {
    if (undecided(current)) return true;
    if (Array.isArray(current) && /^(0|[1-9][0-9]*)$/.test(segment)) {
      tokens.push(Number(segment));
      current = current[Number(segment)];
    } else if (isSchema(current)) {
      tokens.push(segment);
      current = segment in current ? current[segment] : schemaAt(tokens)?.default;
    } else {
      current = undefined;
      break;
    }
  }
  if (current === undefined) return rule.absent;
  if (undecided(current)) return true;
  if (!rule.matches) return false;
  // A `matches` that does not compile is the strict half's to report; in doubt, null.
  if (compileErrorWithoutShapes(rule.matches) !== undefined) return true;
  return matchesJudgement({ schema: rule.matches, root: rule.matches }, current, []) !== false;
}

/** A value whose content is known only once it is evaluated or chosen. */
function undecided(value: unknown): boolean {
  return isTaggedSentinel(value) || expansionTagOf(value) !== undefined;
}

/** `matches` names no named shape, so its judge holds none. */
const NO_SHAPES: NamedShapeLookup = () => undefined;
const isUnexpandedChoice = (value: unknown) => expansionTagOf(value) !== undefined;
let judge: ReturnType<typeof schemaIfJudgement> | undefined;
const matchesJudgement: ReturnType<typeof schemaIfJudgement> = (part, value, keys) =>
  (judge ??= schemaIfJudgement(shapeNodeValidator(NO_SHAPES), { unknown: isUnexpandedChoice }))(part, value, keys);

/** `schema` admitting null as well. An untyped node already admits it. */
export function withNull(schema: Schema): Schema {
  if (schema.type === "null") return schema;
  if (Array.isArray(schema.type)) return schema.type.includes("null") ? schema : { ...schema, type: [...schema.type, "null"] };
  if (typeof schema.type === "string") return { ...schema, type: [schema.type, "null"] };
  if (isSchema(schema.properties) || schema.additionalProperties !== undefined) return { ...schema, type: ["object", "null"] };
  if (Object.keys(schema).length === 0) return schema;
  return { anyOf: [schema, { type: "null" }] };
}

/** A schema node read through its `$ref`s, with the document its own local
 *  references resolve against. */
function deref(node: Schema, document: Schema, shapes: NamedShapeLookup): [Schema, Schema] {
  const reached = followSchemaReferences(node, document, shapes);
  return [reached.node, reached.document ?? document];
}

/** The schema a member name or list index reaches from `node`. */
export function schemaMemberOf(
  node: Schema,
  document: Schema,
  segment: DataToken,
  shapes: NamedShapeLookup,
): [Schema, Schema] | undefined {
  const [resolved, doc] = deref(node, document, shapes);
  if (typeof segment === "number" || /^(0|[1-9][0-9]*)$/.test(segment)) {
    if (isSchema(resolved.items)) return [resolved.items, doc];
    if (typeof segment === "number") return undefined;
  }
  const member = propertySchemas(resolved).find(([key]) => key === segment)?.[1];
  if (isSchema(member)) return [member, doc];
  for (const conjunct of Array.isArray(resolved.allOf) ? resolved.allOf : []) {
    if (!isSchema(conjunct)) continue;
    const found = schemaMemberOf(conjunct, doc, segment, shapes);
    if (found) return found;
  }
  return undefined;
}

/** The schema `root` declares at a data path, through lists and members. */
export function schemaAtData(root: Schema | undefined, tokens: readonly DataToken[], shapes: NamedShapeLookup): Schema | undefined {
  if (!root) return undefined;
  let node: Schema = root;
  let doc: Schema = root;
  for (const token of tokens) {
    const found = schemaMemberOf(node, doc, token, shapes);
    if (!found) return undefined;
    [node, doc] = found;
  }
  return deref(node, doc, shapes)[0];
}

/**
 * Why `rule`, on a binding (or member) of the region declared on the field at
 * `levels[levels.length - 1]`, never decides anything — its `at` names nothing
 * the schema declares, or its `matches` lists a value the target refuses or
 * passes no value the target admits — or undefined. `rootIsResource` says the
 * document is a kind's schema rather than a named shape's.
 */
export function nullableWhenRefusal(
  levels: readonly SchemaLevel[],
  rule: NullableWhen,
  document: Schema,
  shapes: NamedShapeLookup,
  rootIsResource: boolean,
): string | undefined {
  const found = holderPointerTarget(levels, rule.at, document, shapes, rootIsResource);
  if ("refusal" in found) return found.refusal;
  return rule.matches ? matchesRefusal(rule.matches, found.target, found.document, shapes) : undefined;
}

/** Why `matches` lists a value `target` refuses, or passes no value it admits
 *  — decided only where it definitely does not; undefined otherwise. */
function matchesRefusal(matches: Schema, target: Schema, document: Schema, shapes: NamedShapeLookup): string | undefined {
  const listed = listedValues(matches);
  for (const value of listed ?? []) {
    const reason = valueRefusal(value, target);
    if (reason) return `'matches' lists ${describe(value)}, which can never be there: ${reason}`;
  }
  const never = neverPasses(matches, target, document, shapes);
  return never ? `'matches' passes no value the schema admits there: ${never}` : undefined;
}

/** Why no value `target` admits passes `matches`, or undefined where some may. */
function neverPasses(matches: Schema, target: Schema, document: Schema, shapes: NamedShapeLookup): string | undefined {
  if (isSchema(matches.not) && Object.keys(matches.not).length === 0) return "its 'not: {}' refuses every value";
  const own = declaredTypes(matches);
  const admitted = typesOf(target);
  if (own && admitted && !own.some((type) => admitted.some((other) => typesOverlap(type, other)))) {
    return `it takes ${own.join(" or ")} and the value is ${admitted.join(" or ")}`;
  }
  const listed = listedValues(matches);
  if (listed && listed.every((value) => valueRefusal(value, target) !== undefined)) {
    return `the value is never ${listed.map(describe).join(", ")}`;
  }
  const excluded = isSchema(matches.not) ? listedValues(matches.not) : undefined;
  const possible = listedValues(target);
  if (excluded && possible && possible.every((value) => excluded.some((other) => sameJson(value, other)))) {
    return `it refuses ${possible.map(describe).join(", ")}, every value there can be`;
  }
  if (isSchema(matches.contains)) {
    if (target.maxItems === 0) return "its 'contains' needs an item and the list is always empty";
    const items = schemaMemberOf(target, document, 0, shapes);
    if (items) {
      const [node, doc] = deref(items[0], items[1], shapes);
      const reason = neverPasses(matches.contains, node, doc, shapes);
      if (reason) return `no item passes its 'contains': ${reason}`;
    }
  }
  for (const conjunct of Array.isArray(matches.allOf) ? matches.allOf : []) {
    if (!isSchema(conjunct)) continue;
    const reason = neverPasses(conjunct, target, document, shapes);
    if (reason) return reason;
  }
  for (const key of ["anyOf", "oneOf"] as const) {
    const branches = Array.isArray(matches[key]) ? (matches[key] as unknown[]).filter(isSchema) : [];
    if (branches.length === 0) continue;
    const reasons = branches.map((branch) => neverPasses(branch, target, document, shapes));
    if (reasons.every((reason) => reason !== undefined)) return `no branch of its '${key}' passes: ${reasons.join("; ")}`;
  }
  return undefined;
}

/** The values a schema's `const` or `enum` allows, or undefined. */
function listedValues(schema: Schema): readonly unknown[] | undefined {
  if ("const" in schema) return [schema.const];
  return Array.isArray(schema.enum) ? schema.enum : undefined;
}

function declaredTypes(schema: Schema): string[] | undefined {
  if (typeof schema.type === "string") return [schema.type];
  if (Array.isArray(schema.type)) return schema.type.filter((t: unknown): t is string => typeof t === "string");
  return undefined;
}

/** The JSON types a schema admits, read off its `type` or listed values. */
function typesOf(schema: Schema): string[] | undefined {
  const declared = declaredTypes(schema);
  if (declared) return declared;
  const values = listedValues(schema);
  return values ? [...new Set(values.map(jsonTypeOf))] : undefined;
}

function typesOverlap(a: string, b: string): boolean {
  return a === b || (a === "number" && b === "integer") || (a === "integer" && b === "number");
}

function jsonTypeOf(value: unknown): string {
  if (value === null) return "null";
  if (Array.isArray(value)) return "array";
  if (typeof value === "number" || typeof value === "bigint") {
    return typeof value === "bigint" || Number.isInteger(value) ? "integer" : "number";
  }
  return typeof value;
}

function describe(value: unknown): string {
  return JSON.stringify(value) ?? String(value);
}

function sameJson(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  const keysA = Object.keys(a);
  const keysB = Object.keys(b);
  return keysA.length === keysB.length && keysA.every((key) => sameJson((a as any)[key], (b as any)[key]));
}

/** Why `value` can never be where `target` is declared, or undefined. */
function valueRefusal(value: unknown, target: Schema): string | undefined {
  if ("const" in target && !sameJson(target.const, value)) return `the value is always ${describe(target.const)}`;
  if (Array.isArray(target.enum) && !target.enum.some((member) => sameJson(member, value))) {
    return `the value is one of ${target.enum.map(describe).join(", ")}`;
  }
  const types = typesOf(target);
  const own = jsonTypeOf(value);
  if (types && !types.some((type) => type === own || (type === "number" && own === "integer"))) {
    return `the value is ${types.join(" or ")}`;
  }
  return undefined;
}

/**
 * The schema a relative pointer anchored at the context holder names, for a
 * binding (or member) of the region declared on the field at
 * `levels[levels.length - 1]` — or why it names nothing the schema declares.
 */
export function holderPointerTarget(
  levels: readonly SchemaLevel[],
  pointer: RelativePointer,
  document: Schema,
  shapes: NamedShapeLookup,
  rootIsResource: boolean,
): { refusal: string } | { target: Schema; document: Schema } {
  // A region on a list's items is held by the item itself.
  const field = levels.length - 1;
  const holderLevel = levels[field]?.key === "*" ? field : field - 1;
  const at = holderLevel - pointer.up;
  if (at < 0) {
    return {
      refusal: rootIsResource
        ? `it climbs ${pointer.up} level${pointer.up === 1 ? "" : "s"} from the context holder, above the resource`
        : `it climbs ${pointer.up} level${pointer.up === 1 ? "" : "s"} from the context holder, above the named shape, whose holder is not known here`,
    };
  }
  let node: Schema = levels[at]!.node;
  let doc = document;
  for (const segment of pointer.segments) {
    const found = schemaMemberOf(node, doc, segment, shapes);
    if (!found) return { refusal: `it names '${segment}', which the schema does not declare there` };
    [node, doc] = found;
  }
  const [target, targetDocument] = deref(node, doc, shapes);
  return { target, document: targetDocument };
}

/** What `x-telo-context-nullable-when` reads: the value at `at`, from the
 *  object holding the region's field — the item, for a region on a list. */
export const nullableWhenReads: ReadReporter = ({ value, at, item }) => {
  const pointer = isSchema(value) && typeof value.at === "string" ? value.at : undefined;
  if (!pointer || !readRelativePointer(pointer)) return [];
  const seen = new Set<string>();
  const out: ReadPlace[] = [];
  for (const base of [enclosingKeys(at), item]) {
    const keys = placeAt(base, pointer);
    const id = JSON.stringify(keys);
    if (seen.has(id)) continue;
    seen.add(id);
    out.push({ kind: "value", keys });
  }
  return out;
};

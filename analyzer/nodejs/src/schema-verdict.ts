/**
 * Whether a value holding parts not known yet passes a schema node: `true` where
 * it does and `false` where it does not whatever those parts turn out to be,
 * undefined where they decide.
 *
 * A validator answers about the value it is given, and no placeholder answers
 * for every value: one that satisfies nothing FAILS its keyword, which `not`, an
 * `if`, a `oneOf` or a `contains` reads as a definite failure, and it PASSES
 * every keyword that looks at another type only (`pattern`, `required`). So each
 * keyword applying a schema — `$ref`, `allOf`, `anyOf`, `oneOf`, `not`, `if`,
 * the object and the list ones — combines the verdicts of what it applies, and
 * the validator is asked only about a value known whole and about a node's other
 * keywords over the container holding an unknown part: its type, its key and
 * item counts and its required keys are known, its content is compared as the
 * stand-in rule compares it (`stand-in-findings.ts`).
 *
 * The keywords are those the validator asserts (JSON Schema draft-07 and
 * `x-telo-type`); any other is an annotation, as it is to the validator.
 *
 * Browser-safe.
 */
import { isCelRecord, opaqueSchemaView, schemaPattern } from "@telorun/sdk";
import type { SchemaPart } from "./schema-defaults.js";
import type { SchemaNodeValidator } from "./schema-node-validator.js";
import { standInRule, type StandIns } from "./stand-in-findings.js";

export type SchemaVerdict = boolean | undefined;

/** Keywords whose verdict is combined here from the schemas they apply. */
const APPLYING: ReadonlySet<string> = new Set([
  "$ref",
  "allOf",
  "anyOf",
  "oneOf",
  "not",
  "if",
  "properties",
  "patternProperties",
  "additionalProperties",
  "propertyNames",
  "dependencies",
  "items",
  "additionalItems",
  "contains",
]);

/** Every other keyword the validator asserts. */
const ASSERTING: ReadonlySet<string> = new Set([
  "type",
  "const",
  "enum",
  "multipleOf",
  "minimum",
  "maximum",
  "exclusiveMinimum",
  "exclusiveMaximum",
  "minLength",
  "maxLength",
  "pattern",
  "format",
  "minItems",
  "maxItems",
  "uniqueItems",
  "minProperties",
  "maxProperties",
  "required",
  "x-telo-type",
]);

const isSchemaObject = (node: unknown): node is Record<string, any> =>
  !!node && typeof node === "object" && !Array.isArray(node);

const negated = (verdict: SchemaVerdict): SchemaVerdict => (verdict === undefined ? undefined : !verdict);

function every(verdicts: readonly SchemaVerdict[]): SchemaVerdict {
  if (verdicts.includes(false)) return false;
  return verdicts.includes(undefined) ? undefined : true;
}

const some = (verdicts: readonly SchemaVerdict[]): SchemaVerdict => negated(every(verdicts.map(negated)));

function exactlyOne(verdicts: readonly SchemaVerdict[]): SchemaVerdict {
  const passing = verdicts.filter((verdict) => verdict === true).length;
  if (passing > 1) return false;
  return verdicts.includes(undefined) ? undefined : passing === 1;
}

/** An `if`: the branch it takes, or what both answer where it is undecided. */
function branched(condition: SchemaVerdict, then: () => SchemaVerdict, otherwise: () => SchemaVerdict): SchemaVerdict {
  if (condition !== undefined) return condition ? then() : otherwise();
  const taken = then();
  return taken === otherwise() ? taken : undefined;
}

const beneath = (place: string, key: string | number): string =>
  `${place}/${String(key).replace(/~/g, "~0").replace(/\//g, "~1")}`;

/** The verdict of `part` on `value`, in which every part not known yet is the
 *  placeholder `standIns` lists by its JSON Pointer. */
export function schemaVerdict(nodes: SchemaNodeValidator, part: SchemaPart, value: unknown, standIns: StandIns): SchemaVerdict {
  const rule = standInRule(value, standIns);
  const holders = new Set<string>();
  for (let pointer of standIns.keys()) {
    while (pointer !== "") holders.add((pointer = pointer.slice(0, pointer.lastIndexOf("/"))));
  }

  // The nodes being asked of each place: one met again beneath itself there is left undecided.
  const open = new Map<string, Set<object>>();

  /** The verdict of `node` on `held`, which stands at `place`. */
  const at = (node: unknown, held: unknown, place: string): SchemaVerdict => {
    if (typeof node === "boolean") return node;
    if (!isSchemaObject(node)) return undefined;
    if (standIns.has(place)) return onUnknown(node);
    const raised = nodes.findingsWithin(part.root, node, opaqueSchemaView(held));
    // In no held document, or a validation that could not finish.
    if (!Array.isArray(raised)) return undefined;
    if (!holders.has(place)) return raised.length === 0;
    const verdicts: SchemaVerdict[] = raised
      // A shape that holds itself judges a deeper value by the same node: its own findings are at the value itself.
      .filter((finding) => finding.parentSchema === node && !finding.instancePath && !APPLYING.has(finding.keyword))
      .map((finding) => (rule.standing({ ...finding, instancePath: place }) ? false : undefined));
    if (node.uniqueItems === true && Array.isArray(held) && mayRepeat(held, place)) verdicts.push(undefined);
    const asked = open.get(place) ?? new Set();
    if (asked.has(node)) return undefined;
    open.set(place, asked.add(node));
    verdicts.push(...inPlace(node, (child) => at(child, held, place)));
    if (Array.isArray(held)) verdicts.push(...onItems(node, held, place));
    else if (isCelRecord(held)) verdicts.push(...onMembers(node, held, place));
    asked.delete(node);
    return every(verdicts);
  };

  /** What `node` applies to the value it describes itself. */
  const inPlace = (node: Record<string, any>, judge: (child: unknown) => SchemaVerdict): SchemaVerdict[] => {
    const list = (keyword: string): SchemaVerdict[] | undefined =>
      Array.isArray(node[keyword]) ? node[keyword].map((child: unknown) => judge(child)) : undefined;
    const out: SchemaVerdict[] = [];
    if (typeof node.$ref === "string") {
      const target = nodes.reference(node, node.$ref);
      out.push(target && judge(target));
    }
    const [all, any, one] = [list("allOf"), list("anyOf"), list("oneOf")];
    if (all) out.push(every(all));
    if (any) out.push(some(any));
    if (one) out.push(exactlyOne(one));
    if (node.not !== undefined) out.push(negated(judge(node.not)));
    if (node.if !== undefined) {
      out.push(branched(judge(node.if), () => judge(node.then ?? true), () => judge(node.else ?? true)));
    }
    return out;
  };

  const onMembers = (node: Record<string, any>, held: Record<string, unknown>, place: string): SchemaVerdict[] => {
    const keys = Object.keys(held).filter((key) => held[key] !== undefined);
    const properties: Record<string, unknown> = isSchemaObject(node.properties) ? node.properties : {};
    const patterns = Object.entries(isSchemaObject(node.patternProperties) ? node.patternProperties : {}).map(
      ([pattern, child]) => ({ matcher: schemaPattern(pattern, "u"), child }),
    );
    const out: SchemaVerdict[] = [];
    for (const key of keys) {
      const applied = patterns.filter(({ matcher }) => matcher.test(key)).map(({ child }) => child);
      if (Object.hasOwn(properties, key)) applied.push(properties[key]);
      else if (applied.length === 0 && node.additionalProperties !== undefined) applied.push(node.additionalProperties);
      for (const child of applied) out.push(at(child, held[key], beneath(place, key)));
      // A key is known whatever its value is.
      if (node.propertyNames !== undefined) out.push(known(node.propertyNames, key));
    }
    for (const [key, dependency] of Object.entries(isSchemaObject(node.dependencies) ? node.dependencies : {})) {
      if (!keys.includes(key)) continue;
      out.push(Array.isArray(dependency) ? dependency.every((other) => keys.includes(other)) : at(dependency, held, place));
    }
    return out;
  };

  const onItems = (node: Record<string, any>, held: readonly unknown[], place: string): SchemaVerdict[] => {
    const judged = (child: unknown, from: number, to: number): SchemaVerdict[] =>
      held.slice(from, to).map((item, i) => at(child, item, beneath(place, from + i)));
    const out: SchemaVerdict[] = [];
    if (Array.isArray(node.items)) {
      node.items.forEach((child: unknown, i: number) => out.push(...judged(child, i, i + 1)));
      if (node.additionalItems !== undefined) out.push(...judged(node.additionalItems, node.items.length, held.length));
    } else if (node.items !== undefined) out.push(...judged(node.items, 0, held.length));
    if (node.contains !== undefined) out.push(some(judged(node.contains, 0, held.length)));
    return out;
  };

  const known = (node: unknown, held: unknown): SchemaVerdict => {
    if (typeof node === "boolean") return node;
    const raised = isSchemaObject(node) ? nodes.findingsWithin(part.root, node, held) : undefined;
    return Array.isArray(raised) ? raised.length === 0 : undefined;
  };

  /** The verdict of each node on a value nothing is known of, asked once; one
   *  met again while it is being asked is undecided. */
  const unknowns = new Map<object, SchemaVerdict>();
  const onUnknown = (node: unknown): SchemaVerdict => {
    if (typeof node === "boolean") return node;
    if (!isSchemaObject(node)) return undefined;
    if (unknowns.has(node)) return unknowns.get(node);
    unknowns.set(node, undefined);
    // What is applied to a member or an item there may be none of refuses the
    // value in doubt alone, and passes it only by passing every value.
    const applied = [
      ...["properties", "patternProperties", "dependencies"].flatMap((keyword) =>
        isSchemaObject(node[keyword]) ? Object.values(node[keyword]) : [],
      ),
      ...(Array.isArray(node.items) ? node.items : []),
      ...["additionalProperties", "propertyNames", "items", "additionalItems"].flatMap((keyword) =>
        node[keyword] === undefined || Array.isArray(node[keyword]) ? [] : [node[keyword]],
      ),
    ];
    const verdict = every([
      ...Object.keys(node).flatMap((key) => (ASSERTING.has(key) || key === "contains" ? [undefined] : [])),
      ...inPlace(node, onUnknown),
      ...applied.map((child) => onUnknown(child) || undefined),
    ]);
    unknowns.set(node, verdict);
    return verdict;
  };

  /** Whether two items of `items` may turn out equal. */
  const mayRepeat = (items: readonly unknown[], place: string): boolean =>
    items.some((item, i) => items.slice(0, i).some((other, j) => mayEqual(item, other, beneath(place, i), beneath(place, j))));

  const mayEqual = (a: unknown, b: unknown, placeA: string, placeB: string): boolean => {
    if (standIns.has(placeA) || standIns.has(placeB)) return true;
    if (Array.isArray(a) && Array.isArray(b)) {
      return a.length === b.length && a.every((item, i) => mayEqual(item, b[i], beneath(placeA, i), beneath(placeB, i)));
    }
    if (!isCelRecord(a) || !isCelRecord(b)) return a === b;
    const keys = Object.keys(a);
    return (
      keys.length === Object.keys(b).length &&
      keys.every((key) => Object.hasOwn(b, key) && mayEqual(a[key], b[key], beneath(placeA, key), beneath(placeB, key)))
    );
  };

  return at(part.schema, value, "");
}

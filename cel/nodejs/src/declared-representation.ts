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
 * Objects, arrays (`items`, a tuple's `prefixItems`, `additionalItems`), `allOf` parts and
 * `anyOf` / `oneOf` unions are recursed; a union is read through the first branch that can hold
 * the value's own shape. An object's member takes the representation the schema reader types it
 * with: its `properties` entry and then every `patternProperties` entry matching its name, in
 * written order, else `additionalProperties` where neither is there. Patterns are RE2, as
 * `matches` reads one; where one is not, a declared member takes its `properties` entry alone and
 * every other member, `dyn` to the reader, is left alone.
 *
 * References resolve inside the document the schema is given (`#/…`), through a chain of any
 * length; one that leaves it, or loops back to a node of its own chain, leaves the value
 * alone. A schema node already being applied at the same place in the value is skipped, the
 * rest of the node that reached it still applying, so a schema looping through `allOf`,
 * `anyOf` or `oneOf` answers. Containers are copied only where something changed.
 *
 * A schema and a value of any depth are walked from a list on the heap. A node is applied to
 * one value once, so schemas sharing parts cost their nodes and not their paths. An answer a
 * skipped node cut short is remembered only from the visit that entered its place, and read only
 * by another entering one, so shared parts applied at one place inside a loop may still repeat.
 * A value holding itself, under a schema recursing with it, throws a `RangeError`.
 */

import { celUint, isCelRecord } from "./cel-value.js";
import { re2Pattern } from "./regular-expression.js";
import { countTypeVisit } from "./type-visits.js";

type SchemaNode = boolean | { readonly [keyword: string]: unknown };

/** The node-and-document pair a schema is read in. */
export interface DeclaredRepresentationOptions {
  /** The document `#/…` references resolve in; the schema itself when absent. */
  readonly document?: unknown;
}

type SchemaObject = { readonly [keyword: string]: unknown };

/**
 * How deep the walk is before it watches for a value holding itself. Such a value makes the
 * walk deepen without end, so it is met past any depth, and a finite one is not charged.
 */
const WATCHED_DEPTH = 512;

/** What one call holds: its document and, once something needs them, what it remembers. */
interface Walk {
  readonly document: unknown;
  /** What each node holding a `$ref` resolved to. */
  resolved?: Map<SchemaObject, SchemaNode | undefined>;
  /**
   * What each node answered for a value. Kept from the first node with parts, or the first
   * member with several schemas, on: only those lead two ways to one node at one place.
   */
  answered?: Map<SchemaObject, Map<unknown, unknown>>;
  /**
   * What a visit that entered its place answered where a skipped node cut it short: read again
   * only on entering a place, since with another node open there the answer can differ.
   */
  answeredOnEntry?: Map<SchemaObject, Map<unknown, unknown>>;
  /** Each node's `patternProperties`, compiled once; `undefined` where RE2 refuses one of them. */
  patterns?: Map<SchemaObject, readonly MemberPattern[] | undefined>;
  /** Per container, the nodes that entered it from above, watched past {@link WATCHED_DEPTH}. */
  entered?: Map<object, Set<SchemaObject>>;
}

/** One `patternProperties` entry: whether its pattern matches a member's name, and its schema. */
interface MemberPattern {
  readonly matches: (name: string) => boolean;
  readonly schema: unknown;
}

const NO_PATTERNS: readonly MemberPattern[] = [];

/** One node being applied to one value. */
interface Visit {
  readonly node: SchemaObject;
  readonly input: unknown;
  result: unknown;
  /** The nodes with parts being applied at this place; absent where this node has none. */
  readonly open: Set<SchemaObject> | undefined;
  /** Whether this is the visit that entered its place in the value. */
  readonly entry: boolean;
  /** Whether a node skipped beneath it at this place makes its answer depend on what is open. */
  cut: boolean;
  /** The `allOf` parts, then `anyOf`, `oneOf` and the members, in turn. */
  stage: "allOf" | "anyOf" | "oneOf" | "members";
  /** The part or member the stage is at. */
  at: number;
  /** How many members `result` holds, once the members are being read. */
  length: number;
  /** A record's members; absent for an array, whose items are read in place. */
  entries?: readonly (readonly [string, unknown])[];
  /** The node's patterns, once a record's members are being read; absent where RE2 refuses one. */
  patterns?: readonly MemberPattern[];
  /** The schemas the member at `at` still takes, in turn, beneath the one being applied; last first. */
  waiting?: SchemaObject[];
  copy?: unknown[] | Record<string, unknown>;
}

/** `value` with each integer node's exact whole number as an int64, see the file header. */
export function representBySchema(value: unknown, schema: unknown, options: DeclaredRepresentationOptions = {}): unknown {
  return represent(value, schema as SchemaNode, { document: options.document ?? schema });
}

function isObject(node: unknown): node is SchemaObject {
  return typeof node === "object" && node !== null && !Array.isArray(node);
}

function referenced(reference: string, document: unknown): SchemaNode | undefined {
  if (reference !== "#" && !reference.startsWith("#/")) return undefined;
  let target: unknown = document;
  for (const raw of reference === "#" ? [] : reference.slice(2).split("/")) {
    const key = raw.replace(/~1/g, "/").replace(/~0/g, "~");
    if (!isObject(target) && !Array.isArray(target)) return undefined;
    target = (target as Record<string, unknown>)[key];
  }
  return typeof target === "boolean" || isObject(target) ? target : undefined;
}

/** The node at the end of a chain of `$ref`s; `undefined` where it leaves the document or loops. */
function resolveLocal(node: SchemaObject, walk: Walk): SchemaNode | undefined {
  if (typeof node.$ref !== "string") return node;
  const chain = new Set<SchemaObject>();
  let current: SchemaNode | undefined = node;
  while (isObject(current) && typeof current.$ref === "string") {
    if (walk.resolved?.has(current)) {
      current = walk.resolved.get(current);
      break;
    }
    if (chain.has(current)) {
      current = undefined;
      break;
    }
    chain.add(current);
    current = referenced(current.$ref, walk.document);
  }
  const resolved = (walk.resolved ??= new Map());
  for (const link of chain) resolved.set(link, current);
  return current;
}

function typesOf(node: { readonly [keyword: string]: unknown }): readonly string[] {
  const type = node.type;
  return typeof type === "string" ? [type] : Array.isArray(type) ? type.filter((t): t is string => typeof t === "string") : [];
}

/** Whether the node could hold a value of this value's own JSON shape. */
function admitsShape(node: SchemaNode, value: unknown, walk: Walk): boolean {
  if (!isObject(node)) return node === true;
  const resolved = resolveLocal(node, walk);
  if (!isObject(resolved)) return resolved === true;
  const declared = typesOf(resolved);
  const kind =
    value === null ? "null" : Array.isArray(value) ? "array" : typeof value === "number" ? "number" : typeof value;
  if (declared.length > 0) {
    return declared.some((t) => t === kind || (t === "integer" && kind === "number" && Number.isInteger(value)));
  }
  return true;
}

/** What the node's own `type` makes of a number. */
function numberAt(node: SchemaObject, value: number): unknown {
  if (!typesOf(node).includes("integer") || !Number.isSafeInteger(value)) return value;
  return node.format === "uint64" && value >= 0 ? celUint(BigInt(value)) : BigInt(value);
}

/** `-0` apart from `0`, which a map's keys do not tell apart. */
const NEGATIVE_ZERO = Symbol("-0");
const answerKey = (value: unknown): unknown => (Object.is(value, -0) ? NEGATIVE_ZERO : value);

function represent(value: unknown, schema: SchemaNode, walk: Walk): unknown {
  const visits: Visit[] = [];
  let answer: unknown = value;

  // Answers `input` under `slot` at once, or puts the visit that will on the list.
  // `open` is the place's own, absent where `input` is a member and so a new place.
  const enter = (input: unknown, slot: unknown, open: Set<SchemaObject> | undefined): boolean => {
    answer = input;
    if (!isObject(slot)) return true;
    const node = resolveLocal(slot, walk);
    if (!isObject(node)) return true;
    if (open?.has(node)) {
      visits[visits.length - 1]!.cut = true;
      return true;
    }
    const parts = Array.isArray(node.allOf) || Array.isArray(node.anyOf) || Array.isArray(node.oneOf);
    const container = typeof input === "object" && input !== null;
    // With no parts and no members, the node's own type is the whole of its answer.
    if (!parts && !container) {
      countTypeVisit();
      if (typeof input === "number") answer = numberAt(node, input);
      return true;
    }
    if (parts) walk.answered ??= new Map();
    const entry = open === undefined;
    let known = walk.answered?.get(node);
    if (entry && !known?.has(answerKey(input))) known = walk.answeredOnEntry?.get(node);
    if (known?.has(answerKey(input))) {
      answer = known.get(answerKey(input));
      return true;
    }
    if (entry && container && visits.length >= WATCHED_DEPTH) {
      // The same node entering the same container again beneath itself repeats for ever.
      const entered = (walk.entered ??= new Map());
      let above = entered.get(input);
      if (above?.has(node)) throw new RangeError("representBySchema: the value holds itself");
      if (!above) entered.set(input, (above = new Set()));
      above.add(node);
    }
    countTypeVisit();
    let place = open;
    if (parts) (place ??= new Set()).add(node);
    visits.push({ node, input, result: input, open: place, entry, cut: false, stage: "allOf", at: 0, length: -1 });
    return false;
  };

  if (enter(value, schema, undefined)) return answer;
  // Set once a visit or an immediate answer has one to hand to the visit beneath.
  let answered = false;
  while (visits.length > 0) {
    const visit = visits[visits.length - 1]!;
    const { node } = visit;
    if (answered) {
      answered = false;
      const next = visit.waiting?.pop();
      if (next !== undefined) {
        answered = enter(answer, next, undefined);
        continue;
      }
      if (visit.stage === "members") place(visit, answer);
      else visit.result = answer;
    }
    if (visit.stage === "allOf") {
      const parts = node.allOf;
      if (Array.isArray(parts) && visit.at < parts.length) {
        answered = enter(visit.result, parts[visit.at++], visit.open);
        continue;
      }
      visit.stage = "anyOf";
      visit.at = 0;
    }
    if (visit.stage === "anyOf" || visit.stage === "oneOf") {
      const branches = node[visit.stage];
      if (Array.isArray(branches) && visit.at === 0) {
        const branch = (branches as SchemaNode[]).find((candidate) => admitsShape(candidate, visit.result, walk));
        if (branch !== undefined) {
          visit.at = 1;
          answered = enter(visit.result, branch, visit.open);
          continue;
        }
      }
      visit.at = 0;
      if (visit.stage === "anyOf") {
        visit.stage = "oneOf";
        continue;
      }
      visit.stage = "members";
    }
    if (visit.length < 0) readMembers(visit, walk);
    if (visit.at < visit.length) {
      const { at, entries } = visit;
      let member: unknown;
      let slot: unknown;
      if (entries) {
        const [key, held] = entries[at]!;
        member = held;
        slot = memberSchema(visit, key, walk);
      } else if (at in (visit.result as unknown[])) {
        member = (visit.result as unknown[])[at];
        slot = itemSchema(node, at);
      }
      if (isObject(slot)) answered = enter(member, slot, undefined);
      else visit.at += 1;
      continue;
    }
    visits.pop();
    visit.open?.delete(node);
    if (visit.entry) walk.entered?.get(visit.input as object)?.delete(node);
    answer = visit.copy ?? visit.result;
    answered = true;
    // What was skipped was open at this place, so the visit beneath is cut with it.
    if (visit.cut && !visit.entry) visits[visits.length - 1]!.cut = true;
    else if (visit.cut) remember((walk.answeredOnEntry ??= new Map()), node, visit.input, answer);
    else if (walk.answered) remember(walk.answered, node, visit.input, answer);
  }
  return answer;
}

function remember(memo: Map<SchemaObject, Map<unknown, unknown>>, node: SchemaObject, input: unknown, answer: unknown): void {
  let known = memo.get(node);
  if (!known) memo.set(node, (known = new Map()));
  known.set(answerKey(input), answer);
}

/** Applies the node's own type to a number, and finds what `result` holds for its members. */
function readMembers(visit: Visit, walk: Walk): void {
  const { node, result } = visit;
  visit.at = 0;
  visit.length = 0;
  if (typeof result === "number") {
    visit.result = numberAt(node, result);
  } else if (Array.isArray(result)) {
    visit.length = result.length;
  } else if (isCelRecord(result)) {
    visit.entries = Object.entries(result);
    visit.length = visit.entries.length;
    visit.patterns = memberPatterns(node, walk);
  }
}

/** Takes the answer for the member a visit is at, copying its container on the first change. */
function place(visit: Visit, written: unknown): void {
  const at = visit.at++;
  const { entries } = visit;
  const items = visit.result as unknown[];
  if (written === (entries ? entries[at]![1] : items[at])) return;
  if (!entries) {
    ((visit.copy ??= items.slice()) as unknown[])[at] = written;
    return;
  }
  visit.copy ??= { ...(visit.result as object) };
  Object.defineProperty(visit.copy, entries[at]![0], { value: written, enumerable: true, writable: true, configurable: true });
}

function itemSchema(node: SchemaObject, at: number): unknown {
  const tuple = Array.isArray(node.prefixItems) ? node.prefixItems : Array.isArray(node.items) ? node.items : undefined;
  if (tuple === undefined) return node.items;
  if (at < tuple.length) return tuple[at];
  return Array.isArray(node.prefixItems) ? node.items : node.additionalItems;
}

/** The node's `patternProperties` as RE2 reads them, or nothing where it refuses one: that one could match any member. */
function memberPatterns(node: SchemaObject, walk: Walk): readonly MemberPattern[] | undefined {
  if (!isObject(node.patternProperties)) return NO_PATTERNS;
  if (walk.patterns?.has(node)) return walk.patterns.get(node);
  let patterns: MemberPattern[] | undefined = [];
  for (const [text, schema] of Object.entries(node.patternProperties)) {
    const read = re2Pattern(text);
    if ("refused" in read) {
      patterns = undefined;
      break;
    }
    patterns.push({ matches: (name) => read.pattern.matcher(name).find(), schema });
  }
  (walk.patterns ??= new Map()).set(node, patterns);
  return patterns;
}

/** The first schema the member named `key` takes, those after it left `waiting` on the visit. */
function memberSchema(visit: Visit, key: string, walk: Walk): unknown {
  const { node, patterns } = visit;
  const properties = node.properties;
  const declared = isObject(properties) && Object.prototype.hasOwnProperty.call(properties, key);
  if (patterns === undefined) return declared ? properties[key] : undefined;
  if (patterns.length === 0) return declared ? properties[key] : node.additionalProperties;
  const matching = patterns.filter((pattern) => pattern.matches(key)).map((pattern) => pattern.schema);
  if (!declared && matching.length === 0) return node.additionalProperties;
  // A schema that is no object says nothing about a representation.
  const applying = (declared ? [properties[key], ...matching] : matching).filter(isObject);
  if (applying.length > 1) {
    walk.answered ??= new Map();
    visit.waiting = applying.slice(1).reverse();
  }
  return applying[0];
}

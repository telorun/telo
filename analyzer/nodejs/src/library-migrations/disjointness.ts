/**
 * The proof that a migration rule's `match:` is DISJOINT from the current
 * spelling of the type it rewrites — what makes a migration idempotent without a
 * version stamp: a node already in the current spelling can never be matched.
 *
 * The proof reads the schema validation applies, and reads it as at least as
 * permissive as it is, so it refuses a rule only where that reading accepts a
 * matched value:
 *
 * - a local or named `$ref` is followed;
 * - a `oneOf` / `anyOf` refuses only what every branch refuses, an `allOf` what
 *   any one part refuses;
 * - an object refuses an extra key only where it declares
 *   `additionalProperties: false` and no `patternProperties`; at a kind's root
 *   the injected `kind` and `metadata` are never extra;
 * - `type`, `const`, `enum`, `required`, `properties`, `additionalProperties`
 *   and `items` are judged; every other keyword (`not`, `if` / `then`,
 *   `pattern`, `format`, `patternProperties`, dependencies, bounds) is read as
 *   accepting everything;
 * - a reference slot accepts any `!ref` or declaration: a tagged value, or a map
 *   holding `kind`, so a match of maps without `kind` is disjoint from it.
 *
 * Browser-safe: no Node built-ins.
 */
import type { NamedShapeLookup } from "../eval-paths.js";
import { isRefSlot } from "../ref-slot.js";
import { OpenNodes, resolveSchemaReference, ROOT_PATH, SharedPaths, walkDepthFirst, type NodeVisit, type PathId } from "../schema-reference.js";
import {
  isMigrationMap,
  matchTypes,
  migrationMatchHolds,
  migrationValuesEqual,
  pinsValues,
  type MigrationMatch,
} from "./match.js";

type Schema = Record<string, any>;

/** What the proof judges against one schema node: a match, or one concrete
 *  value (a value a match pins, or a member of one). */
type Shape = { readonly match: MigrationMatch } | { readonly value: unknown };

type ValueClass = "null" | "boolean" | "string" | "integer" | "fraction" | "object" | "array";

const ALL_CLASSES: readonly ValueClass[] = ["null", "boolean", "string", "integer", "fraction", "object", "array"];

const UNJUDGED_KEYWORDS: readonly string[] = [
  "not",
  "if",
  "then",
  "else",
  "pattern",
  "format",
  "patternProperties",
  "dependencies",
  "dependentRequired",
  "dependentSchemas",
  "propertyNames",
  "minLength",
  "maxLength",
  "minimum",
  "maximum",
  "exclusiveMinimum",
  "exclusiveMaximum",
  "multipleOf",
  "minItems",
  "maxItems",
  "uniqueItems",
  "contains",
  "minProperties",
  "maxProperties",
];

/** Why a reading the proof makes accepts a matched value at one place. */
export type OverlapNote =
  | { readonly kind: "open"; readonly key: string; readonly pointer: string }
  | { readonly kind: "declared"; readonly key: string; readonly pointer: string }
  | { readonly kind: "unjudged"; readonly keyword: string; readonly pointer: string }
  | { readonly kind: "reference-slot"; readonly pointer: string };

/** The branch of the current schema a match was not proved disjoint from. */
export interface OverlappingBranch {
  /** `oneOf` / `anyOf` and the branch's index, or undefined for a schema that
   *  is no union at its root. */
  readonly union?: { readonly keyword: "oneOf" | "anyOf"; readonly index: number };
  /** The value the branch pins at a member (`type: { const: link }`), if any. */
  readonly tag?: { readonly key: string; readonly value: string };
  readonly title?: string;
  /** The keys the branch requires. */
  readonly required: readonly string[];
  /** The keys the branch declares, when it refuses every other key. */
  readonly closedKeys?: ReadonlySet<string>;
}

/** A match the proof could not separate from the current schema. */
export interface MatchOverlap {
  readonly branch: OverlappingBranch;
  readonly notes: readonly OverlapNote[];
}

export interface DisjointnessOptions {
  /** Resolves a named shape's id to its schema. */
  readonly lookup: NamedShapeLookup;
  /** Keys every value at the schema's root may hold beside what it declares —
   *  a kind's injected `kind` and `metadata`. */
  readonly injectedRootKeys?: ReadonlySet<string>;
}

/** Notes in the order they were made, those of a verdict another is made of held whole. */
type Notes = readonly (OverlapNote | Notes)[];

interface Verdict {
  readonly refused: boolean;
  readonly notes: Notes;
}

const REFUSED: Verdict = { refused: true, notes: [] };
const ACCEPTED: Verdict = { refused: false, notes: [] };

function isSchema(node: unknown): node is Schema {
  return node !== null && typeof node === "object" && !Array.isArray(node);
}

function classOf(value: unknown): ValueClass | undefined {
  if (value === null) return "null";
  if (typeof value === "boolean") return "boolean";
  if (typeof value === "string") return "string";
  if (typeof value === "bigint") return "integer";
  if (typeof value === "number") return Number.isInteger(value) ? "integer" : "fraction";
  if (Array.isArray(value)) return "array";
  if (isMigrationMap(value)) return "object";
  return undefined;
}

function classesOfType(type: unknown): Set<ValueClass> | undefined {
  if (type === undefined) return undefined;
  const names = Array.isArray(type) ? type : [type];
  const classes = new Set<ValueClass>();
  for (const name of names) {
    if (name === "number") {
      classes.add("integer");
      classes.add("fraction");
    } else if (name === "integer") classes.add("integer");
    else if (ALL_CLASSES.includes(name as ValueClass)) classes.add(name as ValueClass);
  }
  return classes;
}

function present(map: Record<string, unknown>, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(map, key) && map[key] !== undefined;
}

/** The values a shape can only be, when it pins them. */
function pinnedValues(shape: Shape): unknown[] | undefined {
  if ("value" in shape) return [shape.value];
  const match = shape.match;
  if (!pinsValues(match)) return undefined;
  const candidates = Object.prototype.hasOwnProperty.call(match, "const") ? [match.const] : [...(match.enum ?? [])];
  return candidates.filter((value) => migrationMatchHolds(match, value));
}

function shapeClasses(shape: Shape): Set<ValueClass> {
  if ("value" in shape) {
    const cls = classOf(shape.value);
    return new Set(cls ? [cls] : []);
  }
  return classesOfType(matchTypes(shape.match)) ?? new Set(ALL_CLASSES);
}

function shapeHolds(shape: Shape, value: unknown): boolean {
  return "value" in shape ? migrationValuesEqual(shape.value, value) : migrationMatchHolds(shape.match, value);
}

function requiredKeys(shape: Shape): readonly string[] {
  if ("value" in shape) return isMigrationMap(shape.value) ? Object.keys(shape.value).filter((k) => present(shape.value as Record<string, unknown>, k)) : [];
  return shape.match.required ?? [];
}

function isAbsent(shape: Shape, key: string): boolean {
  if ("value" in shape) return isMigrationMap(shape.value) && !present(shape.value, key);
  return shape.match.properties?.[key] === false;
}

/** The member shape at `key`, or undefined when the shape says nothing of it. */
function memberShape(shape: Shape, key: string): Shape | undefined {
  if ("value" in shape) return isMigrationMap(shape.value) && present(shape.value, key) ? { value: shape.value[key] } : undefined;
  const member = shape.match.properties?.[key];
  return member === undefined || member === false ? undefined : { match: member };
}

function childPointer(pointer: string, key: string): string {
  return `${pointer}/${key.replace(/~/g, "~0").replace(/\//g, "~1")}`;
}

/** The match every value satisfies. */
const ANYTHING: Shape = { match: {} };

/** Where a schema node is read; the pointer is empty exactly at the root. */
interface Place {
  readonly pointer: string;
  readonly root: boolean;
}

/** One question of the proof: whether `node`, written in `document`, refuses `shape` at `at`. */
interface Asked {
  readonly node: unknown;
  readonly document: Schema | undefined;
  readonly shape: Shape;
  readonly at: Place;
}

/** A question being answered, asking what it rests on. */
type Answering = Generator<Asked, Verdict, Verdict>;

interface Frame {
  readonly answering: Answering;
  readonly depth: number;
  /** The node in its document with the shape it is read against, open until it is answered. */
  readonly open: PathId | undefined;
  readonly question: PathId;
  /** How deep the least deep question stands that was met again at or beneath this one. */
  closes: number;
}

/** What a reference slot says of `shape`: it accepts a tagged value or a declaration. */
function slotVerdict(shape: Shape, at: Place): Verdict {
  // A declaration is a map holding `kind`, so a map without it is neither that nor a `!ref`.
  const classes = shapeClasses(shape);
  if (classes.size > 0 && [...classes].every((c) => c === "object") && isAbsent(shape, "kind")) return REFUSED;
  return { refused: false, notes: [{ kind: "reference-slot", pointer: at.pointer || "/" }] };
}

/** Each of `values` must be refused. */
function* refusesEach(node: Schema, document: Schema | undefined, values: readonly unknown[], at: Place): Answering {
  for (const value of values) {
    const verdict = yield { node, document, shape: { value }, at };
    if (!verdict.refused) return verdict;
  }
  return REFUSED;
}

/** The questions of one rule, each answered once unless its answer rests on itself. */
class Proof {
  private readonly open = new OpenNodes<PathId, Frame>();
  private readonly keys = new SharedPaths<unknown>();
  private readonly answers = new Map<PathId, Verdict>();

  constructor(private readonly options: DisjointnessOptions) {}

  refuses(node: unknown, document: Schema | undefined, shape: Shape, at: Place): Verdict {
    const frames: Frame[] = [];
    const ask = (asked: Asked): Verdict | undefined => {
      if (asked.node === false) return REFUSED;
      if (!isSchema(asked.node)) return ACCEPTED;
      if (isRefSlot(asked.node)) return slotVerdict(asked.shape, asked.at);
      const { node: asker, document: within, shape: held, at: place } = asked;
      // A shape and one extending it share objects, which say something else in each document.
      const located = this.keys.extend(this.keys.extend(ROOT_PATH, asker), within);
      const read = this.keys.extend(located, "match" in held ? held.match : held.value);
      const question = this.keys.extend(read, place.pointer);
      const known = this.answers.get(question);
      if (known) return known;
      // A pinned match is the values it pins, each opened as it is read.
      const values = "match" in held ? pinnedValues(held) : undefined;
      const answering = values ? refusesEach(asker, within, values, place) : this.refusesNode(asker, within, held, place);
      const frame: Frame = { answering, depth: frames.length, open: values ? undefined : read, question, closes: Infinity };
      if (!values && !this.open.enter(read, frame)) {
        const from = frames.at(-1)!;
        from.closes = Math.min(from.closes, this.open.enteredWith(read)!.depth);
        return ACCEPTED;
      }
      frames.push(frame);
      return undefined;
    };

    let verdict = ask({ node, document, shape, at });
    for (let frame = frames.at(-1); frame; frame = frames.at(-1)) {
      const next = frame.answering.next(verdict!);
      if (!next.done) {
        verdict = ask(next.value);
        continue;
      }
      verdict = next.value;
      frames.pop();
      if (frame.open !== undefined) this.open.leave(frame.open);
      if (frame.closes > frame.depth) this.answers.set(frame.question, verdict);
      const from = frames.at(-1);
      if (from) from.closes = Math.min(from.closes, frame.closes);
    }
    return verdict!;
  }

  private *refusesNode(node: Schema, document: Schema | undefined, shape: Shape, at: Place): Answering {
    const notes: (OverlapNote | Notes)[] = [];
    if (typeof node.$ref === "string") {
      const target = resolveSchemaReference(node.$ref, document ?? node, this.options.lookup);
      if (target) {
        const verdict = yield { node: target.node, document: target.document, shape, at };
        if (verdict.refused) return REFUSED;
        notes.push(verdict.notes);
      }
    }
    if (Array.isArray(node.allOf)) {
      for (const part of node.allOf) {
        const verdict = yield { node: part, document, shape, at };
        if (verdict.refused) return REFUSED;
        notes.push(verdict.notes);
      }
    }
    for (const keyword of ["anyOf", "oneOf"] as const) {
      const branches = node[keyword];
      if (!Array.isArray(branches) || branches.length === 0) continue;
      let accepting: Verdict | undefined;
      for (const branch of branches) {
        const verdict = yield { node: branch, document, shape, at };
        if (verdict.refused) continue;
        accepting = verdict;
        break;
      }
      if (!accepting) return REFUSED;
      notes.push(accepting.notes);
    }
    const own = yield* this.ownRefuses(node, document, shape, at);
    if (own.refused) return REFUSED;
    notes.push(own.notes);
    for (const keyword of UNJUDGED_KEYWORDS) {
      if (node[keyword] !== undefined) notes.push({ kind: "unjudged", keyword, pointer: at.pointer || "/" });
    }
    return { refused: false, notes };
  }

  private *ownRefuses(node: Schema, document: Schema | undefined, shape: Shape, at: Place): Answering {
    const allowed = classesOfType(node.type);
    const classes = [...shapeClasses(shape)].filter((cls) => !allowed || allowed.has(cls));
    if (classes.length === 0) return REFUSED;

    const pinned = Object.prototype.hasOwnProperty.call(node, "const")
      ? [node.const]
      : Array.isArray(node.enum)
        ? (node.enum as unknown[])
        : undefined;
    if (pinned && !pinned.some((value) => classes.includes(classOf(value)!) && shapeHolds(shape, value))) {
      return REFUSED;
    }

    for (const cls of classes) {
      if (cls !== "object" && cls !== "array") return ACCEPTED;
      const verdict = yield* cls === "object"
        ? this.objectRefuses(node, document, shape, at)
        : this.arrayRefuses(node, document, shape, at);
      if (!verdict.refused) return verdict;
    }
    return REFUSED;
  }

  /** What the node says of a key it may hold: refused, accepted unread, or the
   *  schema it is read against. */
  private memberSchema(
    node: Schema,
    key: string,
    at: Place,
  ): "refused" | "accepted" | "open" | { readonly node: unknown } {
    if (isSchema(node.properties) && Object.prototype.hasOwnProperty.call(node.properties, key)) {
      return { node: node.properties[key] };
    }
    if (at.root && this.options.injectedRootKeys?.has(key)) return "accepted";
    if (isSchema(node.patternProperties) && Object.keys(node.patternProperties).length > 0) return "accepted";
    const extra = node.additionalProperties;
    if (extra === false) return "refused";
    if (isSchema(extra)) return { node: extra };
    return "open";
  }

  private *objectRefuses(node: Schema, document: Schema | undefined, shape: Shape, at: Place): Answering {
    const notes: (OverlapNote | Notes)[] = [];
    const required = requiredKeys(shape);
    for (const key of required) {
      if (isAbsent(shape, key)) return REFUSED;
      const member = this.memberSchema(node, key, at);
      if (member === "refused") return REFUSED;
      if (member === "open") {
        notes.push({ kind: "open", key, pointer: at.pointer });
        continue;
      }
      if (member === "accepted") continue;
      const inner = memberShape(shape, key) ?? ANYTHING;
      const verdict = yield { node: member.node, document, shape: inner, at: { pointer: childPointer(at.pointer, key), root: false } };
      if (verdict.refused) return REFUSED;
      notes.push({ kind: "declared", key, pointer: at.pointer }, verdict.notes);
    }
    const declaredRequired = Array.isArray(node.required) ? (node.required as unknown[]) : [];
    for (const key of declaredRequired) {
      if (typeof key !== "string" || required.includes(key)) continue;
      if (isAbsent(shape, key)) return REFUSED;
      const inner = memberShape(shape, key);
      if (!inner) continue;
      const member = this.memberSchema(node, key, at);
      if (member === "refused") return REFUSED;
      if (typeof member !== "object") continue;
      const verdict = yield { node: member.node, document, shape: inner, at: { pointer: childPointer(at.pointer, key), root: false } };
      if (verdict.refused) return REFUSED;
      notes.push(verdict.notes);
    }
    return { refused: false, notes };
  }

  private *arrayRefuses(node: Schema, document: Schema | undefined, shape: Shape, at: Place): Answering {
    if (!("value" in shape) || !Array.isArray(shape.value) || !isSchema(node.items)) return ACCEPTED;
    const notes: Notes[] = [];
    for (const [index, item] of shape.value.entries()) {
      const verdict = yield { node: node.items, document, shape: { value: item }, at: { pointer: `${at.pointer}/${index}`, root: false } };
      if (verdict.refused) return REFUSED;
      notes.push(verdict.notes);
    }
    return { refused: false, notes };
  }
}

/** `node` with every `$ref` it is followed, and the document it lies in. */
function followed(node: Schema, document: Schema, lookup: NamedShapeLookup): { node: Schema; document: Schema } {
  const seen = new Set<object>();
  let at = { node, document };
  while (typeof at.node.$ref === "string" && !seen.has(at.node)) {
    seen.add(at.node);
    const next = resolveSchemaReference(at.node.$ref, at.document, lookup);
    if (!next || !isSchema(next.node)) break;
    at = { node: next.node, document: next.document };
  }
  return at;
}

function describeBranch(
  node: Schema,
  document: Schema,
  lookup: NamedShapeLookup,
  union: OverlappingBranch["union"],
): OverlappingBranch {
  const branch = followed(node, document, lookup).node;
  const properties = isSchema(branch.properties) ? branch.properties : {};
  let tag: OverlappingBranch["tag"];
  for (const [key, member] of Object.entries(properties)) {
    if (!isSchema(member)) continue;
    const pinned = typeof member.const === "string"
      ? member.const
      : Array.isArray(member.enum) && member.enum.length === 1 && typeof member.enum[0] === "string"
        ? member.enum[0]
        : undefined;
    if (pinned !== undefined) {
      tag = { key, value: pinned };
      break;
    }
  }
  const closed = branch.additionalProperties === false && !(isSchema(branch.patternProperties) && Object.keys(branch.patternProperties).length > 0);
  return {
    ...(union ? { union } : {}),
    ...(tag ? { tag } : {}),
    ...(typeof branch.title === "string" ? { title: branch.title } : {}),
    required: Array.isArray(branch.required) ? branch.required.filter((k: unknown): k is string => typeof k === "string") : [],
    ...(closed ? { closedKeys: new Set(Object.keys(properties)) } : {}),
  };
}

/**
 * Undefined when `match` is proved disjoint from `schema`, the current schema of
 * the type a rule rewrites; otherwise the branch the proof could not separate it
 * from — the first branch of the schema's root union that accepts a matched
 * value, or the whole schema — and why that branch's reading accepts one.
 */
export function matchOverlap(
  schema: Schema,
  match: MigrationMatch,
  options: DisjointnessOptions,
): MatchOverlap | undefined {
  const proof = new Proof(options);
  const at: Place = { pointer: "", root: true };
  const verdict = proof.refuses(schema, schema, { match }, at);
  if (verdict.refused) return undefined;
  const root = followed(schema, schema, options.lookup);
  for (const keyword of ["oneOf", "anyOf"] as const) {
    const branches = root.node[keyword];
    if (!Array.isArray(branches)) continue;
    for (const [index, branch] of branches.entries()) {
      const branchVerdict = proof.refuses(branch, root.document, { match }, at);
      if (branchVerdict.refused) continue;
      return {
        branch: describeBranch(branch, root.document, options.lookup, { keyword, index }),
        notes: distinctNotes(branchVerdict.notes),
      };
    }
  }
  return { branch: describeBranch(root.node, root.document, options.lookup, undefined), notes: distinctNotes(verdict.notes) };
}

/** Each note once, in the order it was first made. */
function distinctNotes(notes: Notes): OverlapNote[] {
  const met = new Set<Notes>();
  const distinct = new Map<string, OverlapNote>();
  const open = [notes[Symbol.iterator]()];
  for (let at = open.at(-1); at; at = open.at(-1)) {
    const next = at.next();
    if (next.done) open.pop();
    else if (isNotes(next.value)) {
      if (!met.has(next.value)) open.push(next.value[Symbol.iterator]());
      met.add(next.value);
    } else {
      const key = JSON.stringify(next.value);
      if (!distinct.has(key)) distinct.set(key, next.value);
    }
  }
  return [...distinct.values()];
}

const isNotes = (note: OverlapNote | Notes): note is Notes => Array.isArray(note);

/** Every schema node `segments` reach from `node`, through references, unions,
 *  `allOf`, `properties`, `additionalProperties` and `items`. */
export function schemaNodesAt(
  node: unknown,
  document: Schema,
  segments: readonly string[],
  lookup: NamedShapeLookup,
): Schema[] {
  const found = new Set<Schema>();
  const places = new SharedPaths<unknown>();
  interface NodeAt extends NodeVisit {
    readonly node: Schema;
    readonly document: Schema;
  }
  const visit = (current: unknown, doc: Schema, depth: number): NodeAt[] =>
    // A node is read again at each segment it is reached for.
    isSchema(current) ? [{ node: current, document: doc, value: depth, place: places.extend(places.extend(ROOT_PATH, depth), doc) }] : [];
  const [start] = visit(node, document, 0);
  if (!start) return [];
  walkDepthFirst(start, ({ node: current, document: doc, value }) => {
    const depth = value as number;
    if (depth === segments.length) found.add(current);
    const target = typeof current.$ref === "string" ? resolveSchemaReference(current.$ref, doc, lookup) : undefined;
    const next = [
      ...(target ? visit(target.node, target.document, depth) : []),
      ...["allOf", "anyOf", "oneOf"].flatMap((keyword) =>
        Array.isArray(current[keyword]) ? (current[keyword] as unknown[]).flatMap((part) => visit(part, doc, depth)) : [],
      ),
    ];
    if (depth === segments.length) return next;
    const segment = segments[depth]!;
    if (isSchema(current.properties) && Object.prototype.hasOwnProperty.call(current.properties, segment)) {
      next.push(...visit(current.properties[segment], doc, depth + 1));
    } else {
      next.push(...visit(current.additionalProperties, doc, depth + 1));
    }
    if (/^\d+$/.test(segment)) next.push(...visit(current.items, doc, depth + 1));
    return next;
  });
  return [...found];
}

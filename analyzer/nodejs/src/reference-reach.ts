/**
 * What a kind's schema REACHES: every slot through which a resource of it drives
 * another (a reference, a step body) or hands its contents elsewhere (an
 * execution scope, an `x-telo-schema-from` shape) — one traversal, read through
 * views that differ only in what they keep.
 *
 * The traversal decides once where it goes:
 *
 * - a local `$ref` is followed, against the document it sits in; a reference
 *   back to a node already on the descent is a back-edge, recorded rather than
 *   unrolled, so a recursive shape stays finite here;
 * - the root's `properties`, its `anyOf` / `oneOf` / `allOf` branches and its
 *   `additionalProperties` are all walked;
 * - it stops at `x-telo-scope`, at `x-telo-schema-from` and at a step body —
 *   except that a step list whose `items` node is itself a reference slot
 *   (directly or through a local `$ref`) has its items walked as any slot is;
 * - a non-local `$ref` is a stop too: the reference is recorded, and a consumer
 *   that can resolve a NAMED SHAPE ({@link ShapeResolver}) walks the reach of
 *   what it names there — the whole shape, or the member a JSON Pointer into it
 *   names — against the shape's own document, so a shape recursing with
 *   `$ref: "#"` records its back-edge in its own reach. A slot at the root of
 *   such a reach takes its siblings from the object the `$ref` is written in;
 * - a pattern keeps EVERY slot any branch declares there, and each slot keeps
 *   its non-reference alternatives there as value branches.
 *
 * A pattern is a list of segments ({@link Pattern}): a property name exactly as
 * written — a dot or a bracket inside it is part of the name — or a wildcard
 * object for every item of a list (`[]`) or every undeclared key of a map
 * (`{}`). The dotted text (`routes[].handler`) is only ever derived from it, for
 * display and for the string fields consumers already read.
 *
 * Every schema node entered at a pattern is one of its DECLARATIONS, recorded
 * with the `anyOf` / `oneOf` branches it was entered through. Two declarations
 * are ALTERNATIVES when they were entered through different branches of one
 * union, and CONJUNCTS otherwise (the object's own `properties` beside a branch,
 * the members of an `allOf`, a `$ref` and its target). A slot's value branches
 * are its alternatives that carry no reference, each kept with the union members
 * it diverged through ({@link ReachRef.alternatives}); the object enclosing a
 * slot is the conjunct declarations one pattern up ({@link ReachRef.enclosing}).
 *
 * Every consumer reads a view of it rather than resolving a pattern against a
 * value itself: the kernel's Phase-5 substitution and scope creation, inline
 * extraction, `!ref` resolution and every analyzer pass read the CONCRETE SITES
 * of one resource (recursion unrolled as deep as its data goes, static
 * `x-telo-schema-from` slots expanded against the anchor definition's whole
 * schema); the editor's port list reads the DECLARED patterns; the throws walk
 * reads the same sites without the expansion. `x-telo-scope` is legal only on a
 * named top-level property ({@link misplacedScopeSlots}).
 *
 * Browser-safe: no Node built-ins.
 */
import { isRefSentinel } from "@telorun/templating";
import { appendConcreteKey, fieldPathOf, type FieldPathSegment } from "@telorun/sdk";
import { followSchemaReferences, resolveSchemaReference, schemaReferenceParts, type NamedShapeLookup } from "./schema-reference.js";
import { refSentinelTarget } from "./ref-sentinel-target.js";
import { isSchemaOnlySlot, readRefSlot, type RefSlot } from "./ref-slot.js";
import { schemaWithinDocument } from "./schema-at-pointer.js";
import { writtenReferences } from "./schema-in-place-cycle.js";
import { readStepSlot, type StepSlot } from "./step-slot.js";
import type {
  RefFieldEntry,
  SchemaFromFieldEntry,
  ScopeFieldEntry,
} from "./reference-field-map.js";

/** A wildcard segment of a {@link Pattern}: every item of a list (`[]`) or
 *  every undeclared key of a map (`{}`). An object, so no property name — not
 *  even one spelled `[]` or `{}` — is ever read as one. */
export interface PatternWildcard {
  readonly wildcard: "[]" | "{}";
}

export const ITEMS: PatternWildcard = Object.freeze({ wildcard: "[]" });
export const MAP_VALUES: PatternWildcard = Object.freeze({ wildcard: "{}" });

/** One step of a pattern: a property name, or a wildcard. */
export type PatternSegment = string | PatternWildcard;

/** Where a slot sits relative to a schema's root, one segment per step. */
export type Pattern = readonly PatternSegment[];

export const isWildcard = (segment: PatternSegment, wildcard: "[]" | "{}"): boolean =>
  typeof segment !== "string" && segment.wildcard === wildcard;

/** An injective string for a pattern — the key every per-pattern map uses. */
export function patternKey(pattern: Pattern): string {
  return JSON.stringify(
    pattern.map((segment) => (typeof segment === "string" ? segment : segment.wildcard === "[]" ? 0 : 1)),
  );
}

/** A pattern's field-map spelling (`routes[].handler`, `content.{}.encoder`,
 *  `tokens["font.body"]`); the pattern's segments are exact. */
export function patternText(pattern: Pattern): string {
  return fieldPathOf(pattern);
}

/** True when two patterns name the same place. */
export const samePattern = (a: Pattern, b: Pattern): boolean =>
  a.length === b.length && a.every((segment, i) => sameSegment(segment, b[i]!));

export const sameSegment = (a: PatternSegment, b: PatternSegment): boolean =>
  typeof a === "string" ? a === b : typeof b !== "string" && a.wildcard === b.wildcard;

/** Whether a step of a declared place reaches `key`, a step of a manifest's own
 *  place: an index an item, a key the property or map value it names, a
 *  wildcard the same wildcard. */
const reaches = (declared: FieldPathSegment, key: FieldPathSegment): boolean => {
  if (typeof key === "object") return typeof declared === "object" && declared.wildcard === key.wildcard;
  if (typeof declared !== "object") return declared === key;
  return declared.wildcard === (typeof key === "number" ? "[]" : "{}");
};

/**
 * Those of `declared` — places a kind's schema declares, each at the field path
 * `segmentsOf` answers — that a manifest's place at `keys` is, or, with
 * `beneath`, may hold below it: the ONE match of a manifest's keys against
 * field paths, whose `{}` stands for a key no text comparison meets. A map's
 * `{}` stands for the keys its schema does not name, so where a place names a
 * key, the ones reaching it by the wildcard are left out.
 */
export function declaredAt<T>(
  declared: readonly T[],
  segmentsOf: (each: T) => readonly FieldPathSegment[] | undefined,
  keys: readonly FieldPathSegment[],
  beneath = false,
): T[] {
  let found = declared.flatMap((each) => {
    const segments = segmentsOf(each);
    if (!segments || (beneath ? segments.length < keys.length : segments.length !== keys.length)) return [];
    return keys.every((key, i) => reaches(segments[i]!, key)) ? [{ each, segments }] : [];
  });
  keys.forEach((key, i) => {
    if (typeof key !== "string") return;
    const named = found.filter(({ segments }) => segments[i] === key);
    if (named.length > 0) found = named;
  });
  return found.map(({ each }) => each);
}

export const holdsItems = (pattern: Pattern): boolean => pattern.some((s) => isWildcard(s, "[]"));

/** Everything the traversal records at one pattern that drives another. */
export interface ReachPath {
  pattern: Pattern;
  /** Every reference slot declared here, by any branch. */
  refs: RefFieldEntry[];
  /** Every step body declared here, by any branch. */
  steps: StepSlot[];
  /** Back-edges of a recursive schema: the node here is also the one entered at
   *  each of these patterns, so everything below them applies again below this
   *  one, as deep as a resource's data goes. */
  recurse: Pattern[];
}

/** The stops recorded at one pattern: where the traversal hands off. */
export interface ReachStop {
  pattern: Pattern;
  scopes: ScopeFieldEntry[];
  schemaFrom: SchemaFromFieldEntry[];
  /** The non-local `$ref`s written here, as written. */
  shapes: string[];
  /** Per reference, the declarations of the nodes writing it here. */
  shapeDeclarations: Map<string, Declaration[]>;
}

/** One schema's reach, entered at `node` and resolving `$ref` against `document`. */
export interface SchemaReach {
  document: Record<string, any>;
  node: Record<string, any>;
  /** Per pattern relative to `node`, keyed by {@link patternKey}. */
  paths: Map<string, ReachPath>;
  stops: Map<string, ReachStop>;
  /** Per `{}` pattern, the keys its `additionalProperties` does not apply to:
   *  those the same schema declares under `properties`, plus the resource
   *  envelope at a resource root. Where several schemas meet at one `{}`
   *  pattern, only keys every one of them declares are skipped. Keyed by
   *  {@link patternKey}. */
  declaredKeys: Map<string, Set<string>>;
  /** True when some pattern holds a step or reference slot. */
  drives: boolean;
  /** Every `x-telo-scope` node reached, with the pattern it applies at and
   *  where it is written in `document` (`properties.with`, `$defs.With`). */
  scopeNodes: ScopeNode[];
  /** Per pattern ({@link patternKey}), every schema node entered there, in the
   *  order entered. */
  declarations: Map<string, Declaration[]>;
}

/** One `anyOf` / `oneOf` branch a declaration was entered through. */
export interface BranchChoice {
  /** The union's branch array, by identity. */
  union: object;
  index: number;
  /** The pattern the union is written at, relative to the reach's node. */
  path: Pattern;
}

/** A schema node entered at a pattern, with the union branches that led to it. */
export interface Declaration {
  node: Record<string, any>;
  branches: readonly BranchChoice[];
}

/** True when two declarations were entered through different branches of one
 *  `anyOf` / `oneOf` — a value may satisfy either, never both at once. */
export function areAlternatives(a: Declaration, b: Declaration): boolean {
  return a.branches.some((x) => b.branches.some((y) => x.union === y.union && x.index !== y.index));
}

export interface ScopeNode {
  path: Pattern;
  node: Record<string, any>;
  location: string;
}

/** A local reference resolved: the node, and the document ITS references
 *  resolve against. */
export interface ResolvedSchemaNode {
  document: Record<string, any>;
  node: Record<string, any>;
}

/** Resolves a static `x-telo-schema-from` expression written in `document` to
 *  the anchor node and the anchor definition's whole schema, or undefined when
 *  it is not statically resolvable. */
export type SchemaFromResolver = (
  schemaFrom: string,
  document: Record<string, any>,
) => ResolvedSchemaNode | undefined;

/** Resolves a named shape's id — a non-local `$ref`'s part before any `#` —
 *  written in `document` to the shape's schema, or undefined when it names none.
 *  A shape is its own document; a pointer into it is resolved against it by
 *  {@link resolveSchemaReference}. */
export type ShapeResolver = (
  ref: string,
  document: Record<string, any>,
) => Record<string, any> | undefined;

/**
 * The named shapes whose content differs between configurations, read as
 * their CLASSES: a `$ref` naming one is walked once per class, under the
 * class's condition, and everything a walk reaches holds where it is reached.
 * A walk is entered again only where its condition grows, so a chain of
 * shapes is walked once per edge, never once per combination of classes.
 */
export interface VaryingShapes<C = unknown> {
  /** The classes of the shape `ref` (written in `document`) names, each with
   *  its schema and where it holds; undefined for a shape that does not vary. */
  classesOf(
    ref: string,
    document: Record<string, any>,
  ): readonly { readonly schema: Record<string, any>; readonly condition: C }[] | undefined;
  readonly always: C;
  and(a: C, b: C): C;
  or(a: C, b: C): C;
  isNever(condition: C): boolean;
}

/** The resource envelope: present on every resource document, and never
 *  configuration a kind's root `additionalProperties` describes. */
const RESOURCE_ENVELOPE_KEYS = ["kind", "metadata"];

/** The node a local `$ref` names in `document`. A non-local reference is not
 *  followed. */
export function resolveLocalReference(
  node: Record<string, any>,
  document: Record<string, any>,
): ResolvedSchemaNode | undefined {
  const ref = node.$ref;
  if (typeof ref !== "string" || !ref.startsWith("#")) return undefined;
  const target = resolveSchemaReference(ref, document, undefined);
  return target ? { document: target.document, node: target.node } : undefined;
}

/** The reference field entry a ref-slot node records at `path`. */
export function refFieldEntryOf(
  slot: RefSlot,
  node: Record<string, any>,
  path: Pattern,
): RefFieldEntry {
  const entry: RefFieldEntry = {
    refs: slot.kinds,
    uses: slot.uses,
    isArray: holdsItems(path),
  };
  if (slot.useCases) entry.useCases = slot.useCases;
  if (slot.inputs !== undefined) entry.inputs = slot.inputs;
  if (slot.inputType) entry.inputType = slot.inputType;
  if (slot.restInputs) entry.restInputs = slot.restInputs;
  if (slot.completedWhen !== undefined) entry.completedWhen = slot.completedWhen;
  if (slot.valueBranches.length > 0) entry.valueBranches = slot.valueBranches;
  if (node["x-telo-context"]) entry.context = node["x-telo-context"] as Record<string, any>;
  if (slot.inline) entry.inline = true;
  if (slot.throwsThrough) entry.throwsThrough = true;
  if (slot.outputType) entry.outputType = slot.outputType;
  if (slot.outputTo) entry.outputTo = slot.outputTo;
  if (slot.observes) entry.observes = slot.observes;
  if (slot.callsCoReferrers) entry.callsCoReferrers = slot.callsCoReferrers;
  if (slot.passes) entry.passes = slot.passes;
  return entry;
}

/** The slot an entry records, as `readRefSlot` read it. */
export function refSlotOfEntry(entry: RefFieldEntry): RefSlot {
  const slot: RefSlot = {
    kinds: entry.refs,
    uses: entry.uses,
    inline: entry.inline === true,
    valueBranches: entry.valueBranches ?? [],
  };
  if (entry.useCases) slot.useCases = entry.useCases;
  if (entry.inputs !== undefined) slot.inputs = entry.inputs;
  if (entry.inputType) slot.inputType = entry.inputType;
  if (entry.passes) slot.passes = entry.passes;
  if (entry.restInputs) slot.restInputs = entry.restInputs;
  if (entry.completedWhen !== undefined) slot.completedWhen = entry.completedWhen;
  if (entry.throwsThrough) slot.throwsThrough = true;
  if (entry.outputType) slot.outputType = entry.outputType;
  if (entry.outputTo) slot.outputTo = entry.outputTo;
  if (entry.observes) slot.observes = entry.observes;
  if (entry.callsCoReferrers) slot.callsCoReferrers = entry.callsCoReferrers;
  return slot;
}

const branchDocuments = new WeakMap<object, Record<string, any>>();

/** A value branch as a schema that compiles on its own: read where it sits in
 *  the document its slot was declared in, so a local `$ref` inside the branch
 *  names what it names there. */
export function valueBranchSchema(branch: Record<string, any>): Record<string, any> {
  const document = branchDocuments.get(branch);
  if (!document || document === branch) return branch;
  if (!writtenReferences(branch).some(({ ref }) => ref === "#" || ref.startsWith("#/"))) return branch;
  return schemaWithinDocument(branch, document);
}

/** Each reference entry's own declaration, for the enclosing object and the
 *  value alternatives. */
export const entryDeclarations = new WeakMap<RefFieldEntry, Declaration>();

/** A value alternative of a slot: its declaration at the slot's pattern, and
 *  each union branch it was entered through where the slot was not. */
interface DeclaredAlternative {
  node: Record<string, any>;
  diverging: BranchChoice[];
}

export const entryAlternatives = new WeakMap<RefFieldEntry, DeclaredAlternative[]>();

const resourceReaches = new WeakMap<object, SchemaReach>();
const enteredReaches = new WeakMap<object, WeakMap<object, SchemaReach>>();

/** The reach of a kind's schema, entered at its root as a resource's. Memoized
 *  per schema object. */
export function reachOfSchema(schema: Record<string, any>): SchemaReach {
  let reach = resourceReaches.get(schema);
  if (!reach) {
    reach = traverse(schema, schema, true);
    resourceReaches.set(schema, reach);
  }
  return reach;
}

/** The reach of `node`, a schema inside `document` entered as a value rather
 *  than a resource (a schema-from anchor). Memoized per (document, node). */
export function reachOfNode(document: Record<string, any>, node: Record<string, any>): SchemaReach {
  let byNode = enteredReaches.get(document);
  if (!byNode) enteredReaches.set(document, (byNode = new WeakMap()));
  let reach = byNode.get(node);
  if (!reach) {
    reach = traverse(document, node, false);
    byNode.set(node, reach);
  }
  return reach;
}

interface Walk {
  reach: SchemaReach;
  envelope: boolean;
  /** Per pattern ({@link patternKey}), the schema nodes already recorded there:
   *  one node reached twice at one pattern (two branches `$ref`-ing one
   *  definition) is one slot. */
  recorded: Map<string, Set<object>>;
  /** Each node on the current descent, with the pattern it was entered at. */
  onStack: Map<object, Pattern>;
  /** The `anyOf` / `oneOf` branches the current descent went through. */
  branches: BranchChoice[];
  /** Per pattern, the nodes already recorded as declarations there. */
  declared: Map<string, Set<object>>;
}

function traverse(
  document: Record<string, any>,
  node: Record<string, any>,
  envelope: boolean,
): SchemaReach {
  const reach: SchemaReach = {
    document,
    node,
    paths: new Map(),
    stops: new Map(),
    declaredKeys: new Map(),
    drives: false,
    scopeNodes: [],
    declarations: new Map(),
  };
  const walk: Walk = {
    reach,
    envelope,
    recorded: new Map(),
    onStack: new Map([[node, []]]),
    branches: [],
    declared: new Map(),
  };
  visitNode(node, [], locationIn(document, node), walk);
  addValueAlternatives(reach);
  return reach;
}

export function declare(walk: Walk, path: Pattern, node: Record<string, any>): Declaration {
  const key = patternKey(path);
  let nodes = walk.declared.get(key);
  if (!nodes) walk.declared.set(key, (nodes = new Set()));
  let list = walk.reach.declarations.get(key);
  if (!list) walk.reach.declarations.set(key, (list = []));
  if (nodes.has(node)) return list.find((d) => d.node === node)!;
  nodes.add(node);
  const declaration: Declaration = { node, branches: [...walk.branches] };
  list.push(declaration);
  return declaration;
}

/** True when `node`, through its local `$ref` chain, is a reference slot. */
function isReferenceNode(node: Record<string, any>, document: Record<string, any>): boolean {
  const seen = new Set<object>();
  let current: Record<string, any> | undefined = node;
  while (current && !seen.has(current)) {
    seen.add(current);
    const slot = readRefSlot(current);
    if (slot && slot.kinds.length > 0) return true;
    current = typeof current.$ref === "string" ? resolveLocalReference(current, document)?.node : undefined;
  }
  return false;
}

/** Each reference slot takes the non-reference declarations that are its
 *  alternatives at its pattern as value branches, keeping the union members
 *  each diverged through; every value branch and member records the document it
 *  resolves against. */
function addValueAlternatives(reach: SchemaReach): void {
  for (const [key, at] of reach.paths) {
    for (const entry of at.refs) {
      const own = entryDeclarations.get(entry);
      const alternatives = own
        ? (reach.declarations.get(key) ?? []).filter(
            (d) => areAlternatives(d, own) && !isReferenceNode(d.node, reach.document),
          )
        : [];
      if (alternatives.length > 0) {
        entry.valueBranches = [...(entry.valueBranches ?? []), ...alternatives.map((d) => d.node)];
        entryAlternatives.set(
          entry,
          alternatives.map((d) => ({
            node: d.node,
            diverging: d.branches.filter((x) =>
              own!.branches.some((y) => x.union === y.union && x.index !== y.index),
            ),
          })),
        );
      }
      for (const branch of entry.valueBranches ?? []) {
        if (!branchDocuments.has(branch)) branchDocuments.set(branch, reach.document);
      }
      for (const { diverging } of entryAlternatives.get(entry) ?? []) {
        for (const choice of diverging) {
          const member = unionMember(choice);
          if (!branchDocuments.has(member)) branchDocuments.set(member, reach.document);
        }
      }
    }
  }
}

export function unionMember(choice: BranchChoice): Record<string, any> {
  return (choice.union as Record<string, any>[])[choice.index]!;
}

/** The pattern of the object enclosing `path`'s value: `routes[].handler` →
 *  `routes[]`, `targets[]` → the root, `a.{}` → `a`. */
function enclosingPattern(path: Pattern): Pattern {
  let end = path.length;
  while (end > 0 && isWildcard(path[end - 1]!, "[]")) end--;
  return path.slice(0, Math.max(end - 1, 0));
}

const enclosingMemo = new WeakMap<RefFieldEntry, Record<string, any>[]>();

/** The conjunct declarations of the object enclosing a slot, in entry order. */
export function enclosingDeclarations(
  reach: SchemaReach,
  declaredPath: Pattern,
  entry: RefFieldEntry,
): Record<string, any>[] {
  let out = enclosingMemo.get(entry);
  if (out) return out;
  const own = entryDeclarations.get(entry);
  out = (reach.declarations.get(patternKey(enclosingPattern(declaredPath))) ?? [])
    .filter((d) => !own || !areAlternatives(d, own))
    .map((d) => d.node);
  enclosingMemo.set(entry, out);
  return out;
}

/** A dotted location or concrete path one key further — display spelling. */
export const joinKey = (path: string, key: string): string => appendConcreteKey(path, key);

/** Where `node` sits in `document`, found by identity; "" for the root. A node
 *  not inside the document (a caller-built view) reads as its root. */
export function locationIn(document: Record<string, any>, node: object): string {
  if (node === document) return "";
  const seen = new Set<object>();
  const search = (value: unknown, at: string): string | undefined => {
    if (!value || typeof value !== "object" || seen.has(value)) return undefined;
    seen.add(value);
    if (value === node) return at;
    if (Array.isArray(value)) {
      for (let i = 0; i < value.length; i++) {
        const found = search(value[i], `${at}[${i}]`);
        if (found !== undefined) return found;
      }
      return undefined;
    }
    for (const [key, child] of Object.entries(value)) {
      const found = search(child, joinKey(at, key));
      if (found !== undefined) return found;
    }
    return undefined;
  };
  return search(document, "") ?? "";
}

/** The location a local `$ref` names in its document. */
function pointerLocation(ref: string): string {
  return ref
    .slice(1)
    .split("/")
    .filter((segment) => segment !== "")
    .map((segment) => segment.replace(/~1/g, "/").replace(/~0/g, "~"))
    .join(".");
}

function firstTime(walk: Walk, path: Pattern, node: object): boolean {
  const key = patternKey(path);
  let nodes = walk.recorded.get(key);
  if (!nodes) walk.recorded.set(key, (nodes = new Set()));
  if (nodes.has(node)) return false;
  nodes.add(node);
  return true;
}

function pathAt(walk: Walk, path: Pattern): ReachPath {
  const key = patternKey(path);
  let entry = walk.reach.paths.get(key);
  if (!entry) walk.reach.paths.set(key, (entry = { pattern: path, refs: [], steps: [], recurse: [] }));
  return entry;
}

function stopAt(walk: Walk, path: Pattern): ReachStop {
  const key = patternKey(path);
  let entry = walk.reach.stops.get(key);
  if (!entry) {
    walk.reach.stops.set(
      key,
      (entry = { pattern: path, scopes: [], schemaFrom: [], shapes: [], shapeDeclarations: new Map() }),
    );
  }
  return entry;
}

function visitNode(node: unknown, path: Pattern, loc: string, walk: Walk): void {
  if (!node || typeof node !== "object" || Array.isArray(node)) return;
  const schema = node as Record<string, any>;
  const declaration = declare(walk, path, schema);
  if ("x-telo-scope" in schema) {
    if (firstTime(walk, path, schema)) {
      stopAt(walk, path).scopes.push({ scope: schema["x-telo-scope"] });
      walk.reach.scopeNodes.push({ path, node: schema, location: loc });
    }
    return;
  }
  if ("x-telo-schema-from" in schema) {
    if (firstTime(walk, path, schema)) {
      stopAt(walk, path).schemaFrom.push({ schemaFrom: schema["x-telo-schema-from"] });
    }
    return;
  }
  const step = readStepSlot(schema);
  if (step) {
    if (firstTime(walk, path, schema)) {
      pathAt(walk, path).steps.push(step);
      walk.reach.drives = true;
    }
    // A step list whose items are THEMSELVES a reference slot (a boot target: a
    // bare reference, or an object whose branches hold further slots) is walked
    // as any slot is; a list of step objects stays a stop.
    if (itemsAreReferenceSlot(schema.items, walk)) {
      visitNode(schema.items, [...path, ITEMS], joinKey(loc, "items"), walk);
    }
    return;
  }
  const slot = readRefSlot(schema);
  if (slot && slot.kinds.length > 0) {
    if (firstTime(walk, path, schema)) {
      const entry = refFieldEntryOf(slot, schema, path);
      entryDeclarations.set(entry, declaration);
      pathAt(walk, path).refs.push(entry);
      walk.reach.drives = true;
    }
    // A slot's branches may be object shapes carrying their OWN nested slots
    // (Application `targets`: a bare ref vs an inline `{ invoke }`).
    visitVariants(schema, path, loc, walk);
    return;
  }
  if (typeof schema.$ref === "string" || isRefSentinel(schema)) {
    followRef(schema, path, walk);
    return;
  }
  if (schema.type === "array" && schema.items) {
    visitNode(schema.items, [...path, ITEMS], joinKey(loc, "items"), walk);
  }
  visitProperties(schema, path, loc, walk);
  visitVariants(schema, path, loc, walk);
  visitMapValue(schema, path, loc, walk);
}

/** True when a step list's `items` node — directly or through a local `$ref` —
 *  carries a reference slot of its own. */
function itemsAreReferenceSlot(items: unknown, walk: Walk): boolean {
  if (!items || typeof items !== "object" || Array.isArray(items)) return false;
  let node = items as Record<string, any>;
  if (typeof node.$ref === "string") {
    const target = resolveLocalReference(node, walk.reach.document);
    if (!target) return false;
    node = target.node;
  }
  const slot = readRefSlot(node);
  return !!slot && slot.kinds.length > 0;
}

function visitProperties(schema: Record<string, any>, path: Pattern, loc: string, walk: Walk): void {
  const properties = schema.properties;
  if (!properties || typeof properties !== "object") return;
  for (const [key, propSchema] of Object.entries(properties)) {
    visitNode(propSchema, [...path, key], joinKey(joinKey(loc, "properties"), key), walk);
  }
}

function visitVariants(schema: Record<string, any>, path: Pattern, loc: string, walk: Walk): void {
  for (const variantKey of ["oneOf", "anyOf", "allOf"] as const) {
    const variants = schema[variantKey];
    if (!Array.isArray(variants)) continue;
    const disjunct = variantKey !== "allOf";
    variants.forEach((variant, i) => {
      if (!variant || typeof variant !== "object") return;
      if (disjunct) walk.branches.push({ union: variants, index: i, path });
      try {
        visitVariant(variant, path, `${joinKey(loc, variantKey)}[${i}]`, walk);
      } finally {
        if (disjunct) walk.branches.pop();
      }
    });
  }
}

/** One branch of a union. Its own root is not a slot — `readRefSlot` already
 *  unioned an `anyOf` of reference branches at the parent — so only what lies
 *  below it is walked, and a `$ref` branch is followed as a node of its own. */
function visitVariant(variant: Record<string, any>, path: Pattern, loc: string, walk: Walk): void {
  declare(walk, path, variant);
  if (typeof variant.$ref === "string" || isRefSentinel(variant)) {
    followRef(variant, path, walk);
    return;
  }
  visitProperties(variant, path, loc, walk);
  if (variant.type === "array" && variant.items) {
    visitNode(variant.items, [...path, ITEMS], joinKey(loc, "items"), walk);
  }
  visitMapValue(variant, path, loc, walk);
}

/** A local `$ref` is followed; a non-local one is recorded as a stop, and so is
 *  a `!ref <Shape>` still unresolved where a schema belongs — in the authoring
 *  spelling `telo://<authority>/<Shape>` names the same shape by. */
function followRef(node: Record<string, any>, path: Pattern, walk: Walk): void {
  const ref = isRefSentinel(node) ? shapeRefOfSentinel(node) : (node.$ref as string);
  if (ref === undefined) return;
  if (ref.startsWith("#")) {
    followLocalRef(node, path, walk);
    return;
  }
  const stop = stopAt(walk, path);
  if (!stop.shapes.includes(ref)) stop.shapes.push(ref);
  let declarations = stop.shapeDeclarations.get(ref);
  if (!declarations) stop.shapeDeclarations.set(ref, (declarations = []));
  const declaration = walk.reach.declarations.get(patternKey(path))?.find((d) => d.node === node);
  if (declaration && !declarations.includes(declaration)) declarations.push(declaration);
}

function shapeRefOfSentinel(sentinel: unknown): string | undefined {
  const target = refSentinelTarget(sentinel);
  return target ? `telo://${target.alias ?? "Self"}/${target.name}` : undefined;
}

/** A reference to a node already on the descent records a back-edge to the
 *  pattern it was entered at; a cycle that made no structural progress (same
 *  pattern) records nothing, since its body is already recorded there. */
function followLocalRef(node: Record<string, any>, path: Pattern, walk: Walk): void {
  const target = resolveLocalReference(node, walk.reach.document);
  if (!target || target.node === node) return;
  const entered = walk.onStack.get(target.node);
  if (entered !== undefined) {
    if (!samePattern(entered, path)) {
      const at = pathAt(walk, path);
      if (!at.recurse.some((to) => samePattern(to, entered))) at.recurse.push(entered);
    }
    return;
  }
  walk.onStack.set(target.node, path);
  try {
    visitNode(target.node, path, pointerLocation(node.$ref as string), walk);
  } finally {
    walk.onStack.delete(target.node);
  }
}

function visitMapValue(owner: Record<string, any>, path: Pattern, loc: string, walk: Walk): void {
  const valueSchema = owner.additionalProperties;
  if (!valueSchema || typeof valueSchema !== "object" || Array.isArray(valueSchema)) return;
  const mapPath = [...path, MAP_VALUES];
  const mapKey = patternKey(mapPath);
  const declared =
    owner.properties && typeof owner.properties === "object" ? Object.keys(owner.properties) : [];
  if (path.length === 0 && walk.envelope) declared.push(...RESOURCE_ENVELOPE_KEYS);
  const previous = walk.reach.declaredKeys.get(mapKey);
  walk.reach.declaredKeys.set(
    mapKey,
    new Set(previous ? declared.filter((key) => previous.has(key)) : declared),
  );
  visitNode(valueSchema, mapPath, joinKey(loc, "additionalProperties"), walk);
}

/** The reaches a stop hands off to: each static schema-from anchor, and each
 *  named shape a non-local `$ref` there resolves to. */
export function expansionsAt(
  stop: ReachStop,
  reach: SchemaReach,
  schemaFrom: SchemaFromResolver | undefined,
  shapes: ShapeResolver | undefined,
): { reach: SchemaReach; anchor: boolean; ref?: string }[] {
  return classedExpansionsAt(stop, reach, schemaFrom, shapes, undefined).map((expansion) => expansion as { reach: SchemaReach; anchor: boolean; ref?: string });
}

/** {@link expansionsAt}, a shape `varying` answers held as its classes: each
 *  class's reach, and where it holds. */
export function classedExpansionsAt(
  stop: ReachStop,
  reach: SchemaReach,
  schemaFrom: SchemaFromResolver | undefined,
  shapes: ShapeResolver | undefined,
  varying: VaryingShapes | undefined,
): ({ reach: SchemaReach; anchor: boolean; ref?: string; classes?: undefined } | { reach?: undefined; anchor: false; ref: string; classes: { reach: SchemaReach; condition: unknown }[] })[] {
  const out: ReturnType<typeof classedExpansionsAt> = [];
  if (schemaFrom) {
    for (const { schemaFrom: expression } of stop.schemaFrom) {
      const anchor = schemaFrom(expression, reach.document);
      if (anchor) out.push({ reach: reachOfNode(anchor.document, anchor.node), anchor: true });
    }
  }
  if (shapes) {
    for (const ref of stop.shapes) {
      const { shape } = schemaReferenceParts(ref);
      const classes = shape === undefined ? undefined : varying?.classesOf(shape, reach.document);
      if (classes) {
        const reaches = classes.flatMap((each) => {
          const target = resolveSchemaReference(ref, reach.document, () => each.schema);
          return target ? [{ reach: reachOfNode(target.document, target.node), condition: each.condition }] : [];
        });
        out.push({ anchor: false, ref, classes: reaches });
        continue;
      }
      const target = resolveSchemaReference(ref, reach.document, shapeLookupIn(shapes, reach.document));
      if (target) out.push({ reach: reachOfNode(target.document, target.node), anchor: false, ref });
    }
  }
  return out;
}

/** `shapes` as the reader's lookup, for references written in `document`. */
export function shapeLookupIn(shapes: ShapeResolver | undefined, document: Record<string, any>): NamedShapeLookup | undefined {
  return shapes ? (id) => shapes(id, document) : undefined;
}

/** The object a slot's siblings are read from: its conjunct declarations, the
 *  document they are written in, and the lookup a reference beneath them
 *  resolves through. */
export interface Enclosing {
  nodes: Record<string, any>[];
  document: Record<string, any>;
  lookup: NamedShapeLookup | undefined;
}

/** True when a pattern relative to a reach's root names the root or its items —
 *  a slot there is no property of an object inside the reach. */
export const atReachRoot = (pattern: Pattern): boolean => pattern.every((segment) => isWildcard(segment, "[]"));

/** The object enclosing the `$ref` `ref` written at `stop`: the conjunct
 *  declarations one pattern up from the nodes writing it, or — where the stop
 *  itself is at its reach's root — the object enclosing that reach. */
export function stopEnclosing(
  reach: SchemaReach,
  stop: ReachStop,
  ref: string,
  outer: Enclosing | undefined,
  shapes: ShapeResolver | undefined,
): Enclosing {
  if (atReachRoot(stop.pattern) && outer) return outer;
  const writers = stop.shapeDeclarations.get(ref) ?? [];
  const nodes = (reach.declarations.get(patternKey(enclosingPattern(stop.pattern))) ?? [])
    .filter((d) => writers.length === 0 || writers.some((writer) => !areAlternatives(d, writer)))
    .map((d) => d.node);
  return { nodes, document: reach.document, lookup: shapeLookupIn(shapes, reach.document) };
}

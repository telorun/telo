/**
 * The concrete-site enumeration of a kind's reach: the reference, step, scope and
 * schema-from sites of one resource's data, the positions above them and the
 * shape classes a varying walk reads. Browser-safe: no Node built-ins.
 */
import { appendConcreteKey, getRefIdentity, joinConcretePath } from "@telorun/sdk";
import { followSchemaReferences, type NamedShapeLookup } from "./schema-reference.js";
import { isDispatchOnlySlot, isSchemaOnlySlot, readRefSlot, type RefSlot } from "./ref-slot.js";
import type { StepSlot } from "./step-slot.js";
import { isShallowMember } from "./shallow-member.js";
import { heldIndices } from "./held-items.js";
import { ITEMS, MAP_VALUES, atReachRoot, classedExpansionsAt, declare, enclosingDeclarations, entryAlternatives, entryDeclarations, expansionsAt, holdsItems, locationIn, patternKey, patternText, reachOfSchema, refSlotOfEntry, sameSegment, samePattern, shapeLookupIn, stopEnclosing, unionMember, type Enclosing, type Pattern, type PatternSegment, type SchemaFromResolver, type SchemaReach, type ShapeResolver, type VaryingShapes } from "./reference-reach.js";
import type { RefFieldEntry, SchemaFromFieldEntry, ScopeFieldEntry } from "./reference-field-map.js";

/** A reference slot at a concrete site, with where it was declared. */
export interface ReachRef {
  slot: RefSlot;
  /** The declared pattern, relative to the resource root, in its dotted
   *  spelling. */
  fieldPath: string;
  /** The same pattern as segments — exact for a key holding a dot. */
  fieldKeys: Pattern;
  /** The reach that declares the slot — the kind's own, or a schema-from
   *  anchor's — and the pattern relative to it, which is what a schema default
   *  at the slot is read against. */
  declaredIn: SchemaReach;
  declaredPath: Pattern;
  /** True when a schema-from anchor's schema declares the slot. */
  viaAnchor: boolean;
  /** The slot's `x-telo-context`, when it declares one. */
  context?: Record<string, any>;
  /** The schema node declaring the slot. */
  node: Record<string, any>;
  /** The conjunct declarations of the object enclosing the slot, in the order
   *  the reach entered them — never a branch alternative to the slot's own. For
   *  a slot at the root of a reach a `$ref` led into, the object that `$ref` is
   *  written in. */
  enclosing: readonly Record<string, any>[];
  /** The document those declarations are written in, and the lookup a named
   *  shape referenced beneath them resolves through. */
  enclosingIn: Record<string, any>;
  enclosingLookup?: NamedShapeLookup;
  /** The slot's value alternatives at this site: each alternative's declaration
   *  at the slot's pattern and, per union it was entered through where the slot
   *  was not, that union's member with the value at the union's position here.
   *  `members` is undefined where this site has no such position (a recursion
   *  re-entered below the union), so the alternative does not apply. */
  alternatives: readonly {
    node: Record<string, any>;
    members:
      | readonly { member: Record<string, any>; document: Record<string, any>; value: unknown }[]
      | undefined;
  }[];
}

/**
 * The schema `default:` for a pointer relative to the object enclosing a slot
 * (a `use` case map's selector), read from the enclosing object's conjunct
 * declarations in the order the reach entered them; the first default found
 * wins. Undefined when none declares one.
 */
export function enclosingDefault(ref: ReachRef, pointer: string): unknown {
  return enclosingProperty(ref, pointer)?.default;
}

/** A property a pointer relative to the object enclosing a slot names, read
 *  from that object's conjunct declarations. */
export interface EnclosedProperty {
  /** Some declaration declares it under `properties`. */
  declared: boolean;
  /** Some declaration lists it, at every level of the pointer, as required. */
  required: boolean;
  /** The first `default:` found, in the order the declarations were entered;
   *  undefined when none declares one. */
  default: unknown;
  /** The first declaration of it, and the document its references resolve
   *  against. */
  node?: Record<string, any>;
}

/** The property `pointer` names relative to the object enclosing `ref`'s slot,
 *  or undefined when the pointer is not a JSON Pointer. */
export function enclosingProperty(ref: ReachRef, pointer: string): EnclosedProperty | undefined {
  return propertyOfEnclosing(ref.enclosing, ref.enclosingIn, pointer, ref.enclosingLookup);
}

/** A member of a slot's target input that a sibling slot's `outputTo` fills
 *  with its own target's output, and the key of that sibling. */
export interface FedMember {
  readonly member: string;
  readonly from: string;
  /** The sibling's `outputTo.alsoReadBy`. */
  readonly alsoReadBy?: string;
}

/** The sibling slots of `ref`'s slot whose `x-telo-ref` `outputTo` names it,
 *  read from the kind's schema: each the member it fills and the sibling's key. */
export function feedingSlots(ref: ReachRef): FedMember[] {
  const own = ref.fieldKeys[ref.fieldKeys.length - 1];
  if (typeof own !== "string") return [];
  const out: FedMember[] = [];
  for (const declaration of ref.enclosing) {
    const properties = declaration.properties;
    if (!properties || typeof properties !== "object") continue;
    for (const [key, written] of Object.entries(properties as Record<string, unknown>)) {
      if (key === own || !written || typeof written !== "object") continue;
      const node = written as Record<string, any>;
      const slot =
        readRefSlot(node) ??
        (typeof node.$ref === "string" ? readRefSlot(followSchemaReferences(node, ref.enclosingIn, ref.enclosingLookup).node) : undefined);
      const outputTo = slot?.outputTo;
      if (!outputTo || outputTo.slot !== `/${own.replace(/~/g, "~0").replace(/\//g, "~1")}`) continue;
      if (!out.some((fed) => fed.member === outputTo.member && fed.from === key)) {
        out.push({ member: outputTo.member, from: key, ...(outputTo.alsoReadBy !== undefined ? { alsoReadBy: outputTo.alsoReadBy } : {}) });
      }
    }
  }
  return out;
}

/** The members of `ref`'s target input its holder fills from a sibling slot's
 *  output: each of {@link feedingSlots} whose sibling holds a value in
 *  `enclosing`, the object holding the slot — the declaration, or the item for
 *  a slot in a list. A reference, an inline declaration or an expression is a
 *  value; an absent member or `null` is none. */
export function fedMembers(ref: ReachRef, enclosing: unknown): FedMember[] {
  if (!enclosing || typeof enclosing !== "object" || Array.isArray(enclosing)) return [];
  const holder = enclosing as Record<string, unknown>;
  return feedingSlots(ref).filter(({ from }) => holder[from] !== undefined && holder[from] !== null);
}

function propertyOfEnclosing(
  enclosing: readonly Record<string, any>[],
  document: Record<string, any>,
  pointer: string,
  lookup?: NamedShapeLookup,
): EnclosedProperty | undefined {
  if (!pointer.startsWith("/")) return undefined;
  const segments = pointer
    .slice(1)
    .split("/")
    .map((segment) => segment.replace(/~1/g, "/").replace(/~0/g, "~"));
  const out: EnclosedProperty = { declared: false, required: false, default: undefined };
  const lists = (node: Record<string, any> | undefined, key: string): boolean =>
    Array.isArray(node?.required) && node!.required.includes(key);
  if (segments.length === 1 && enclosing.some((declaration) => lists(declaration, segments[0]!))) {
    out.required = true;
  }
  for (const declaration of enclosing) {
    let current: Record<string, any> | undefined = declaration;
    let at: Record<string, any> | undefined = document;
    let value: unknown;
    let required = true;
    let declaredNode: Record<string, any> | undefined;
    for (const segment of segments) {
      required &&= lists(current, segment);
      const written: unknown = current?.properties?.[segment];
      if (!written || typeof written !== "object") {
        current = undefined;
        break;
      }
      const node = written as Record<string, any>;
      const target: { node: Record<string, any>; document: Record<string, any> | undefined } | undefined =
        typeof node.$ref === "string" ? followSchemaReferences(node, at, lookup) : undefined;
      const reached = target && target.node !== node ? target.node : undefined;
      value = node.default !== undefined ? node.default : reached?.default;
      declaredNode = node;
      current = reached ?? node;
      if (reached) at = target!.document;
    }
    if (!current) continue;
    out.declared = true;
    if (required) out.required = true;
    if (!out.node) out.node = declaredNode;
    if (out.default === undefined && value !== undefined) out.default = value;
  }
  return out;
}

/** A reference slot of a kind's own schema pairing an argument map through its
 *  `x-telo-ref` `inputs:` pointer, with the property that pointer names. */
export interface DeclaredArgumentMap {
  /** Where the slot is written in the schema (`properties.routes.items.properties.handler`). */
  slotLocation: string;
  /** Where the paired property is written, when some declaration declares it. */
  propertyLocation?: string;
  pointer: string;
  property: EnclosedProperty;
}

/** Every reference slot `schema`'s own reach declares with an `inputs:` pointer,
 *  each with the property it pairs. */
export function declaredArgumentMaps(schema: Record<string, any>): DeclaredArgumentMap[] {
  const reach = reachOfSchema(schema);
  const out: DeclaredArgumentMap[] = [];
  for (const at of reach.paths.values()) {
    for (const entry of at.refs) {
      if (typeof entry.inputs !== "string") continue;
      const property = propertyOfEnclosing(
        enclosingDeclarations(reach, at.pattern, entry),
        reach.document,
        entry.inputs,
      );
      if (!property) continue;
      const own = entryDeclarations.get(entry);
      out.push({
        slotLocation: own ? locationIn(reach.document, own.node) : patternText(at.pattern),
        ...(property.node ? { propertyLocation: locationIn(reach.document, property.node) } : {}),
        pointer: entry.inputs,
        property,
      });
    }
  }
  return out;
}

/** Everything one concrete site of one resource carries, from every branch and
 *  recursion route that reaches it. */
export interface ReachSite {
  path: string;
  /** `path` as its segments — a key or an array index each — so a consumer
   *  naming something after the site never re-parses a key holding a dot. */
  keys: (string | number)[];
  data: unknown;
  /** The object or array holding `data`, and its key there — where a value
   *  written at this site is replaced in place. Absent for the resource root. */
  holder?: Record<string, unknown> | unknown[];
  key?: string | number;
  refs: ReachRef[];
  steps: StepSlot[];
  scopes: ScopeFieldEntry[];
  /** Every `x-telo-schema-from` slot at this site, expanded or not — kept only
   *  when asked for (`withSchemaFrom`). */
  schemaFrom: ReachSchemaFrom[];
}

/** An `x-telo-schema-from` slot at a concrete site. */
export interface ReachSchemaFrom {
  entry: SchemaFromFieldEntry;
  /** The declared pattern, relative to the resource root, in its dotted
   *  spelling. */
  fieldPath: string;
  fieldKeys: Pattern;
  /** The document the annotation is written in. */
  document: Record<string, any>;
  /** True when a schema-from anchor's schema writes it, not the kind's own. */
  viaAnchor: boolean;
}

/**
 * True when every slot at a concrete site is `schema`-only: the site is a
 * DECLARATION READ — what it names is answered from declarations, never
 * injected as an instance, so it needs no init order and may name its holder.
 */
export function isDeclarationReadSite(site: ReachSite): boolean {
  return site.refs.length > 0 && site.refs.every(({ slot }) => isSchemaOnlySlot(slot));
}

/**
 * True when every slot at a concrete site only dispatches: the holder is handed
 * the resource's identity and entry points, resolved at each dispatch, never
 * the instance.
 */
export function isDispatchOnlySite(site: ReachSite): boolean {
  return site.refs.length > 0 && site.refs.every(({ slot }) => isDispatchOnlySlot(slot));
}

/** One reference entry standing for every slot at a site: kinds unioned in
 *  declaration order, and each other fact taken from the first slot that
 *  declares it, as `readRefSlot` reads the branches of one node. */
export function siteRefEntry(site: ReachSite): RefFieldEntry {
  const first = site.refs[0]!;
  const entry: RefFieldEntry = {
    refs: [],
    uses: [],
    isArray: holdsItems(first.fieldKeys),
  };
  const valueBranches: Record<string, any>[] = [];
  for (const { slot, context } of site.refs) {
    for (const kind of slot.kinds) if (!entry.refs.includes(kind)) entry.refs.push(kind);
    for (const use of slot.uses) if (!entry.uses.includes(use)) entry.uses.push(use);
    if (slot.useCases && !entry.useCases) entry.useCases = slot.useCases;
    if (slot.inputs !== undefined && entry.inputs === undefined) entry.inputs = slot.inputs;
    if (slot.inputType && !entry.inputType) entry.inputType = slot.inputType;
    if (slot.passes && !entry.passes) entry.passes = slot.passes;
    if (slot.restInputs && !entry.restInputs) entry.restInputs = slot.restInputs;
    if (slot.completedWhen !== undefined && entry.completedWhen === undefined) entry.completedWhen = slot.completedWhen;
    if (context && !entry.context) entry.context = context;
    if (slot.inline) entry.inline = true;
    if (slot.throwsThrough) entry.throwsThrough = true;
    if (slot.outputType && !entry.outputType) entry.outputType = slot.outputType;
    if (slot.outputTo && !entry.outputTo) entry.outputTo = slot.outputTo;
    if (slot.observes && !entry.observes) entry.observes = slot.observes;
    if (slot.callsCoReferrers && !entry.callsCoReferrers) entry.callsCoReferrers = slot.callsCoReferrers;
    valueBranches.push(...slot.valueBranches);
  }
  if (valueBranches.length > 0) entry.valueBranches = valueBranches;
  return entry;
}

/**
 * Every concrete site of one resource, schema and data in tandem, each visited
 * once in first-reached order.
 *
 * A `{}` pattern applies only to keys its schema does not declare, and never to
 * the envelope at the resource root. A back-edge is followed as deep as the data
 * goes, guarded against data that aliases one of its own ancestors. With
 * `schemaFrom`, the anchor of a static schema-from stop is walked at each
 * concrete site of the stop, over the same data; an anchor re-entered with the
 * same value on the current descent is not walked again. With `withSchemaFrom`,
 * each concrete site of an `x-telo-schema-from` slot is a site too. With
 * `shapes`, a named shape is walked at each concrete site of the `$ref` naming
 * it, the same way.
 */
export function reachSites(
  schema: Record<string, any>,
  data: unknown,
  schemaFrom?: SchemaFromResolver,
  withSchemaFrom = false,
  shapes?: ShapeResolver,
): ReachSite[] {
  return withoutShallowSites(shownReachSites(schema, data, schemaFrom, withSchemaFrom, shapes));
}

/** {@link reachSites} with the sites whose value a region shows shallow kept. */
export function shownReachSites(
  schema: Record<string, any>,
  data: unknown,
  schemaFrom?: SchemaFromResolver,
  withSchemaFrom = false,
  shapes?: ShapeResolver,
): ReachSite[] {
  return enumerateSites(schema, data, { stops: true, schemaFrom, withSchemaFrom, shapes });
}

/** `sites` without those holding a shallow member: one beside a region's way
 *  holds no reference of its own. */
export function withoutShallowSites<S extends ReachSite>(sites: S[]): S[] {
  return sites.some((site) => isShallowMember(site.data)) ? sites.filter((site) => !isShallowMember(site.data)) : sites;
}

/** The sites through which a resource drives another — its step and reference
 *  sites, with no schema-from expansion: the reach every throws question asks
 *  over, so none can reach a slot another cannot. */
export function drivenSites(schema: Record<string, any>, data: unknown): ReachSite[] {
  return withoutShallowSites(enumerateSites(schema, data, { stops: false }));
}

interface SiteOptions {
  /** Keep scope sites. */
  stops: boolean;
  /** Keep schema-from sites too. */
  withSchemaFrom?: boolean;
  schemaFrom?: SchemaFromResolver;
  shapes?: ShapeResolver;
  varying?: VaryingShapes;
}

/** Where a depth-first walk of one configuration first reaches an item: the
 *  position of each step on its way, compared lexicographically. */
export type ReachOrder = readonly number[];

/** Where each item of a conditioned site holds, parallel to its lists, and
 *  where a walk of one configuration first reaches it. */
export interface SiteHolding<C = unknown> {
  readonly refs: C[];
  readonly steps: C[];
  readonly scopes: C[];
  readonly schemaFrom: C[];
  readonly order: { refs: ReachOrder[]; steps: ReachOrder[]; scopes: ReachOrder[]; schemaFrom: ReachOrder[] };
}

/** A site of a reach over varying shapes, each item with where it holds. */
export interface ConditionedReachSite<C = unknown> extends ReachSite {
  readonly holding: SiteHolding<C>;
}

export const compareOrder = (a: ReachOrder, b: ReachOrder): number => {
  for (let i = 0; i < Math.min(a.length, b.length); i++) if (a[i] !== b[i]) return a[i]! - b[i]!;
  return a.length - b.length;
};

/** Every site, one holding a shallow member included. */
export function enumerateSites(
  schema: Record<string, any>,
  data: unknown,
  { stops: keepStops, withSchemaFrom, schemaFrom, shapes, varying }: SiteOptions,
): ReachSite[] {
  if (data === undefined || data === null) return [];
  const root = reachOfSchema(schema);
  const followsStops = keepStops || schemaFrom !== undefined || shapes !== undefined;
  if (!root.drives && !(followsStops && root.stops.size > 0)) return [];
  type Held = SiteHolding & { index: Map<object, number> };
  const sites = new Map<string, ReachSite & { from: Set<object>; holding?: Held }>();
  const onData = new Set<unknown>([data]);
  const expanded = new Map<unknown, Set<SchemaReach>>();

  const siteAt = (path: string, keys: (string | number)[], found: Site) => {
    const id = JSON.stringify(keys);
    let site = sites.get(id);
    if (!site) {
      site = {
        path,
        keys,
        data: found.value,
        refs: [],
        steps: [],
        scopes: [],
        schemaFrom: [],
        from: new Set(),
      };
      if (varying) {
        site.holding = {
          refs: [],
          steps: [],
          scopes: [],
          schemaFrom: [],
          order: { refs: [], steps: [], scopes: [], schemaFrom: [] },
          index: new Map(),
        };
      }
      if (found.holder) {
        site.holder = found.holder;
        site.key = found.key;
      }
      sites.set(id, site);
    }
    return site;
  };

  /** Whether `item` is new at `site`; one already there holds where it did
   *  or where it is reached now. */
  const reached = (
    site: ReachSite & { from: Set<object>; holding?: Held },
    list: "refs" | "steps" | "scopes" | "schemaFrom",
    item: object,
    condition: unknown,
    order: ReachOrder,
  ): boolean => {
    const holding = site.holding;
    if (site.from.has(item)) {
      if (holding && varying) {
        const i = holding.index.get(item)!;
        holding[list][i] = varying.or(holding[list][i], condition);
        if (compareOrder(order, holding.order[list][i]!) < 0) holding.order[list][i] = order;
      }
      return false;
    }
    site.from.add(item);
    if (holding) {
      holding.index.set(item, holding[list].length);
      holding[list].push(condition);
      holding.order[list].push(order);
    }
    return true;
  };

  /** A class of a varying shape entered at a concrete site, walked from the
   *  queue once per growth of where it holds. */
  interface Entry {
    reach: SchemaReach;
    found: Site;
    path: string;
    keys: (string | number)[];
    patternBase: Pattern;
    anchored: boolean;
    outer: Enclosing | undefined;
    order: ReachOrder;
    condition: unknown;
    /** The data values and the reaches entered on the way, for the guards. */
    ancestors: unknown[];
    entered: [unknown, SchemaReach][];
  }
  const entries = new Map<string, Map<SchemaReach, Entry>>();
  const queue: Entry[] = [];
  const enter = (entry: Omit<Entry, "ancestors" | "entered">): void => {
    if (varying!.isNever(entry.condition)) return;
    let byReach = entries.get(JSON.stringify(entry.keys));
    if (!byReach) entries.set(JSON.stringify(entry.keys), (byReach = new Map()));
    const known = byReach.get(entry.reach);
    if (known) {
      const grown = varying!.or(known.condition, entry.condition);
      if (compareOrder(entry.order, known.order) < 0) known.order = entry.order;
      if (grown === known.condition) return;
      known.condition = grown;
      if (!queue.includes(known)) queue.push(known);
      return;
    }
    const created: Entry = {
      ...entry,
      ancestors: [...onData],
      entered: [...expanded].flatMap(([value, set]) => [...set].map((r): [unknown, SchemaReach] => [value, r])),
    };
    byReach.set(entry.reach, created);
    queue.push(created);
  };

  const walk = (
    reach: SchemaReach,
    prefix: Pattern,
    at0: Site,
    base: string,
    baseKeys: (string | number)[],
    patternBase: Pattern,
    anchored: boolean,
    outer: Enclosing | undefined,
    condition: unknown,
    order: ReachOrder,
  ): void => {
    let step = 0;
    const next = (): ReachOrder => [...order, step++];
    for (const at of reach.paths.values()) {
      const declaredPath = at.pattern;
      const rel = relativeFieldPath(declaredPath, prefix);
      if (rel === undefined) continue;
      for (const found of resolveSites(at0, rel, prefix, reach)) {
        const path = joinConcretePath(base, found.path);
        const keys = [...baseKeys, ...found.keys];
        if (at.steps.length > 0 || at.refs.length > 0) {
          const site = siteAt(path, keys, found);
          for (const step of at.steps) {
            if (!reached(site, "steps", step, condition, next())) continue;
            site.steps.push(step);
          }
          for (const entry of at.refs) {
            if (!reached(site, "refs", entry, condition, next())) continue;
            const fieldKeys = [...patternBase, ...declaredPath];
            const enclosing: Enclosing =
              atReachRoot(declaredPath) && outer
                ? outer
                : {
                    nodes: enclosingDeclarations(reach, declaredPath, entry),
                    document: reach.document,
                    lookup: shapeLookupIn(shapes, reach.document),
                  };
            const ref: ReachRef = {
              slot: refSlotOfEntry(entry),
              fieldPath: patternText(fieldKeys),
              fieldKeys,
              declaredIn: reach,
              declaredPath,
              viaAnchor: anchored,
              node: entryDeclarations.get(entry)!.node,
              enclosing: enclosing.nodes,
              enclosingIn: enclosing.document,
              ...(enclosing.lookup ? { enclosingLookup: enclosing.lookup } : {}),
              alternatives: siteAlternatives(entry, reach, prefix, at0, found),
            };
            if (entry.context) ref.context = entry.context;
            site.refs.push(ref);
          }
        }
        if (at.recurse.length === 0) continue;
        if (!found.value || typeof found.value !== "object" || onData.has(found.value)) continue;
        onData.add(found.value);
        for (const to of at.recurse) walk(reach, to, found, path, keys, patternBase, anchored, outer, condition, next());
        onData.delete(found.value);
      }
    }
    if (!followsStops || reach.stops.size === 0) return;
    for (const stop of reach.stops.values()) {
      const declaredPath = stop.pattern;
      const rel = relativeFieldPath(declaredPath, prefix);
      if (rel === undefined) continue;
      for (const found of resolveSites(at0, rel, prefix, reach)) {
        const path = joinConcretePath(base, found.path);
        const keys = [...baseKeys, ...found.keys];
        if (keepStops && (stop.scopes.length > 0 || (withSchemaFrom && stop.schemaFrom.length > 0))) {
          const site = siteAt(path, keys, found);
          for (const scope of stop.scopes) {
            if (!reached(site, "scopes", scope, condition, next())) continue;
            site.scopes.push(scope);
          }
          for (const entry of withSchemaFrom ? stop.schemaFrom : []) {
            if (!reached(site, "schemaFrom", entry, condition, next())) continue;
            const fieldKeys = [...patternBase, ...declaredPath];
            site.schemaFrom.push({
              entry,
              fieldPath: patternText(fieldKeys),
              fieldKeys,
              document: reach.document,
              viaAnchor: anchored,
            });
          }
        }
        for (const expansion of classedExpansionsAt(stop, reach, schemaFrom, shapes, varying)) {
          const position = [...order, step++];
          if (expansion.classes) {
            // Entered once per class, from the queue, under the class's
            // condition: what it reaches holds there.
            expansion.classes.forEach((each, i) =>
              enter({
                reach: each.reach,
                found,
                path,
                keys,
                patternBase: [...patternBase, ...declaredPath],
                anchored,
                outer: stopEnclosing(reach, stop, expansion.ref, outer, shapes),
                order: [...position, i],
                condition: varying!.and(condition, each.condition),
              }),
            );
            continue;
          }
          let entered = expanded.get(found.value);
          if (!entered) expanded.set(found.value, (entered = new Set()));
          if (entered.has(expansion.reach!)) continue;
          entered.add(expansion.reach!);
          walk(
            expansion.reach!,
            [],
            found,
            path,
            keys,
            [...patternBase, ...declaredPath],
            anchored || expansion.anchor,
            expansion.ref === undefined ? undefined : stopEnclosing(reach, stop, expansion.ref, outer, shapes),
            condition,
            position,
          );
          entered.delete(expansion.reach!);
        }
      }
    }
  };
  walk(root, [], { value: data, path: "", keys: [] }, "", [], [], false, undefined, varying?.always, []);
  // Each class entered, walked again wherever it holds more widely than when
  // it was last walked.
  while (queue.length > 0) {
    const entry = queue.shift()!;
    for (const value of entry.ancestors) onData.add(value);
    for (const [value, reachEntered] of entry.entered) {
      let entered = expanded.get(value);
      if (!entered) expanded.set(value, (entered = new Set()));
      entered.add(reachEntered);
    }
    let entered = expanded.get(entry.found.value);
    if (!entered) expanded.set(entry.found.value, (entered = new Set()));
    if (!entered.has(entry.reach)) {
      entered.add(entry.reach);
      walk(entry.reach, [], entry.found, entry.path, entry.keys, entry.patternBase, entry.anchored, entry.outer, entry.condition, entry.order);
    }
    onData.clear();
    onData.add(data);
    expanded.clear();
  }

  return [...sites.values()].map(({ from, holding, ...site }) => {
    if (!holding) return site;
    const { index, ...kept } = holding;
    return { ...site, holding: kept };
  });
}

/** An entry's value alternatives at one concrete site `found` below `start`,
 *  each union member paired with the value at the union's position — the site's
 *  own ancestor there, among the positions the union's pattern resolves to. */
function siteAlternatives(
  entry: RefFieldEntry,
  reach: SchemaReach,
  prefix: Pattern,
  start: Site,
  found: Site,
): ReachRef["alternatives"] {
  const declared = entryAlternatives.get(entry);
  if (!declared) return [];
  return declared.map(({ node, diverging }) => {
    const members: { member: Record<string, any>; document: Record<string, any>; value: unknown }[] = [];
    for (const choice of diverging) {
      const rel = samePattern(choice.path, prefix) ? [] : relativeFieldPath(choice.path, prefix);
      const position =
        rel === undefined
          ? undefined
          : resolveSites(start, rel, prefix, reach).find(
              (site) =>
                site.keys.length <= found.keys.length &&
                site.keys.every((key, i) => found.keys[i] === key),
            );
      if (!position) return { node, members: undefined };
      members.push({ member: unionMember(choice), document: reach.document, value: position.value });
    }
    return { node, members };
  });
}

/** A concrete position of a resource at or above a reference slot. */
export interface ReachPosition {
  path: string;
  value: unknown;
  /** The declared pattern of a slot the position leads to (or is), in its
   *  dotted spelling. */
  fieldPath: string;
  /** The same pattern as segments — exact for a key holding a dot. */
  fieldKeys: Pattern;
}

/**
 * Every concrete position of a resource at or ABOVE one of its reference
 * slots — the slot itself, and each container on the way to it — recursion
 * unrolled as deep as the data goes (with the same ancestor-alias guard as
 * {@link reachSites}) and, with `schemaFrom` / `shapes`, static schema-from
 * slots and named shapes expanded.
 * What a value written ABOVE a slot is asked about: an expression there leaves
 * no concrete site below it, yet it holds the slot's value.
 */
export function reachPositions(
  schema: Record<string, any>,
  data: unknown,
  schemaFrom?: SchemaFromResolver,
  shapes?: ShapeResolver,
): ReachPosition[] {
  if (data === undefined || data === null) return [];
  const root = reachOfSchema(schema);
  const positions = new Map<string, ReachPosition>();
  const onData = new Set<unknown>([data]);
  const expanded = new Map<unknown, Set<SchemaReach>>();

  const emit = (
    reach: SchemaReach,
    prefix: Pattern,
    at0: Site,
    base: string,
    baseKeys: (string | number)[],
    rel: Pattern,
    fieldKeys: Pattern,
  ) => {
    for (const relPrefix of patternPrefixes(rel)) {
      for (const found of resolveSites(at0, relPrefix, prefix, reach)) {
        const id = JSON.stringify([...baseKeys, ...found.keys]);
        if (positions.has(id)) continue;
        positions.set(id, {
          path: joinConcretePath(base, found.path),
          value: found.value,
          fieldPath: patternText(fieldKeys),
          fieldKeys,
        });
      }
    }
  };

  const walk = (
    reach: SchemaReach,
    prefix: Pattern,
    at0: Site,
    base: string,
    baseKeys: (string | number)[],
    patternBase: Pattern,
  ): void => {
    for (const at of reach.paths.values()) {
      if (at.refs.length === 0 && at.recurse.length === 0) continue;
      const declaredPath = at.pattern;
      const rel = relativeFieldPath(declaredPath, prefix);
      if (rel === undefined) continue;
      // A back-edge's position leads to the slots below the node it re-enters.
      const leadsTo =
        at.refs.length > 0
          ? declaredPath
          : [...reach.paths.values()].find(
              (below) =>
                below.refs.length > 0 &&
                at.recurse.some((to) => relativeFieldPath(below.pattern, to) !== undefined),
            )?.pattern;
      if (leadsTo !== undefined) emit(reach, prefix, at0, base, baseKeys, rel, [...patternBase, ...leadsTo]);
      if (at.recurse.length === 0) continue;
      for (const found of resolveSites(at0, rel, prefix, reach)) {
        if (!found.value || typeof found.value !== "object" || onData.has(found.value)) continue;
        onData.add(found.value);
        const path = joinConcretePath(base, found.path);
        const keys = [...baseKeys, ...found.keys];
        for (const to of at.recurse) walk(reach, to, found, path, keys, patternBase);
        onData.delete(found.value);
      }
    }
    if (!schemaFrom && !shapes) return;
    for (const stop of reach.stops.values()) {
      const declaredPath = stop.pattern;
      const rel = relativeFieldPath(declaredPath, prefix);
      if (rel === undefined) continue;
      for (const { reach: anchored, anchor } of expansionsAt(stop, reach, schemaFrom, shapes)) {
        if (!leadsToSlot(anchored, schemaFrom, shapes)) continue;
        // A named shape is part of the schema that names it, so the position
        // above it leads to the first slot the shape declares.
        const firstSlot = anchor
          ? undefined
          : [...anchored.paths.values()].find((at) => at.refs.length > 0)?.pattern;
        const anchoredBase = [...patternBase, ...declaredPath];
        // Emitted with or without a concrete site at the stop: a value computed
        // above it leaves none, yet holds the slot's value.
        emit(reach, prefix, at0, base, baseKeys, rel, [...anchoredBase, ...(firstSlot ?? [])]);
        for (const found of resolveSites(at0, rel, prefix, reach)) {
          let entered = expanded.get(found.value);
          if (!entered) expanded.set(found.value, (entered = new Set()));
          if (entered.has(anchored)) continue;
          entered.add(anchored);
          walk(
            anchored,
            [],
            found,
            joinConcretePath(base, found.path),
            [...baseKeys, ...found.keys],
            anchoredBase,
          );
          entered.delete(anchored);
        }
      }
    }
  };
  walk(root, [], { value: data, path: "", keys: [] }, "", [], []);
  return [...positions.values()];
}

/** True when `reach`, or a reach one of its stops hands off to, holds a step or
 *  reference slot. */
function leadsToSlot(
  reach: SchemaReach,
  schemaFrom: SchemaFromResolver | undefined,
  shapes: ShapeResolver | undefined,
  seen: Set<SchemaReach> = new Set(),
): boolean {
  if (reach.drives) return true;
  if (seen.has(reach)) return false;
  seen.add(reach);
  for (const stop of reach.stops.values()) {
    for (const next of expansionsAt(stop, reach, schemaFrom, shapes)) {
      if (leadsToSlot(next.reach, schemaFrom, shapes, seen)) return true;
    }
  }
  return false;
}

/** Every non-empty prefix of a relative pattern, one per step a walk takes:
 *  `a.b[].c` → `a`, `a.b`, `a.b[]`, `a.b[].c`. */
function patternPrefixes(rel: Pattern): Pattern[] {
  const out: Pattern[] = [];
  for (let i = 1; i <= rel.length; i++) out.push(rel.slice(0, i));
  return out;
}

interface Site {
  value: unknown;
  path: string;
  keys: (string | number)[];
  holder?: Record<string, unknown> | unknown[];
  key?: string | number;
}

/** The values at `rel` below `start`, where `rel` is relative to the pattern
 *  `prefix`. A `{}` segment skips the keys the reach records as declared for
 *  that pattern; each `[]` iterates one array level; any other segment is one
 *  property name, read as written. A live resource a slot holds is no part of
 *  the declaration, so nothing is read below it. Paths are relative to `start`. */
function resolveSites(start: Site, rel: Pattern, prefix: Pattern, reach: SchemaReach): Site[] {
  let sites: Site[] = [{ ...start, path: "", keys: [] }];
  const field: PatternSegment[] = [...prefix];
  for (const segment of rel) {
    field.push(segment);
    const next: Site[] = [];
    if (typeof segment === "string") {
      for (const site of sites) {
        if (!site.value || typeof site.value !== "object" || getRefIdentity(site.value)) continue;
        const entry = (site.value as Record<string, unknown>)[segment];
        if (entry == null) continue;
        next.push({
          value: entry,
          path: appendConcreteKey(site.path, segment),
          keys: [...site.keys, segment],
          holder: site.value as Record<string, unknown>,
          key: segment,
        });
      }
    } else if (segment.wildcard === "{}") {
      const declared = reach.declaredKeys.get(patternKey(field));
      for (const site of sites) {
        if (!site.value || typeof site.value !== "object" || Array.isArray(site.value)) continue;
        for (const [key, entry] of Object.entries(site.value as Record<string, unknown>)) {
          if (entry == null || declared?.has(key)) continue;
          next.push({
            value: entry,
            path: appendConcreteKey(site.path, key),
            keys: [...site.keys, key],
            holder: site.value as Record<string, unknown>,
            key,
          });
        }
      }
    } else {
      for (const holder of sites) {
        if (!Array.isArray(holder.value)) continue;
        const array = holder.value;
        for (const i of heldIndices(array)) {
          const item = array[i];
          if (item == null) continue;
          next.push({
            value: item,
            path: `${holder.path}[${i}]`,
            keys: [...holder.keys, i],
            holder: array,
            key: i,
          });
        }
      }
    }
    sites = next;
  }
  return sites;
}

/** `pattern` relative to `prefix`, or undefined when it is not strictly below
 *  it. A result starting `[]` iterates the value at `prefix` itself. */
function relativeFieldPath(pattern: Pattern, prefix: Pattern): Pattern | undefined {
  if (prefix.length === 0) return pattern;
  if (pattern.length <= prefix.length) return undefined;
  for (let i = 0; i < prefix.length; i++) {
    if (!sameSegment(pattern[i]!, prefix[i]!)) return undefined;
  }
  return pattern.slice(prefix.length);
}

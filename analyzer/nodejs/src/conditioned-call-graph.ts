/**
 * The call graph of every configuration at once: each node and edge with the
 * condition it holds under, read in UNION coordinates — a place is its union
 * keys, a list item keeping the index it is written at whichever items a
 * configuration drops.
 *
 * A declaration holding no choice and no cut point is read as written, in
 * one plain build with every other such declaration, and holds where it is
 * declared: none of its elements enters the CONDITION OVERLAY, which keeps
 * where each element of every other declaration holds.
 *
 * Every other declaration is read once per CHAIN of options inside it — the options
 * enclosing one place, innermost last, the empty chain included — and, beside
 * a chain not passing through it, once per option of a choice written at one
 * of its kind's scope fields, whose members every name in its regions reads
 * first. A view takes exactly those options and drops every other choice (a
 * list item it decides is held as `null`, so the indices stand), and the
 * graph builder reads it as the plain driver's would: inline declarations
 * extracted, step lists walked, module calls read. What the view's graph holds
 * at a place is taken from the one view whose chain is the options enclosing
 * that place, so an element is read once per chain, never once per
 * combination of the choices beside it: a declaration holding k independent
 * choices is read 2k + 1 times at most.
 *
 * A target is resolved through the conditioned name index — scope first, then
 * the module — each outcome with where it holds; an inline declaration the
 * view extracted is its holder's own, unless a forward view holds it as the
 * declaration that wrote it does: then it is that writer's extraction. A
 * whole-application pass reads the
 * result as its own conditions (`conditionWorld`), or at the witness of a
 * branch no configuration takes, forced there (`witnessWorld`); a finding
 * names and places what it is about where a reader decides the choices
 * (`identityBy`, `reportedBy`) — the facts the union world's placement
 * moves a finding about a node by.
 *
 * Browser-safe.
 */
import { joinConcretePath } from "@telorun/sdk";
import type { ResourceManifest } from "@telorun/sdk";
import { isCompiledValue } from "@telorun/sdk";
import { isRefSentinel, isTaggedSentinel } from "@telorun/templating";
import type { AliasResolver } from "./alias-resolver.js";
import { observingKeyCosts, reportKeyCost } from "./cel-site-judgements.js";
import {
  buildCallGraph,
  isGraphDeclaration,
  selectorKeysOf,
  nodeIdFor,
  type CallGraph,
  type CallGraphEdge,
  type CallGraphNode,
  type ResourceGraphNode,
  type StepGraphNode,
} from "./call-graph.js";
import {
  holdingOf,
  isAlternatives,
  takenAt,
  type Alternatives,
  type ChoiceDecider,
  type ConditionedDeclaration,
  type ConditionedExpansion,
  type Holding,
  type World,
} from "./conditioned-expansion.js";
import type { ConditionedNameIndex, ConditionedOutcome, NamePopulation } from "./conditioned-name-index.js";
import { isForwardedDeclaration } from "./forwarded-declaration.js";
import type { DefinitionRegistry, ReachDecision, VaryingShapeClasses } from "./definition-registry.js";
import { isModuleKind } from "./module-kinds.js";
import { moduleAliasScope } from "./module-alias-scope.js";
import { normalizeEachInlineResource, normalizeInlineResources } from "./normalize-inline-resources.js";
import { FALSE, TRUE, type Condition, type ConditionSpace } from "./presence-condition.js";
import { refSentinelTarget } from "./ref-sentinel-target.js";
import { isResolvedReference } from "./resolved-reference.js";
import { readOrigin } from "./rewrite-synthetic-origins.js";
import { scopedMemberId } from "./node-identity.js";
import type { ScopeSite } from "./scope-address.js";
import { addressOf, importPathOf, referenceLookup, type ReferenceName } from "./scoped-name-resolver.js";
import { isKindDocumentOrImport } from "./system-kinds.js";
import { parseKeys, pathText } from "./template-expansion.js";
import { patternKey } from "./reference-reach.js";
import { placeByUnionKeysBy } from "./region-part.js";
import { countNodes } from "./key-parts.js";
import type { CutPointHolder } from "./key-door.js";
import { wayTo } from "./shallow-member.js";
import { isAtOrAbove } from "./relation-sites.js";
import type { ConditionedReachSite } from "./reach-sites.js";
import { APP_DOMAIN, lifetimeDomains, reExportedOwner, type LifetimeDomain } from "./call-graph.js";
import { kindIsA } from "./co-referrer-slot.js";
import { coReferrerKindIn } from "./validate-co-referrers.js";
import { instancesInLoadOrder } from "./co-referrers.js";
import type { LoopLogic } from "./dependency-graph.js";
import type { ModuleDocuments } from "./module-documents.js";
import type { ScopedImportIndex } from "./scoped-import-index.js";
import { pointerToPath } from "./resource-rule.js";

type Keys = readonly (string | number)[];

/** Where a graph element holds: the conjunction of its holdings, each of
 *  which a forced witness decides by its path. */
export interface HeldAt {
  readonly condition: Condition;
  readonly holdings: readonly Holding[];
}

/** A node of some configuration's graph. */
export interface HeldGraphNode {
  /** Its identity over every configuration. */
  readonly id: string;
  /** The node as the view's graph holds it. */
  readonly node: ResourceGraphNode | StepGraphNode;
  /** The declaration of the union it is written in, and where. */
  readonly declaration: ConditionedDeclaration;
  readonly keys: Keys;
  /** For a step, the resource declaring it; for a scope member, the scope it
   *  is declared in. */
  readonly owner?: string;
  readonly site?: ScopeSite;
  /** An inline declaration a run extracts as a declaration of its own, and
   *  how many extractions deep. */
  readonly extracted?: true;
  readonly depth?: number;
}

/** One reading of a declaration: what it normalizes to. */
export interface HeldView {
  readonly declaration: ConditionedDeclaration;
  /** The declaration and each inline declaration it extracts, with its node
   *  id and where it is written. */
  readonly manifests: readonly { readonly manifest: ResourceManifest; readonly id: string; readonly keys: Keys }[];
}

/**
 * Where an element of a declaration holding a choice or a cut point holds —
 * its entry in the graph's CONDITION OVERLAY, the only place a condition
 * differing from its declaration's own is kept. An element with no entry
 * holds where its declaration does, takes no option, is at home wherever its
 * declaration writes the place, and stands at its keys' document order.
 */
interface HeldFacts extends HeldAt {
  /** A node's: the options the view reading it takes, and where its keys
   *  stand in document order. */
  readonly taken?: ReadonlyMap<Alternatives, number>;
  readonly place?: readonly number[];
  /** A view's: whether the place at `keys` of the declaration is its own —
   *  the options enclosing it exactly the view's chain — where that place
   *  stands in document order, as an edge's rank orders, and where it holds. */
  readonly home?: (keys: Keys) => boolean;
  readonly orderOf?: (keys: Keys) => number[];
  readonly heldAt?: (keys: Keys) => HeldAt;
}

/** Each element of a declaration holding a choice or a cut point, to where it
 *  holds. */
type ConditionOverlay = Map<object, HeldFacts>;

/** Anything that holds somewhere: a plain {@link HeldAt} or a graph element. */
export type Held = HeldAt | HeldGraphNode | HeldGraphEdge | HeldView;
/** An edge as built to be added to a graph. */
export type HeldEdgeInput = HeldGraphEdge & HeldAt;

/** The options a declaration holding no choice takes. */
const NO_OPTIONS: ReadonlyMap<Alternatives, number> = new Map();
const NO_KEYS: Keys = [];
const NO_WRITERS: ReadonlyMap<string, string> = new Map();
const NO_NODES: CallGraphNode[] = [];
const NO_EDGES: CallGraphEdge[] = [];

/** `edge` as a build not holding its target holds it. */
function unresolved(edge: CallGraphEdge): CallGraphEdge {
  const { to, scoped, ...rest } = edge;
  return rest;
}

/** Whether `root`, holding no choice, writes a value at `keys`. */
function writtenAt(root: unknown, keys: Keys): boolean {
  let node = root;
  for (const key of keys) {
    if (node === null || typeof node !== "object") return false;
    node = (node as Record<string | number, unknown>)[key];
    if (node === undefined) return false;
  }
  return true;
}

/** Each object of `value`, written at `keys`, by where it stands. */
function indexObjects(out: Map<object, Keys>, value: unknown, keys: Keys): void {
  if (value === null || typeof value !== "object" || isRefSentinel(value) || isTaggedSentinel(value) || isCompiledValue(value)) return;
  if (out.has(value)) return;
  out.set(value, keys);
  if (Array.isArray(value)) value.forEach((item, i) => indexObjects(out, item, [...keys, i]));
  else for (const [key, member] of Object.entries(value)) indexObjects(out, member, [...keys, key]);
}

/** What one declaration read as written holds of the plain build. */
interface PlainReading {
  readonly normalized: readonly ResourceManifest[];
  readonly nodes: readonly CallGraphNode[];
  /** Its edges in the order the build adds them, one reaching another
   *  declaration left unresolved. */
  readonly edges: readonly CallGraphEdge[];
}

/** The one build of every declaration read as written. */
interface PlainBuild {
  readonly graph: CallGraph;
  readonly reads: ReadonlyMap<ConditionedDeclaration, PlainReading>;
}

/** A CUT POINT of a declaration: a reference site some configuration's
 *  named shapes read differently — a slot only some classes declare, or
 *  slots that differ between them — as one side of a view meets it: where it
 *  is written in the declaration, and its sides. */
interface MetSlot {
  readonly id: string;
  readonly keys: Keys;
  readonly sides: readonly SlotSide[];
}

/** One side of a cut point: the items of its site held together, and where. */
export interface SlotSide {
  readonly held: ReadonlySet<number>;
  readonly condition: Condition;
}

/** One side of a view's cut points: each cut point it takes another side of
 *  than its first, outermost first; every other one it meets on its first. */
interface SlotReading {
  readonly chain: readonly { readonly slot: MetSlot; readonly side: number }[];
}

/**
 * The sides of a conditioned site: each distinct set of its items holding
 * together, with where — one side holding every item where they all hold
 * everywhere. The side holding fewest items first, so a slot only some
 * classes declare is read as written first.
 */
export function slotSides(site: ConditionedReachSite<Condition>, space: ConditionSpace): SlotSide[] {
  const { refs, steps, scopes, schemaFrom } = site.holding;
  const items = [...refs, ...steps, ...scopes, ...schemaFrom];
  if (items.every((condition) => condition === TRUE)) return [{ held: new Set(items.map((_, i) => i)), condition: TRUE }];
  const sides: SlotSide[] = [];
  let remaining = TRUE;
  while (remaining !== FALSE) {
    const at = space.firstAssignment(remaining)!;
    const held = new Set<number>();
    let condition = TRUE;
    items.forEach((item, i) => {
      const holds = space.holds(item, at);
      if (holds) held.add(i);
      condition = space.and(condition, holds ? item : space.not(item));
    });
    sides.push({ held, condition });
    remaining = space.and(remaining, space.not(condition));
  }
  return sides.sort((x, y) => x.held.size - y.held.size);
}

/**
 * How one side of a view decides the reach: a site every class declares
 * alike whole, a cut point on the side `reading` takes of it — its first
 * where `reading` takes none. Each cut point met is recorded in `met`, by
 * where it is written in the declaration `view` names — a declaration
 * extraction drew out found through its origin.
 */
function slotDecision(reading: SlotReading, met: Map<string, MetSlot>, space: ConditionSpace, view: ResourceManifest): ReachDecision<Condition> {
  const placed = new Map<string, Keys>();
  const keysOf = (resource: ResourceManifest): Keys | undefined => {
    const name = resource.metadata?.name as string | undefined;
    const origin = readOrigin(resource);
    if (!origin) return name === view.metadata?.name && resource.kind === view.kind ? [] : undefined;
    const parent = placed.get(origin.parentName);
    if (!parent) return undefined;
    const keys = [...parent, ...(origin.keysFromParent ?? parseKeys(origin.pathFromParent))];
    if (name !== undefined) placed.set(name, keys);
    return keys;
  };
  const sidesOf = new WeakMap<object, SlotSide[]>();
  return (condition, site, resource) => {
    const at = keysOf(resource);
    if (at && at.length === 0 && typeof resource.metadata?.name === "string") placed.set(resource.metadata.name, at);
    if (condition === TRUE || at === undefined) return true;
    let sides = sidesOf.get(site);
    if (!sides) sidesOf.set(site, (sides = slotSides(site, space)));
    if (sides.length === 1) return true;
    const keys = [...at, ...site.keys];
    const id = JSON.stringify(keys);
    if (!met.has(id)) met.set(id, { id, keys, sides });
    const index = [...site.holding.refs, ...site.holding.steps, ...site.holding.scopes, ...site.holding.schemaFrom].indexOf(condition);
    const side = reading.chain.find((each) => each.slot.id === id)?.side ?? 0;
    return sides[side]!.held.has(index);
  };
}

/** How an edge's target is resolved. */
export type TargetRequest =
  /** An inline declaration the same view extracted. */
  | { readonly form: "extracted"; readonly id: string }
  /** The view of a templated declaration's body entry its dispatch forwards into. */
  | { readonly form: "entry"; readonly id: string }
  /** A bare name, scope first — among the analysed modules' own declarations,
   *  or every declaration for one a dependency wrote. */
  | {
      readonly form: "name";
      readonly population: NamePopulation;
      readonly name: string;
      readonly module: string | undefined;
      readonly within?: ScopeSite;
      readonly importPath?: readonly string[];
    }
  /** A bound reference: the declaration its binding locates, wherever it is
   *  read — a scope member in its scope, else of its module instance. */
  | {
      readonly form: "bound";
      readonly name: string;
      readonly module: string | undefined;
      readonly importPath?: readonly string[];
      readonly within?: ScopeSite;
    }
  /** A name another module declares, through an alias written in `source`. */
  | {
      readonly form: "alias";
      readonly alias: string;
      readonly name: string;
      readonly module: string | undefined;
      readonly importPath: readonly string[];
    }
  /** A module call through the declaring module's own names. */
  | { readonly form: "call"; readonly name: string; readonly module: string | undefined }
  /** A co-referrer a `callsCoReferrers` edge (`via`) reaches: the declaration
   *  `id`, wherever `via` and its edge at the call's slot (`referrer`) both name
   *  `target`. */
  | {
      readonly form: "coReferrer";
      readonly via: HeldGraphEdge;
      readonly referrer: HeldGraphEdge;
      readonly target: string;
      readonly id: string;
    }
  /** Nothing this graph resolves. */
  | { readonly form: "none" };

/** An edge of some configuration's graph. */
export interface HeldGraphEdge {
  /** The edge as the view's graph holds it — `from` and `to` are the view's. */
  readonly edge: CallGraphEdge;
  /** The node it leaves (a resource or a step) and the resource declaring it. */
  readonly from: string;
  readonly owner: string;
  readonly declaration: ConditionedDeclaration;
  /** The place of its site in the declaration. */
  readonly keys: Keys;
  /** The owner as the view holding the edge reads it — what `edge.path` is a
   *  path of; absent for an edge no view reads (a template dispatch). */
  readonly reading?: ResourceManifest;
  readonly target: TargetRequest;
  /** Its place among the edges its owner holds, in the order a run adds them. */
  readonly rank: readonly number[];
  /** What tells it from its owner's other edges across views. */
  readonly identity: string;
}

/** One outcome of an edge's target and where it holds. */
export interface HeldTarget<T> {
  /** The node it reaches, undefined for none. */
  readonly to: string | undefined;
  /** Whether that node is a scope member. */
  readonly scoped: boolean;
  readonly held: T;
}

export interface ConditionedCallGraphInputs {
  readonly union: ConditionedExpansion;
  readonly names: ConditionedNameIndex;
  readonly defs: DefinitionRegistry;
  readonly aliases: AliasResolver;
  readonly aliasesByModule: Map<string, AliasResolver>;
  /** The top-level fields of a holder's kind declaring a scope. */
  readonly scopeFieldsOf: (holder: ResourceManifest) => readonly string[];
  /** Runs a graph build with the named shapes some configuration varies
   *  registered, every option kept. */
  readonly withShapes: <T>(build: () => T) => T;
  /** The named shapes some configuration varies, as their classes: a
   *  reference slot one declares is a cut point of the declaration, read once
   *  per side of it. */
  readonly varying?: VaryingShapeClasses<Condition>;
  /** Where named shapes vary: whether a declaration holds a cut point its
   *  normalization writes. A declaration none is known of is read per chain
   *  of its options. */
  readonly holdsCutPoint?: CutPointHolder;
  /** Every imported library's full documents — the order a library instance's
   *  declarations are read in. */
  readonly libraries?: readonly ModuleDocuments[];
  /** Every scoped `Telo.Import` the union writes, with where it is present:
   *  what a scoped import's instance lives as long as. */
  readonly scopedImports?: () => ScopedImportIndex;
}

/** What the lifetime of a node is read from. */
interface LifetimeInputs {
  readonly libraries: readonly ModuleDocuments[] | undefined;
  readonly scopedImports: (() => ScopedImportIndex) | undefined;
}

/** The lifetime domain a node lives in — a scoped `Telo.Import`'s instance —
 *  and where it holds: where that import is present, any one of its readings. */
export interface HeldLifetime {
  readonly domain: LifetimeDomain;
  readonly readings: readonly HeldAt[];
}

/** How graph elements hold, in the connectives `logic` computes in: under
 *  conditions over every configuration, or at one witness. */
export interface GraphWorld<T> {
  readonly logic: LoopLogic<T>;
  at(element: Held): T;
  targets(edge: HeldGraphEdge): HeldTarget<T>[];
  /** The edges reaching node `id`, in the order a run's graph lists them. */
  incoming(id: string): { edge: HeldGraphEdge; held: T }[];
}

/** One option a view takes. */
interface Taken {
  readonly alternatives: Alternatives;
  readonly option: number;
}

/** The options enclosing one place, innermost last, and where they hold. */
interface Chain {
  readonly taken: readonly Taken[];
  readonly holdings: readonly Holding[];
  readonly condition: Condition;
}

const ABSENT = Symbol("absent");


const isPlainObject = (value: unknown): value is Record<string, unknown> => {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
};

/** Whether `value` writes a choice anywhere a view reads one. */
function writesChoice(value: unknown): boolean {
  if (isAlternatives(value)) return true;
  if (value === null || typeof value !== "object" || isRefSentinel(value) || isTaggedSentinel(value) || isCompiledValue(value)) return false;
  if (Array.isArray(value)) return value.some(writesChoice);
  for (const key in value) if (writesChoice((value as Record<string, unknown>)[key])) return true;
  return false;
}

/** Every chain of options inside `root`, the empty one first. */
function chainsOf(root: unknown, space: ConditionSpace, base: Holding, met?: { choice: boolean }): Chain[] {
  const out: Chain[] = [{ taken: [], holdings: [base], condition: base.condition }];
  const visit = (value: unknown, chain: Chain, seen: Set<object>): void => {
    if (isAlternatives(value)) {
      if (met) met.choice = true;
      value.options.forEach((option, index) => {
        if (!option.present) return;
        const next: Chain = {
          taken: [...chain.taken, { alternatives: value, option: index }],
          holdings: [...chain.holdings, holdingOf(option)],
          condition: space.and(chain.condition, option.condition),
        };
        out.push(next);
        visit(option.value, next, seen);
      });
      return;
    }
    if (value === null || typeof value !== "object" || isRefSentinel(value) || isTaggedSentinel(value) || isCompiledValue(value)) {
      return;
    }
    if (seen.has(value)) return;
    seen.add(value);
    for (const member of Array.isArray(value) ? value : Object.values(value)) visit(member, chain, seen);
    seen.delete(value);
  };
  visit(root, out[0]!, new Set());
  return out;
}

/** `root` with the options of `taken` taken and every other choice dropped —
 *  a list item one decides held as `null`. */
export function viewOf(root: unknown, taken: ReadonlyMap<Alternatives, number>): unknown {
  const resolve = (value: unknown): unknown => {
    if (isAlternatives(value)) {
      const index = taken.get(value);
      if (index === undefined) return ABSENT;
      const option = value.options[index]!;
      return option.present ? resolve(option.value) : ABSENT;
    }
    if (Array.isArray(value)) {
      let copy: unknown[] | undefined;
      value.forEach((item, i) => {
        const resolved = resolve(item);
        const held = resolved === ABSENT ? null : resolved;
        if (held !== item) (copy ??= [...value])[i] = held;
      });
      return copy ?? value;
    }
    if (!isPlainObject(value)) return value;
    let copy: Record<string, unknown> | undefined;
    for (const key of Object.keys(value)) {
      const member = value[key];
      const resolved = resolve(member);
      if (resolved === member) continue;
      copy ??= { ...value };
      if (resolved === ABSENT) delete copy[key];
      else copy[key] = resolved;
    }
    return copy ?? value;
  };
  return resolve(root);
}

/** The choices enclosing the place at `keys` of `root` under `taken`, in
 *  order; undefined where the view does not hold the place. */
export function choicesOnTheWay(root: unknown, keys: Keys, taken: ReadonlyMap<Alternatives, number>): Alternatives[] | undefined {
  const out: Alternatives[] = [];
  let node = root;
  const settle = (): boolean => {
    while (isAlternatives(node)) {
      const index = taken.get(node);
      if (index === undefined) return false;
      out.push(node);
      const option = node.options[index]!;
      if (!option.present) return false;
      node = option.value;
    }
    return true;
  };
  for (const key of keys) {
    if (!settle()) return undefined;
    if (node === null || typeof node !== "object") return undefined;
    node = (node as Record<string | number, unknown>)[key];
    if (node === undefined) return undefined;
  }
  return settle() ? out : undefined;
}

/** Where the place at `keys` stands in document order: at each object its
 *  member's index, at each list its item's, at a choice the option taken. */
function documentOrder(root: unknown, keys: Keys, taken: ReadonlyMap<Alternatives, number>): number[] {
  const out: number[] = [];
  let node = root;
  for (const key of keys) {
    while (isAlternatives(node)) {
      const index = taken.get(node) ?? 0;
      out.push(index);
      node = node.options[index]?.value;
    }
    if (Array.isArray(node)) {
      out.push(Number(key));
      node = node[Number(key)];
    } else if (node !== null && typeof node === "object") {
      out.push(Object.keys(node).indexOf(String(key)));
      node = (node as Record<string, unknown>)[String(key)];
    } else {
      out.push(-1);
    }
  }
  return out;
}

/** The order a run adds the edges of one resource in: steps', reference
 *  sites', module calls'. */
const STEP_EDGES = 0;
const REFERENCE_EDGES = 1;
const MODULE_CALLS = 2;

export class ConditionedCallGraph {
  readonly nodes: readonly HeldGraphNode[];
  readonly edges: readonly HeldGraphEdge[];
  /** Every reading, a `Telo.Import`'s included. */
  readonly views: readonly HeldView[];
  private readonly byId = new Map<string, HeldGraphNode>();
  /** Every reading of each node id, in node order. */
  private readonly readingIndex = new Map<string, HeldGraphNode[]>();
  private readonly fromIndex = new Map<string, HeldGraphEdge[]>();
  private readonly byFrom = new Map<string, HeldGraphEdge[]>();
  private readonly stepIndex = new Map<string, HeldGraphNode[]>();
  /** Where each node a run's graph files at module scope stands among its nodes. */
  private readonly nodeOrders = new Map<string, readonly number[]>();
  private incomingIndex: Map<string, HeldGraphEdge[]> | undefined;
  private readonly runKeys = new Map<HeldGraphEdge, readonly number[]>();
  /** Where each declaration holds, as an element of it with no overlay entry does. */
  private readonly declared = new Map<ConditionedDeclaration, HeldAt>();
  /** Each re-exported copy's node, to the node of the declaration it stands for. */
  private readonly owners = new Map<string, string>();

  constructor(
    private readonly union: ConditionedExpansion,
    private readonly names: ConditionedNameIndex,
    private readonly scope: Pick<ConditionedCallGraphInputs, "defs" | "aliases" | "aliasesByModule" | "varying">,
    nodes: HeldGraphNode[],
    edges: HeldGraphEdge[],
    views: HeldView[],
    private readonly overlay: ConditionOverlay,
    private readonly lifetimeInputs: LifetimeInputs = { libraries: undefined, scopedImports: undefined },
  ) {
    this.nodes = nodes;
    this.edges = edges;
    this.views = views;
    const declarationIndex = new Map<object, number>();
    let at = 0;
    for (const declaration of union.declarations) declarationIndex.set(declaration, at++);
    for (const view of union.views) declarationIndex.set(view, at++);
    const viewCount = union.declarations.length;
    for (const node of nodes) {
      const readings = this.readingIndex.get(node.id);
      if (readings) readings.push(node);
      else {
        this.readingIndex.set(node.id, [node]);
        this.byId.set(node.id, node);
      }
      if (node.node.type === "step" && node.owner !== undefined) {
        const list = this.stepIndex.get(node.owner);
        if (list) list.push(node);
        else this.stepIndex.set(node.owner, [node]);
      }
      if (readings || node.node.type !== "resource" || node.site) continue;
      // Declarations in the union's order, then what extraction draws out of
      // them, by depth — as a run's graph lists its nodes.
      const index = declarationIndex.get(node.declaration) ?? 0;
      const view = index >= viewCount ? 1 : 0;
      this.nodeOrders.set(node.id, node.extracted ? [view * 2 + 1, node.depth ?? 1, index, ...this.placeOf(node)] : [view * 2, index]);
    }
    for (const [owner, list] of this.stepIndex) {
      if (list.length < 2) continue;
      const places = new Map(list.map((step) => [step, this.placeOf(step)] as const));
      this.stepIndex.set(owner, list.sort((a, b) => compareRanks(places.get(a)!, places.get(b)!)));
    }
    // A resource named directly and through a re-export is one target.
    const byName = new Map<string, HeldGraphNode | HeldGraphNode[]>();
    for (const node of this.byId.values()) {
      if (node.node.type !== "resource" || node.site) continue;
      const known = byName.get(node.node.name);
      if (!known) byName.set(node.node.name, node);
      else if (Array.isArray(known)) known.push(node);
      else byName.set(node.node.name, [known, node]);
    }
    for (const list of byName.values()) {
      // A copy is one of several declarations of its name.
      if (!Array.isArray(list)) continue;
      for (const node of list) {
        const owner = reExportedOwner((node.node as ResourceGraphNode).manifest, list, (n) => (n.node as ResourceGraphNode).manifest);
        if (owner) this.owners.set(node.id, owner.id);
      }
    }
    for (const edge of edges) {
      const list = this.fromIndex.get(edge.owner);
      if (list) list.push(edge);
      else this.fromIndex.set(edge.owner, [edge]);
    }
    for (const list of this.fromIndex.values()) {
      if (list.length > 1) list.sort((a, b) => compareRanks(a.rank, b.rank));
      for (const edge of list) {
        const from = this.byFrom.get(edge.from);
        if (from) from.push(edge);
        else this.byFrom.set(edge.from, [edge]);
      }
    }
  }

  /** This graph with `added` beside its own edges — a projection's own edges. */
  withEdges(added: readonly HeldEdgeInput[]): ConditionedCallGraph {
    if (added.length === 0) return this;
    return new ConditionedCallGraph(
      this.union,
      this.names,
      this.scope,
      [...this.nodes],
      [...this.edges, ...added],
      [...this.views],
      this.overlay,
      this.lifetimeInputs,
    );
  }

  /** The declaration node `id` stands for: a re-exported copy's owner, or `id`
   *  itself — what every edge reaching either reaches. */
  declarationOf(id: string): string {
    return this.ownerOf(id)!;
  }

  /** The keys of the case map's selector deciding `edge`'s use, where one does. */
  selectorOf(edge: HeldGraphEdge): Keys | undefined {
    const pointer = edge.edge.useBy;
    return pointer === undefined ? undefined : selectorKeysOf(edge.keys, pointer);
  }

  private lifetimes: Map<string, HeldLifetime | undefined> | undefined;
  private domains: ReturnType<typeof lifetimeDomains> | undefined;

  /**
   * The lifetime domains of the module-scope resource nodes, over the
   * instance tree every configuration's: each scoped import an option writes
   * reaches an instance of its own, so two options importing different
   * libraries at one place are two domains.
   */
  lifetimeDomains(): ReturnType<typeof lifetimeDomains> {
    if (!this.domains) {
      const nodes = new Map<string, ResourceGraphNode>();
      for (const held of this.resourceNodes()) nodes.set(held.id, { ...(held.node as ResourceGraphNode), id: held.id });
      this.domains = lifetimeDomains(
        this.union.declarations.map((d) => everyOptionWritten(d.manifest) as ResourceManifest),
        nodes,
        this.lifetimeInputs.libraries,
      );
    }
    return this.domains;
  }

  /**
   * The lifetime domain resource node `id` lives in — the instance a scoped
   * `Telo.Import` reaches, and the isolated ones beneath it — held where that
   * import is present, read off the presence of the members reaching that
   * instance's library; undefined for a node the application holds for its
   * whole life.
   */
  lifetimeOf(id: string): HeldLifetime | undefined {
    if (!this.lifetimes) {
      const domains = this.lifetimeDomains();
      const index = this.lifetimeInputs.scopedImports?.();
      const lifetimes = new Map<string, HeldLifetime | undefined>();
      for (const held of this.resourceNodes()) {
        const found = domains.domainsOf(held.id);
        if (found.length === 0) continue;
        const readings: HeldAt[] = [];
        for (const domain of found) {
          for (const byAlias of index?.values() ?? []) {
            for (const entry of byAlias.get(domain.alias) ?? []) {
              if (entry.place.holder !== domain.holders[domain.holders.length - 1] || entry.place.field !== domain.field) continue;
              const source = (entry.member.metadata as { resolvedSource?: unknown } | undefined)?.resolvedSource;
              if (domain.source !== undefined && source !== domain.source) continue;
              readings.push({ condition: entry.holding.condition, holdings: [entry.holding] });
            }
          }
        }
        lifetimes.set(held.id, { domain: found[0]!, readings: readings.length > 0 ? readings : [{ condition: TRUE, holdings: [] }] });
      }
      this.lifetimes = lifetimes;
    }
    return this.lifetimes.get(id);
  }

  /** The module-scope resource nodes, in the order a run's graph lists them. */
  resourceNodes(): HeldGraphNode[] {
    return [...this.nodeOrders.keys()]
      .sort((a, b) => compareRanks(this.nodeOrders.get(a)!, this.nodeOrders.get(b)!))
      .map((id) => this.byId.get(id)!);
  }

  /** Every reading of node `id` — one per view holding it at home. */
  readingsOf(id: string): readonly HeldGraphNode[] {
    return this.readingIndex.get(id) ?? [];
  }

  /** The step nodes a resource declares, in lexical order. */
  stepsOf(owner: string): readonly HeldGraphNode[] {
    return this.stepIndex.get(owner) ?? [];
  }

  /** The edges leaving node `from` — a resource or a step — in the order a run adds them. */
  edgesFrom(from: string): readonly HeldGraphEdge[] {
    return this.byFrom.get(from) ?? [];
  }

  /** Every edge some outcome of which reaches `id`, in the order a run's graph
   *  lists the edges reaching a node. */
  edgesTo(id: string): readonly HeldGraphEdge[] {
    if (!this.incomingIndex) {
      const index = new Map<string, HeldGraphEdge[]>();
      for (const edge of this.edges) {
        for (const to of new Set(this.outcomes(edge).map((o) => o.to))) {
          if (to === undefined) continue;
          const list = index.get(to) ?? [];
          list.push(edge);
          index.set(to, list);
        }
      }
      for (const list of index.values()) list.sort((a, b) => compareRanks(this.runKey(a), this.runKey(b)));
      this.incomingIndex = index;
    }
    return this.incomingIndex.get(id) ?? [];
  }

  /** Every edge, in the order a run's graph lists its edges. */
  edgesInRunOrder(): readonly HeldGraphEdge[] {
    return (this.runOrder ??= [...this.edges].sort((a, b) => compareRanks(this.runKey(a), this.runKey(b))));
  }

  private runOrder: HeldGraphEdge[] | undefined;

  /** Where an edge stands in a run's graph's edge list: every step edge, then
   *  per declaration its scope members' edges — each member's references, its
   *  steps', then its own members' — and its references, then every module
   *  call, then every co-referrer edge, in the order of the edge calling it. */
  private runKey(edge: HeldGraphEdge): readonly number[] {
    const known = this.runKeys.get(edge);
    if (known) return known;
    let key: number[];
    const request = edge.target;
    const category = edge.rank[1] ?? 0;
    if (request.form === "coReferrer") {
      key = [3, ...this.runKey(request.via), edge.rank[edge.rank.length - 1] ?? 0];
    } else {
      const owner = this.byId.get(edge.owner);
      const members: HeldGraphNode[] = [];
      let top = owner;
      while (top?.site && top.owner !== undefined) {
        members.unshift(top);
        top = this.byId.get(top.owner);
      }
      const order = (top && this.nodeOrders.get(top.id)) ?? [];
      if (members.length > 0) {
        const member = members[members.length - 1]!;
        key = [1, ...order, 0, ...this.placeOf(member), -1, category === STEP_EDGES ? 1 : 0, ...edge.rank];
      } else if (category === STEP_EDGES) key = [0, ...order, ...edge.rank];
      else if (category === MODULE_CALLS) key = [2, ...order, ...edge.rank];
      else key = [1, ...order, 1, ...edge.rank];
    }
    this.runKeys.set(edge, key);
    return key;
  }

  /** How the graph holds under conditions over every configuration. */
  conditionWorld(): GraphWorld<Condition> {
    const { space } = this.union;
    return {
      logic: {
        TRUE,
        FALSE,
        and: (a, b) => space.and(a, b),
        or: (a, b) => space.or(a, b),
        not: (a) => space.not(a),
        isFalse: (a) => a === FALSE,
      },
      at: (element) => this.conditionOf(element),
      targets: (edge) => this.targets(edge),
      incoming: (id) =>
        this.edgesTo(id).flatMap((edge) => {
          let held = FALSE as Condition;
          for (const target of this.targets(edge)) if (target.to === id) held = space.or(held, target.held);
          return held === FALSE ? [] : [{ edge, held }];
        }),
    };
  }

  /** How the graph holds at `witness`, a branch no configuration takes forced there. */
  witnessWorld(witness: World): GraphWorld<boolean> {
    return {
      logic: {
        TRUE: true,
        FALSE: false,
        and: (a, b) => a && b,
        or: (a, b) => a || b,
        not: (a) => !a,
        isFalse: (a) => !a,
      },
      at: (element) => this.holdsAt(element, witness),
      targets: (edge) => {
        const target = this.targetAt(edge, witness);
        return target ? [target] : [];
      },
      incoming: (id) =>
        this.edgesTo(id).flatMap((edge) => (this.targetAt(edge, witness)?.to === id ? [{ edge, held: true }] : [])),
    };
  }

  get space(): ConditionSpace {
    return this.union.space;
  }

  node(id: string): HeldGraphNode | undefined {
    return this.byId.get(id);
  }

  /** The edges a resource declares — its own and its steps' — in the order a
   *  run adds them. */
  edgesOf(owner: string): readonly HeldGraphEdge[] {
    return this.fromIndex.get(owner) ?? [];
  }

  /** Where the member `member` of the object `node` stands at is written: one
   *  holding list per way it is there — none where it never is, an empty one
   *  where it is wherever the node is. */
  memberHoldings(held: HeldGraphNode, member: string): Holding[][] {
    const taken = this.takenOf(held);
    let value: unknown = held.declaration.manifest;
    for (const key of [...held.keys, member]) {
      while (isAlternatives(value)) value = value.options[taken.get(value) ?? 0]?.value;
      if (value === null || typeof value !== "object") return [];
      value = (value as Record<string | number, unknown>)[key];
    }
    if (value === undefined) return [];
    if (!isAlternatives(value)) return [[]];
    return value.options.filter((option) => option.present).map((option) => [holdingOf(option)]);
  }

  /** A resource node as a run's graph holds it where `decide` decides its
   *  choices: its kind, its name — an extracted one's as that run's extraction
   *  gives it — and its manifest. */
  identityBy(id: string, decide: ChoiceDecider): { kind: string; name: string; manifest: ResourceManifest } {
    const held = this.byId.get(id)!;
    const manifest = this.manifestOf(id);
    if (held.extracted) return { kind: manifest.kind as string, name: this.extractedNameBy(held, decide), manifest };
    if (held.keys.length > 0) {
      const node = held.node as ResourceGraphNode;
      return { kind: node.kind, name: node.name, manifest };
    }
    return { kind: manifest.kind as string, name: manifest.metadata?.name as string, manifest };
  }

  /** A resource node's manifest, a scope member's stamped with its holder's
   *  module — whichever way its choices are decided. */
  manifestOf(id: string): ResourceManifest {
    const held = this.byId.get(id)!;
    if (held.keys.length === 0) return held.declaration.manifest;
    const node = held.node as ResourceGraphNode;
    if (held.extracted) return node.manifest;
    // A scope member is its holder module's declaration.
    const module = (held.declaration.manifest.metadata as { module?: string } | undefined)?.module;
    const own = (node.manifest.metadata as { module?: string } | undefined)?.module;
    return own !== undefined || module === undefined
      ? node.manifest
      : ({ ...node.manifest, metadata: { ...node.manifest.metadata, module } } as ResourceManifest);
  }

  /** The projected path of the place at `keys` of node `id`'s declaration,
   *  relative to the node, where `decide` decides the choices on the way. */
  relativePathBy(id: string, keys: Keys, decide: ChoiceDecider): string {
    const held = this.byId.get(id)!;
    const at = placeByUnionKeysBy(this.union, held.declaration, keys, decide).at;
    const own = held.keys.length === 0 ? [] : placeByUnionKeysBy(this.union, held.declaration, held.keys, decide).at;
    return pathText(at.slice(own.length));
  }

  /** Where a run reports a finding at the projected `path` of resource node
   *  `id`, where `decide` decides the choices on the way: a declaration of the
   *  union at its own, anything written inside one — extracted, or a scope
   *  member — at its place in that declaration. */
  reportedBy(id: string, path: string, decide: ChoiceDecider): { resource: { kind: string; name: string }; filePath: string | undefined; path: string } {
    const held = this.byId.get(id)!;
    const root = held.declaration.manifest;
    const prefix = held.keys.length === 0 ? "" : pathText(placeByUnionKeysBy(this.union, held.declaration, held.keys, decide).at);
    return {
      resource: { kind: root.kind as string, name: root.metadata?.name as string },
      filePath: (root.metadata as { source?: string } | undefined)?.source,
      path: joinConcretePath(prefix, path),
    };
  }

  /** The name a run's extraction gives an inline declaration where `decide`
   *  decides its declaration's choices. */
  private extractedNameBy(held: HeldGraphNode, decide: ChoiceDecider): string {
    const { declaration } = held;
    const projected = this.union.projectBy(declaration.manifest, decide).value as ResourceManifest;
    const { defs, aliases, aliasesByModule, varying } = this.scope;
    const extract = () => normalizeInlineResources([projected], defs, aliases, aliasesByModule);
    // A slot a varying named shape declares is one where `decide` holds it.
    const normalized = varying ? defs.withDecidedReach(varying, (condition) => decide.taken({ condition, path: [] }), extract) : extract();
    const byName = new Map(normalized.map((m) => [m.metadata?.name as string, m]));
    const placeOf = (m: ResourceManifest): Keys | undefined => {
      if (m === normalized[0]) return [];
      const origin = readOrigin(m);
      const parent = origin ? byName.get(origin.parentName) : undefined;
      const at = parent && parent !== m ? placeOf(parent) : undefined;
      return at && origin ? [...at, ...(origin.keysFromParent ?? parseKeys(origin.pathFromParent))] : undefined;
    };
    const at = pathText(placeByUnionKeysBy(this.union, declaration, held.keys, decide).at);
    let name: string | undefined;
    for (const m of normalized) {
      const place = placeOf(m);
      if (place && place.length > 0 && pathText(place) === at) name = m.metadata?.name as string;
    }
    return name ?? ((held.node as ResourceGraphNode).manifest.metadata?.name as string);
  }

  /** Where `element` holds, as a condition over every configuration. */
  conditionOf(element: Held): Condition {
    return this.heldOf(element).condition;
  }

  /** The holdings whose conjunction is where `element` holds. */
  holdingsOf(element: Held): readonly Holding[] {
    return this.heldOf(element).holdings;
  }

  /** Where `element` holds: its overlay entry, what a plain {@link HeldAt}
   *  says, or else its declaration's holding. */
  private heldOf(element: Held): HeldAt {
    const facts = this.overlay.get(element);
    if (facts) return facts;
    if ("condition" in element) return element;
    return this.declarationHeld(element.declaration);
  }

  private declarationHeld(declaration: ConditionedDeclaration): HeldAt {
    let held = this.declared.get(declaration);
    if (!held) {
      held = { condition: declaration.condition, holdings: [{ condition: declaration.condition, path: declaration.path }] };
      this.declared.set(declaration, held);
    }
    return held;
  }

  /** The options the view reading `node` takes. */
  takenOf(node: HeldGraphNode): ReadonlyMap<Alternatives, number> {
    return this.overlay.get(node)?.taken ?? NO_OPTIONS;
  }

  /** Where `node`'s keys stand in document order. */
  placeOf(node: HeldGraphNode): readonly number[] {
    return this.overlay.get(node)?.place ?? documentOrder(node.declaration.manifest, node.keys, NO_OPTIONS);
  }

  /** Whether the place at `keys` of the declaration is `view`'s own. */
  homeOf(view: HeldView, keys: Keys): boolean {
    const home = this.overlay.get(view)?.home;
    return home ? home(keys) : writtenAt(view.declaration.manifest, keys);
  }

  /** Where the place at `keys` stands in document order, as an edge's rank orders. */
  orderOf(view: HeldView, keys: Keys): number[] {
    const orderOf = this.overlay.get(view)?.orderOf;
    return orderOf ? orderOf(keys) : documentOrder(view.declaration.manifest, keys, NO_OPTIONS);
  }

  /** Where the place at `keys`, one of `view`'s own, holds. */
  heldAtOf(view: HeldView, keys: Keys): HeldAt {
    const heldAt = this.overlay.get(view)?.heldAt;
    return heldAt ? heldAt(keys) : this.declarationHeld(view.declaration);
  }

  /** Whether `element` is in the graph at `witness`. */
  holdsAt(element: Held, witness: World): boolean {
    return this.holdingsOf(element).every((h) => takenAt(this.union.space, h.condition, h.path, witness.assignment, witness.forcing));
  }

  /** What `edge` reaches, each outcome with where it holds, the edge's own
   *  condition included. */
  targets(edge: HeldGraphEdge): HeldTarget<Condition>[] {
    const { space } = this.union;
    const held = this.conditionOf(edge);
    return this.outcomes(edge)
      .map(({ to, scoped, condition }) => ({ to, scoped, held: space.and(held, condition) }))
      .filter((t) => t.held !== FALSE);
  }

  /** What `edge` reaches at `witness`, where it holds there. */
  targetAt(edge: HeldGraphEdge, witness: World): HeldTarget<boolean> | undefined {
    const target = this.rawTargetAt(edge, witness);
    return target && { ...target, to: this.ownerOf(target.to) };
  }

  private rawTargetAt(edge: HeldGraphEdge, witness: World): HeldTarget<boolean> | undefined {
    if (!this.holdsAt(edge, witness)) return undefined;
    const request = edge.target;
    if (request.form === "none") return { to: undefined, scoped: false, held: true };
    if (request.form === "extracted" || request.form === "entry") return { to: request.id, scoped: false, held: true };
    if (request.form === "coReferrer") {
      const reaches = (held: HeldGraphEdge) => this.targetAt(held, witness)?.to === request.target;
      return reaches(request.via) && reaches(request.referrer) ? { to: request.id, scoped: false, held: true } : undefined;
    }
    if (request.form === "name") {
      const found = this.names.locateAt(request.population, request.name, request.module, request.within, witness);
      if (!this.ownInstanceRead(request, found)) return { ...reachedBy(found), held: true };
      const instance = this.names.inModuleAt(request.population, request.name, request.module, request.importPath, witness);
      return { ...reachedBy(instance.outcome.status === "resolved" ? instance : found), held: true };
    }
    if (request.form === "bound") {
      if (request.within) {
        return { ...reachedBy(this.names.locateAt("declaredNodes", request.name, request.module, request.within, witness)), held: true };
      }
      const several = request.importPath !== undefined && this.names.severalInAt("declaredNodes", request.name, request.module, witness);
      const outcome = this.names.inModuleAt(
        "declaredNodes",
        request.name,
        request.module,
        several ? request.importPath : undefined,
        witness,
      );
      return { ...reachedBy(outcome), held: true };
    }
    if (request.form === "alias") {
      const several = this.names.severalInAt("declaredNodes", request.name, request.module, witness);
      const outcome = this.names.inModuleAt(
        "declaredNodes",
        request.name,
        request.module,
        several ? request.importPath : undefined,
        witness,
      );
      return { ...reachedBy(outcome), held: true };
    }
    const outcome = this.names.inModuleAt("declaredNodes", request.name, request.module, undefined, witness);
    return { ...reachedBy(outcome), held: true };
  }

  /** Whether a bare name found module-level in its own module is read again
   *  in the writer's own instance, as a run's graph reads one written in a
   *  copy of a library imported several times — falling back to what was
   *  found where that instance declares none. */
  private ownInstanceRead(
    request: Extract<TargetRequest, { form: "name" }>,
    found: ConditionedOutcome,
  ): request is typeof request & { importPath: readonly string[] } {
    const resolved = found.outcome;
    return (
      request.importPath !== undefined &&
      resolved.status === "resolved" &&
      !resolved.address.scope &&
      (resolved.declaration.metadata as { module?: string } | undefined)?.module === request.module
    );
  }

  private outcomes(edge: HeldGraphEdge): { to: string | undefined; scoped: boolean; condition: Condition }[] {
    return this.rawOutcomes(edge).map((outcome) => ({ ...outcome, to: this.ownerOf(outcome.to) }));
  }

  /** The node `to` stands for: a re-exported copy's owner, or `to` itself. */
  private ownerOf(to: string | undefined): string | undefined {
    return to === undefined ? undefined : (this.owners.get(to) ?? to);
  }

  private rawOutcomes(edge: HeldGraphEdge): { to: string | undefined; scoped: boolean; condition: Condition }[] {
    const request = edge.target;
    if (request.form === "none") return [{ to: undefined, scoped: false, condition: TRUE }];
    if (request.form === "extracted" || request.form === "entry") return [{ to: request.id, scoped: false, condition: TRUE }];
    if (request.form === "coReferrer") {
      const { space } = this.union;
      const reaching = (held: HeldGraphEdge, own: boolean): Condition => {
        let condition = FALSE as Condition;
        for (const outcome of this.outcomes(held)) {
          if (outcome.to === request.target) condition = space.or(condition, outcome.condition);
        }
        return own ? condition : space.and(this.conditionOf(held), condition);
      };
      const condition = space.and(reaching(request.via, true), reaching(request.referrer, false));
      return condition === FALSE ? [] : [{ to: request.id, scoped: false, condition }];
    }
    if (request.form === "name") {
      const { space } = this.union;
      return this.names.locate(request.population, request.name, request.module, request.within).flatMap((found) => {
        if (!this.ownInstanceRead(request, found)) return [{ ...reachedBy(found), condition: found.condition }];
        return this.names
          .inModule(request.population, request.name, request.module, request.importPath)
          .map((instance) => ({
            ...reachedBy(instance.outcome.status === "resolved" ? instance : found),
            condition: space.and(found.condition, instance.condition),
          }))
          .filter((t) => t.condition !== FALSE);
      });
    }
    if (request.form === "bound") {
      const { space } = this.union;
      if (request.within) {
        return this.names
          .locate("declaredNodes", request.name, request.module, request.within)
          .map((o) => ({ ...reachedBy(o), condition: o.condition }));
      }
      if (!request.importPath) {
        return this.names
          .inModule("declaredNodes", request.name, request.module)
          .map((o) => ({ ...reachedBy(o), condition: o.condition }));
      }
      const several = this.names.severalIn("declaredNodes", request.name, request.module);
      return [
        ...this.names
          .inModule("declaredNodes", request.name, request.module, request.importPath)
          .map((o) => ({ ...reachedBy(o), condition: space.and(o.condition, several) })),
        ...this.names
          .inModule("declaredNodes", request.name, request.module)
          .map((o) => ({ ...reachedBy(o), condition: space.and(o.condition, space.not(several)) })),
      ].filter((t) => t.condition !== FALSE);
    }
    if (request.form === "alias") {
      // The alias names the module: its one declaration of the name, or the
      // importing instance's where it declares several.
      const { space } = this.union;
      const several = this.names.severalIn("declaredNodes", request.name, request.module);
      return [
        ...this.names
          .inModule("declaredNodes", request.name, request.module, request.importPath)
          .map((o) => ({ ...reachedBy(o), condition: space.and(o.condition, several) })),
        ...this.names
          .inModule("declaredNodes", request.name, request.module)
          .map((o) => ({ ...reachedBy(o), condition: space.and(o.condition, space.not(several)) })),
      ].filter((t) => t.condition !== FALSE);
    }
    return this.names
      .inModule("declaredNodes", request.name, request.module)
      .map((outcome) => ({ ...reachedBy(outcome), condition: outcome.condition }));
  }
}

/** A view's scope-field options beside a chain. */
interface ViewContext {
  readonly taken: Taken[];
  readonly holdings: Holding[];
  readonly condition: Condition;
}

/** One view of a declaration's plan. */
interface ViewPlan {
  readonly chain: Chain;
  readonly context: ViewContext;
  /** The view the declaration's own node is read off. */
  readonly first: boolean;
}

/** A view normalized, and the nodes and edges its own graph holds, each edge
 *  at the place that build adds it. */
interface BuiltView {
  /** The view as read: the declaration with its options taken. */
  readonly view: ResourceManifest;
  readonly normalized: ResourceManifest[];
  readonly graph: {
    readonly nodes: ReadonlyMap<string, CallGraphNode>;
    readonly edges: readonly CallGraphEdge[];
    readonly positions: readonly number[];
  };
}

/** The phase of a graph build adding `edge`: a module-level declaration's
 *  steps (1), the declarations' own sites and their scopes (2), module calls
 *  (3). */
function edgePhase(nodes: ReadonlyMap<string, CallGraphNode>, edge: CallGraphEdge): 1 | 2 | 3 {
  if (edge.moduleCall) return 3;
  const from = nodes.get(edge.from);
  if (from?.type !== "step") return 2;
  const owner = nodes.get(from.owner);
  return owner?.type === "resource" && !owner.scoped ? 1 : 2;
}

/** The node an outcome names, and whether it is a scope member. */
export function reachedBy(outcome: ConditionedOutcome): { to: string | undefined; scoped: boolean } {
  const resolved = outcome.outcome;
  if (resolved.status !== "resolved") return { to: undefined, scoped: false };
  const declaration = resolved.declaration as ResourceManifest;
  const scope = resolved.address.scope;
  if (scope) {
    return { to: scopedMemberId(scope, declaration.kind as string, declaration.metadata?.name as string), scoped: true };
  }
  return { to: nodeIdFor(declaration), scoped: false };
}

export function compareRanks(a: readonly number[], b: readonly number[]): number {
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const x = a[i] ?? -1;
    const y = b[i] ?? -1;
    if (x !== y) return x - y;
  }
  return 0;
}

/** The documents a module call's receivers are read off: each module
 *  document's identity and imports, and each import's alias. */
function namingDocuments(union: ConditionedExpansion): ResourceManifest[] {
  const out: ResourceManifest[] = [];
  for (const { manifest: m } of union.declarations) {
    if (isModuleKind(m.kind as string)) {
      out.push({ kind: m.kind, metadata: m.metadata, ...(m as { imports?: unknown }).imports !== undefined ? { imports: (m as { imports?: unknown }).imports } : {} } as ResourceManifest);
    } else if (m.kind === "Telo.Import") {
      out.push({ kind: m.kind, metadata: m.metadata } as ResourceManifest);
    }
  }
  return out;
}

/**
 * The call graph of every configuration of `union`: one plain graph of the
 * declarations holding no choice and no cut point, read as written, beside
 * every other declaration and the forward views, each read per chain of its
 * options — only their elements entering the condition overlay.
 */
export function conditionedCallGraph(inputs: ConditionedCallGraphInputs): ConditionedCallGraph {
  const { union, names, defs, aliases, aliasesByModule, scopeFieldsOf, withShapes, varying } = inputs;
  const { space } = union;
  const naming = namingDocuments(union);
  const nodes: HeldGraphNode[] = [];
  const edges: HeldGraphEdge[] = [];
  const views: HeldView[] = [];
  const overlay: ConditionOverlay = new Map();
  /** Each concrete path's keys, parsed once. */
  const parsed = new Map<string, Keys>();
  const keysAt = (path: string): Keys => {
    let keys = parsed.get(path);
    if (!keys) parsed.set(path, (keys = parseKeys(path)));
    return keys;
  };
  /** `keys` beneath the place at `at`. */
  const beneath = (at: Keys, keys: Keys): Keys => (at.length === 0 ? keys : keys.length === 0 ? at : [...at, ...keys]);
  /** `element`, of a declaration holding a choice or a cut point, held as `facts` say. */
  const hold = <T extends object>(element: T, facts: HeldFacts, declaration: ConditionedDeclaration): T => {
    overlay.set(element, facts);
    reportKeyCost({ kind: "graph-record", declaration });
    return element;
  };
  /** Per owner, the order each view's graph adds the owner's edges in. */
  const sequences = new Map<string, string[][]>();
  /** Where a reference site's slot stands among its kind's, the order the
   *  reach enumerates sites in. */
  const patternRanks = new Map<object, Map<string, number>>();
  const patternRank = (manifest: ResourceManifest, edge: CallGraphEdge): number => {
    if (!edge.slotKeys || edge.moduleCall) return 0;
    const declared = defs.declaredReachOf(manifest as { kind: string; metadata?: { module?: unknown } }, aliases, aliasesByModule);
    if (!declared) return 0;
    let ranks = patternRanks.get(declared);
    if (!ranks) {
      ranks = new Map(declared.references.map((reference, i) => [patternKey(reference.fieldKeys), i] as const));
      patternRanks.set(declared, ranks);
    }
    return ranks.get(patternKey(edge.slotKeys)) ?? ranks.size;
  };
  const viewSet = new Set<ConditionedDeclaration>(union.views);
  const plans = new Map<ConditionedDeclaration, ViewPlan[]>();
  /** The declarations holding no choice: each its own one view. */
  const choiceFree = new Set<ConditionedDeclaration>();
  /** Every inline declaration a declaration of the union extracts, by node id. */
  const extractedIds = new Set<string>();
  let writtenIn: WeakMap<object, { declaration: ConditionedDeclaration; keys: Keys }> | undefined;
  /** The node of the declaration of the union that wrote the object `value`
   *  — a forward view holds what its consumer, or a declaration a crossing
   *  named, wrote — where that declaration extracts it. */
  const writersExtraction = (value: unknown): string | undefined => {
    if (!writtenIn) {
      writtenIn = new WeakMap();
      for (const declaration of union.declarations) {
        const visit = (node: unknown, keys: Keys): void => {
          if (isAlternatives(node)) {
            for (const option of node.options) if (option.present) visit(option.value, keys);
            return;
          }
          if (node === null || typeof node !== "object" || isTaggedSentinel(node) || isCompiledValue(node)) return;
          if (writtenIn!.has(node)) return;
          writtenIn!.set(node, { declaration, keys });
          if (Array.isArray(node)) node.forEach((item, i) => visit(item, [...keys, i]));
          else for (const [key, member] of Object.entries(node)) visit(member, [...keys, key]);
        };
        visit(declaration.manifest, []);
      }
    }
    const written = value !== null && typeof value === "object" ? writtenIn.get(value) : undefined;
    if (!written || written.keys.length === 0) return undefined;
    const id = `${nodeIdFor(written.declaration.manifest)}#inline#${JSON.stringify(written.keys)}`;
    return extractedIds.has(id) ? id : undefined;
  };
  // A view is read after every declaration, so what each extracts is known.
  const declarations = [...union.declarations, ...union.views] as ConditionedDeclaration[];
  const isRead = (declaration: ConditionedDeclaration): boolean => {
    const root = declaration.manifest;
    // An import is no node, and what it supplies is read off its views.
    return !!root.metadata?.name && !!root.kind && (root.kind === "Telo.Import" || !isKindDocumentOrImport(root));
  };
  const read = declarations.filter(isRead);
  /** The imports holding no choice: each read as its one view. */
  const plainImports = new Set<ConditionedDeclaration>();
  // A declaration holding no choice and no cut point is read as written, in
  // one build with every other such declaration.
  const plain = plainBuild(plainCandidates());
  // Where nothing varies, the views' graphs are built as the plain driver
  // builds its one: a build per layer of views, never one per view.
  const built =
    !space.varies && !varying ? builtViews(read.filter((d) => d.manifest.kind !== "Telo.Import" && !plain?.reads.has(d) && !plainImports.has(d))) : undefined;
  for (const declaration of read) {
    const reading = plain?.reads.get(declaration);
    if (reading) readPlain(declaration, reading, plain!.graph);
    else if (plainImports.has(declaration)) {
      views.push({ declaration, manifests: [{ manifest: declaration.manifest, id: nodeIdFor(declaration.manifest), keys: NO_KEYS }] });
    } else readDeclaration(declaration);
  }
  const scope = { defs, aliases, aliasesByModule, ...(varying ? { varying } : {}) };
  const ranked = ordered(edges, sequences, overlay);
  const lifetimes: LifetimeInputs = { libraries: inputs.libraries, scopedImports: inputs.scopedImports };
  const graph = new ConditionedCallGraph(union, names, scope, nodes, ranked, views, overlay, lifetimes);
  const coReferrers = coReferrerEdges(graph, scope, overlay);
  if (coReferrers.length === 0) return graph;
  return new ConditionedCallGraph(union, names, scope, nodes, [...ranked, ...coReferrers], views, overlay, lifetimes);

  /** The declarations that may be read as written: of the union — never a
   *  forward view — holding no choice and, where named shapes vary, no cut
   *  point its normalization writes, named like no declaration read per chain
   *  of its options. An import among them is read as its one view. */
  function plainCandidates(): ConditionedDeclaration[] {
    const out: ConditionedDeclaration[] = [];
    const others = new Set<unknown>();
    for (const declaration of read) {
      const root = declaration.manifest;
      const candidate =
        !viewSet.has(declaration) &&
        !writesChoice(root) &&
        (root.kind === "Telo.Import" || !varying || (inputs.holdsCutPoint !== undefined && !inputs.holdsCutPoint(declaration)));
      if (!candidate) {
        if (root.kind !== "Telo.Import") others.add(root.metadata?.name);
      } else if (root.kind === "Telo.Import") plainImports.add(declaration);
      else out.push(declaration);
    }
    // One build holds one node per identity: a name shared with one read
    // otherwise is read that way too.
    return others.size === 0 ? out : out.filter((declaration) => !others.has(declaration.manifest.metadata?.name));
  }

  /**
   * `candidates` normalized and built in one graph, as the plain driver builds
   * its one — each read off the build as its own would hold it: an edge
   * reaching another candidate left unresolved, as that build leaves it. A
   * candidate declaring a name another, or a naming document, declares, and
   * one meeting a reference site the varying named shapes read differently,
   * is read per chain of its options instead.
   */
  function plainBuild(candidates: readonly ConditionedDeclaration[]): PlainBuild | undefined {
    if (candidates.length === 0) return undefined;
    // A candidate module document stands for its own naming document.
    const ownMetadata = new Set<unknown>();
    for (const declaration of candidates) if (isModuleKind(declaration.manifest.kind as string)) ownMetadata.add(declaration.manifest.metadata);
    const namingHere = ownMetadata.size === 0 ? naming : naming.filter((doc) => !ownMetadata.has(doc.metadata));
    const own = new Map<ResourceManifest, number>();
    /** The candidates a reference site the varying named shapes read differently cuts. */
    const cut = new Set<number>();
    const sidesOf = new WeakMap<object, SlotSide[]>();
    const decision: ReachDecision<Condition> = (condition, site, resource) => {
      if (condition === TRUE) return true;
      const at = own.get(resource);
      if (at === undefined) return true;
      let sides = sidesOf.get(site);
      if (!sides) sidesOf.set(site, (sides = slotSides(site, space)));
      if (sides.length > 1) cut.add(at);
      return true;
    };
    const shared = new Set<number>();
    const claimed = new Map<string, number>();
    const claim = (name: string, at: number): void => {
      const other = claimed.get(name);
      if (other === undefined) claimed.set(name, at);
      else if (other !== at) {
        shared.add(at);
        if (other >= 0) shared.add(other);
      }
    };
    const { normalized, graph } = withShapes(() => {
      const decided = <T>(body: () => T): T => (varying ? defs.withDecidedReach(varying, decision, body) : body());
      const normalized = decided(() => normalizeEachInlineResource(candidates.map((d) => d.manifest), defs, aliases, aliasesByModule));
      for (const doc of namingHere) if (isGraphDeclaration(doc)) claimed.set(String(doc.metadata?.name), -1);
      normalized.forEach((manifests, i) => {
        for (const m of manifests) if (isGraphDeclaration(m)) claim(String(m.metadata?.name), i);
      });
      normalized.forEach((manifests, i) => {
        if (!shared.has(i)) for (const m of manifests) own.set(m, i);
      });
      const graph = decided(() =>
        buildCallGraph([...normalized.filter((_, i) => !shared.has(i)).flat(), ...namingHere], defs, { aliases, aliasesByModule, coReferrers: false }),
      );
      return { normalized, graph };
    });
    reportKeyCost({ kind: "graph-build", views: candidates.length - shared.size });
    const within = new Map<CallGraphNode, number | undefined>();
    const candidateOf = (node: CallGraphNode): number | undefined => {
      const owner = node.type === "step" ? node.owner : node.scoped ? node.scopeOwner : undefined;
      if (owner === undefined) return node.type === "resource" ? own.get(node.manifest) : undefined;
      if (within.has(node)) return within.get(node);
      const holder = graph.nodes.get(owner);
      const found = holder ? candidateOf(holder) : undefined;
      within.set(node, found);
      return found;
    };
    const grouped = candidates.map((_, i): { normalized: ResourceManifest[]; nodes: CallGraphNode[]; edges: CallGraphEdge[] } => ({
      normalized: normalized[i]!,
      nodes: NO_NODES,
      edges: NO_EDGES,
    }));
    for (const node of graph.nodes.values()) {
      const i = candidateOf(node);
      if (i === undefined) continue;
      const group = grouped[i]!;
      if (group.nodes === NO_NODES) group.nodes = [node];
      else group.nodes.push(node);
      if (node.type === "resource" && node.scoped) claim(node.name, i);
    }
    for (const edge of graph.edges) {
      const from = graph.nodes.get(edge.from);
      const i = from ? candidateOf(from) : undefined;
      if (i === undefined || shared.has(i)) continue;
      // A target another candidate declares is none its own build holds.
      const target = edge.to === undefined ? undefined : graph.nodes.get(edge.to);
      const reached = target ? candidateOf(target) : undefined;
      const held = reached !== undefined && reached !== i ? unresolved(edge) : edge;
      const group = grouped[i]!;
      if (group.edges === NO_EDGES) group.edges = [held];
      else group.edges.push(held);
    }
    const reads = new Map<ConditionedDeclaration, PlainReading>();
    candidates.forEach((declaration, i) => {
      if (!shared.has(i) && !cut.has(i)) reads.set(declaration, grouped[i]!);
    });
    return { graph, reads };
  }

  /** One declaration read as written off the plain build: its nodes, its one
   *  view and its edges, none entering the overlay. */
  function readPlain(declaration: ConditionedDeclaration, reading: PlainReading, graph: CallGraph): void {
    const root = declaration.manifest;
    const viewRoot = reading.normalized[0]!;
    // The normalized root is a copy of the declaration: its node's id is the declaration's.
    const first = reading.nodes[0];
    const rootId = first?.type === "resource" && first.manifest === viewRoot ? first.id : nodeIdFor(root);
    if (reading.normalized.length === 1 && reading.nodes.length <= 1) {
      // Nothing drawn out, no step, no scope member: the declaration alone,
      // every edge its own.
      const node = reading.nodes[0];
      const element: HeldGraphNode | undefined =
        node?.type === "resource" && node.manifest === viewRoot ? { id: rootId, node, declaration, keys: NO_KEYS } : undefined;
      if (element) nodes.push(element);
      views.push({ declaration, manifests: [{ manifest: viewRoot, id: rootId, keys: NO_KEYS }] });
      if (element && reading.edges.length > 0) {
        const name = viewRoot.metadata?.name;
        const own = new Map([[node!.id, element]]);
        readPlainEdges(declaration, reading.edges, graph, (from) => (from === node!.id ? element : undefined), (to) => (to === name ? viewRoot : undefined), own);
      }
      return;
    }
    const module = (root.metadata as { module?: string } | undefined)?.module;
    const byName = new Map<string, ResourceManifest>();
    for (const m of reading.normalized) if (typeof m.metadata?.name === "string") byName.set(m.metadata.name, m);
    const placed = new Map<ResourceManifest, Keys>([[viewRoot, NO_KEYS]]);
    const keysOf = (m: ResourceManifest): Keys | undefined => {
      let keys = placed.get(m);
      if (keys) return keys;
      const origin = readOrigin(m);
      const parent = origin ? byName.get(origin.parentName) : undefined;
      const at = parent && parent !== m ? keysOf(parent) : undefined;
      if (!at || !origin) return undefined;
      keys = [...at, ...(origin.keysFromParent ?? parseKeys(origin.pathFromParent))];
      placed.set(m, keys);
      return keys;
    };
    const depthOf = (m: ResourceManifest): number => {
      const origin = readOrigin(m);
      const parent = origin ? byName.get(origin.parentName) : undefined;
      return parent && parent !== m ? 1 + depthOf(parent) : 0;
    };
    const inlineId = (keys: Keys): string => `${rootId}#inline#${JSON.stringify(keys)}`;
    /** The nodes of the declaration by the build's ids, and where each
     *  inline declaration it draws out is written. */
    const unionIdOf = new Map<string, HeldGraphNode>();
    const drawnOut = new Map<ResourceManifest, Keys>();
    for (const node of reading.nodes) {
      if (node.type !== "resource" || node.scoped) continue;
      if (node.manifest === viewRoot) {
        const element: HeldGraphNode = { id: rootId, node, declaration, keys: NO_KEYS };
        unionIdOf.set(node.id, element);
        nodes.push(element);
        continue;
      }
      const keys = keysOf(node.manifest);
      if (!keys) continue;
      const element: HeldGraphNode = { id: inlineId(keys), node, declaration, keys, extracted: true, depth: depthOf(node.manifest) };
      unionIdOf.set(node.id, element);
      drawnOut.set(node.manifest, keys);
      extractedIds.add(element.id);
      if (writtenAt(root, keys)) nodes.push(element);
    }
    const manifests: { manifest: ResourceManifest; id: string; keys: Keys }[] = [];
    for (const manifest of reading.normalized) {
      const keys = keysOf(manifest);
      if (keys) manifests.push({ manifest, id: keys.length === 0 ? rootId : inlineId(keys), keys });
    }
    views.push({ declaration, manifests });
    let objectKeys: Map<object, Keys> | undefined;
    const objectKeysOf = (value: object): Keys | undefined => {
      if (!objectKeys) {
        objectKeys = new Map();
        for (const m of reading.normalized) {
          const at = keysOf(m);
          if (at) indexObjects(objectKeys, m, at);
        }
      }
      return objectKeys.get(value);
    };
    for (const node of reading.nodes) {
      if (node.type !== "resource" || !node.scoped || !node.scopeOwner || !node.scopeSite) continue;
      const owner = graph.nodes.get(node.scopeOwner);
      if (owner?.type !== "resource") continue;
      const drawnAt = drawnOut.get(owner.manifest);
      const holder = addressOf(owner.manifest);
      if (drawnAt && holder) names.declareInline(holder, declaration, drawnAt);
      const keys = objectKeysOf(node.manifest);
      if (!holder || !keys) continue;
      const ownerUnion = unionIdOf.get(owner.id);
      const site: ScopeSite = { holder, field: node.scopeSite };
      const element: HeldGraphNode = {
        id: scopedMemberId(site, node.kind, node.name),
        node,
        declaration,
        keys,
        ...(ownerUnion ? { owner: ownerUnion.id } : {}),
        site,
      };
      unionIdOf.set(node.id, element);
      if (writtenAt(root, keys)) nodes.push(element);
    }
    for (const node of reading.nodes) {
      if (node.type !== "step") continue;
      const owner = unionIdOf.get(node.owner);
      if (!owner) continue;
      const keys = beneath(owner.keys, keysAt(node.path));
      if (!writtenAt(root, keys)) continue;
      nodes.push({ id: `${owner.id}#${node.path}`, node, declaration, keys, owner: owner.id });
    }
    readPlainEdges(
      declaration,
      reading.edges,
      graph,
      (from) => {
        const node = graph.nodes.get(from);
        return unionIdOf.get(node?.type === "step" ? node.owner : from);
      },
      (name) => byName.get(name),
      unionIdOf,
    );
  }

  /** The edges of a declaration read as written, each owner's together in the
   *  order its build adds them, an edge sharing its site with an earlier one
   *  beside it. */
  function readPlainEdges(
    declaration: ConditionedDeclaration,
    read: readonly CallGraphEdge[],
    graph: CallGraph,
    ownerOf: (from: string) => HeldGraphNode | undefined,
    named: (name: string) => ResourceManifest | undefined,
    unionIdOf: ReadonlyMap<string, { id: string }>,
  ): void {
    const root = declaration.manifest;
    const module = (root.metadata as { module?: string } | undefined)?.module;
    const forwarded = isForwardedDeclaration(root);
    type Owned = { readonly owner: string; readonly identities: string[]; readonly edges: HeldGraphEdge[] };
    let first: Owned | undefined;
    let others: Map<string, Owned> | undefined;
    for (let index = 0; index < read.length; index++) {
      const edge = read[index]!;
      const owner = ownerOf(edge.from);
      if (!owner) continue;
      const keys = beneath(owner.keys, keysAt(edge.path));
      if (!writtenAt(root, keys)) continue;
      const fromNode = owner.node.id === edge.from ? owner.node : graph.nodes.get(edge.from);
      const step = fromNode?.type === "step";
      const category = edge.moduleCall ? MODULE_CALLS : step ? STEP_EDGES : REFERENCE_EDGES;
      const identity = edgeIdentity(edge, step, keys);
      let ordinal = 0;
      let owned: Owned | undefined;
      // A declaration's one edge stands alone.
      if (read.length > 1) {
        owned = first?.owner === owner.id ? first : others?.get(owner.id);
        if (!owned) {
          owned = { owner: owner.id, identities: [], edges: [] };
          if (!first) first = owned;
          else (others ??= new Map()).set(owner.id, owned);
        }
        ordinal = owned.identities.indexOf(identity);
        if (ordinal < 0) ordinal = owned.identities.push(identity) - 1;
      }
      const source = (owner.node as ResourceGraphNode).manifest;
      const element: HeldGraphEdge = {
        edge,
        from: step ? `${owner.id}#${(fromNode as StepGraphNode).path}` : owner.id,
        owner: owner.id,
        declaration,
        keys,
        reading: source,
        target: targetRequest(edge, source, module, forwarded, named, unionIdOf, graph.nodes, NO_WRITERS),
        rank: [ordinal, category, index],
        identity,
      };
      if (owned) owned.edges.push(element);
      else edges.push(element);
    }
    if (first) for (const edge of first.edges) edges.push(edge);
    for (const owned of others?.values() ?? []) for (const edge of owned.edges) edges.push(edge);
  }

  /** Each view of `declaration` read, in order: a chain of its options, beside
   *  each way of deciding a choice written at a scope field outside it. */
  function viewPlan(declaration: ConditionedDeclaration): ViewPlan[] {
    let known = plans.get(declaration);
    if (known) return known;
    const root = declaration.manifest;
    const base: Holding = { condition: declaration.condition, path: declaration.path };
    const met = { choice: false };
    const chains = chainsOf(root, space, base, met);
    if (!met.choice) choiceFree.add(declaration);
    // A choice written at a scope field: what its members are is read beside
    // every chain outside it.
    const scopeChoices: Alternatives[] = [];
    for (const field of scopeFieldsOf(root)) {
      const value = (root as Record<string, unknown>)[field];
      if (isAlternatives(value)) scopeChoices.push(value);
    }
    known = [];
    for (const chain of chains) {
      let contexts: ViewContext[] = [{ taken: [], holdings: [], condition: TRUE }];
      const through = scopeChoices.length > 0 ? new Set(chain.taken.map((t) => t.alternatives)) : undefined;
      for (const choice of scopeChoices) {
        if (through!.has(choice)) continue;
        contexts = contexts.flatMap((context) =>
          choice.options.map((option, index) => ({
            taken: [...context.taken, { alternatives: choice, option: index }],
            holdings: [...context.holdings, holdingOf(option)],
            condition: space.and(context.condition, option.condition),
          })),
        );
      }
      contexts.forEach((context, i) => known!.push({ chain, context, first: chain.taken.length === 0 && i === 0 }));
    }
    plans.set(declaration, known);
    return known;
  }

  function readDeclaration(declaration: ConditionedDeclaration): void {
    const rootId = nodeIdFor(declaration.manifest);
    const views = built?.get(declaration);
    viewPlan(declaration).forEach(({ chain, context, first }, i) =>
      readView(declaration, rootId, chain, context, first, undefined, views?.[i]),
    );
  }

  /** The options a view of `root` takes. */
  function takenOf(chain: Chain, context: ViewContext): Map<Alternatives, number> {
    const taken = new Map<Alternatives, number>();
    for (const t of [...chain.taken, ...context.taken]) taken.set(t.alternatives, t.option);
    return taken;
  }

  /**
   * Every view of `declarations` normalized and its graph read off one build
   * per layer — the views at one place of their declarations' plans — each
   * view's nodes and edges as its own build holds them: an edge reaching past
   * the view left unresolved there, and placed where that build adds it. A
   * view sharing a name with another of its layer is built on its own.
   */
  function builtViews(declarations: readonly ConditionedDeclaration[]): Map<ConditionedDeclaration, (BuiltView | undefined)[]> {
    const out = new Map<ConditionedDeclaration, (BuiltView | undefined)[]>();
    const layers: { declaration: ConditionedDeclaration; index: number; read: ResourceManifest }[][] = [];
    const namingMetadata = new Set(naming.map((doc) => doc.metadata));
    for (const declaration of declarations) {
      const root = declaration.manifest;
      // An import builds no graph; a module document's view holds the naming
      // documents less its own.
      if (root.kind === "Telo.Import" || namingMetadata.has(root.metadata)) continue;
      viewPlan(declaration).forEach(({ chain, context }, index) => {
        const read = choiceFree.has(declaration) ? root : (viewOf(root, takenOf(chain, context)) as ResourceManifest);
        (layers[index] ??= []).push({ declaration, index, read });
      });
    }
    if (layers.length === 0) return out;
    const options = { aliases, aliasesByModule, coReferrers: false };
    // What the naming documents add to every view's build, phase by phase.
    const namingEdges = withShapes(() => buildCallGraph(naming, defs, options));
    const namingPhases = [0, 0, 0];
    for (const edge of namingEdges.edges) namingPhases[edgePhase(namingEdges.nodes, edge) - 1]!++;
    for (const layer of layers) {
      withShapes(() => {
        const normalized = normalizeEachInlineResource(layer.map((entry) => entry.read), defs, aliases, aliasesByModule);
        // A view declaring a name another view of the layer, or a naming
        // document, declares is built on its own: one build would resolve a
        // reference to that name otherwise.
        const shared = new Set<number>();
        const names = new Map<string, number>();
        for (const doc of naming) if (isGraphDeclaration(doc)) names.set(String(doc.metadata?.name), -1);
        const claim = (name: string, at: number): void => {
          const other = names.get(name);
          if (other === undefined) names.set(name, at);
          else if (other !== at) {
            shared.add(at);
            if (other >= 0) shared.add(other);
          }
        };
        normalized.forEach((manifests, i) => {
          for (const m of manifests) if (isGraphDeclaration(m)) claim(String(m.metadata?.name), i);
        });
        const own = new Map<ResourceManifest, number>();
        normalized.forEach((manifests, i) => {
          if (!shared.has(i)) for (const m of manifests) own.set(m, i);
        });
        const graph = buildCallGraph([...normalized.filter((_, i) => !shared.has(i)).flat(), ...naming], defs, options);
        reportKeyCost({ kind: "graph-build", views: layer.length - shared.size });
        const views = new Map<CallGraphNode, number | undefined>();
        const viewOfNode = (node: CallGraphNode): number | undefined => {
          if (views.has(node)) return views.get(node);
          let at: number | undefined;
          if (node.type === "step") {
            const owner = graph.nodes.get(node.owner);
            at = owner ? viewOfNode(owner) : undefined;
          } else if (node.scoped && node.scopeOwner !== undefined) {
            const owner = graph.nodes.get(node.scopeOwner);
            at = owner ? viewOfNode(owner) : undefined;
          } else at = own.get(node.manifest);
          views.set(node, at);
          return at;
        };
        const nodesOf = layer.map(() => new Map<string, CallGraphNode>());
        for (const node of graph.nodes.values()) {
          const at = viewOfNode(node);
          if (at === undefined) continue;
          nodesOf[at]!.set(node.id, node);
          if (node.type === "resource" && node.scoped) claim(node.name, at);
        }
        const edgesOf = layer.map(() => ({ edges: [] as CallGraphEdge[], positions: [] as number[] }));
        for (const edge of graph.edges) {
          const from = graph.nodes.get(edge.from);
          const at = from ? viewOfNode(from) : undefined;
          if (at === undefined || shared.has(at)) continue;
          const view = edgesOf[at]!;
          // Placed where the view's own build adds it, after the naming
          // documents' edges of each earlier phase.
          const phase = edgePhase(graph.nodes, edge);
          let position = view.edges.length;
          for (let p = 1; p < phase; p++) position += namingPhases[p - 1]!;
          // A target another view declares is none its own build holds.
          const target = edge.to === undefined ? undefined : graph.nodes.get(edge.to);
          const reached = target ? viewOfNode(target) : undefined;
          view.edges.push(reached !== undefined && reached !== at ? unresolved(edge) : edge);
          view.positions.push(position);
        }
        layer.forEach((entry, i) => {
          const list = out.get(entry.declaration) ?? [];
          list[entry.index] = shared.has(i)
            ? undefined
            : { view: entry.read, normalized: normalized[i]!, graph: { nodes: nodesOf[i]!, edges: edgesOf[i]!.edges, positions: edgesOf[i]!.positions } };
          out.set(entry.declaration, list);
        });
      });
    }
    return out;
  }

  function readView(
    declaration: ConditionedDeclaration,
    rootId: string,
    chain: Chain,
    context: { taken: Taken[]; holdings: Holding[]; condition: Condition },
    /** The view the declaration's own node is read off. */
    first: boolean,
    /** For a view read for the edges a case map's selector decides: the
     *  choice at the selector, whose option it takes — only those edges are
     *  read off it. */
    selector?: Alternatives,
    /** The view normalized and its graph, read off its layer's build. */
    prebuilt?: BuiltView,
  ): void {
    const root = declaration.manifest;
    // Everything a declaration holds is written in its module.
    const module = (root.metadata as { module?: string } | undefined)?.module;
    const taken = new Map<Alternatives, number>();
    for (const t of [...chain.taken, ...context.taken]) taken.set(t.alternatives, t.option);
    const chainChoices = chain.taken.map((t) => t.alternatives);
    const holdings = [...chain.holdings, ...context.holdings];
    const condition = space.and(chain.condition, context.condition);
    reportKeyCost({ kind: "graph-reading", declaration });
    const view = prebuilt?.view ?? ((choiceFree.has(declaration) ? root : viewOf(root, taken)) as ResourceManifest);
    const home = (keys: Keys): boolean => {
      const on = choicesOnTheWay(root, keys, taken);
      return !!on && on.length === chainChoices.length && on.every((choice, i) => choice === chainChoices[i]);
    };
    const orderOf = (keys: Keys) => documentOrder(root, keys, taken);
    if (root.kind === "Telo.Import") {
      views.push(
        hold({ declaration, manifests: [{ manifest: view, id: rootId, keys: [] }] }, { home, orderOf, heldAt: () => ({ condition, holdings }), condition, holdings }, declaration),
      );
      return;
    }
    /** The choices on the way to a case map's selector of the edge at `keys`,
     *  and the first the view takes no option of. */
    const selectorWay = (keys: Keys, pointer: string): { through: Alternatives[]; untaken?: Alternatives } => {
      const through: Alternatives[] = [];
      const last = keys[keys.length - 1];
      if (typeof last !== "string" || !pointer.startsWith("/")) return { through };
      let node: unknown = root;
      for (const key of [...selectorKeysOf(keys, pointer), undefined]) {
        while (isAlternatives(node)) {
          const index = taken.get(node);
          if (index === undefined) return { through, untaken: node };
          through.push(node);
          node = node.options[index]!.present ? node.options[index]!.value : undefined;
        }
        if (key === undefined || node === null || typeof node !== "object") break;
        node = (node as Record<string | number, unknown>)[Array.isArray(node) ? Number(key) : key];
      }
      return { through };
    };
    /** A choice at a selector some edge's use is decided by, read once per
     *  option beside this view. */
    const split = new Set<Alternatives>();
    // A reference site varying named shapes read differently is a cut point:
    // the view is read once with every cut point on its first side, then once
    // per other side of each — the cut points enclosing it on the sides that
    // reach it, every other one on its first — each place holding on its side.
    const readings: SlotReading[] = [{ chain: [] }];
    const known = new Set<string>(["[]"]);
    for (let r = 0; r < readings.length; r++) readSide(readings[r]!, r === 0);
    function readSide(reading: SlotReading, firstReading: boolean): void {
    // Another side of a cut point holds only the places beneath it: it reads
    // the way there and what the cut point holds.
    const cut = reading.chain[reading.chain.length - 1]?.slot;
    const read = cut ? (wayTo(view, cut.keys) as ResourceManifest) : view;
    if (observingKeyCosts()) reportKeyCost({ kind: "graph-side", declaration, nodes: countNodes(read) });
    const met = new Map<string, MetSlot>();
    const readGraph = () => {
      const normalized = normalizeInlineResources([read], defs, aliases, aliasesByModule);
      const graph = buildCallGraph([...normalized, ...naming.filter((doc) => doc.metadata !== root.metadata)], defs, {
        aliases,
        aliasesByModule,
        coReferrers: false,
      });
      reportKeyCost({ kind: "graph-build", views: 1 });
      return { normalized, graph };
    };
    const { normalized, graph } =
      prebuilt && firstReading
        ? prebuilt
        : withShapes(() =>
            varying ? defs.withDecidedReach(varying, slotDecision(reading, met, space, read), readGraph) : readGraph(),
          );
    const positions = prebuilt && firstReading ? prebuilt.graph.positions : undefined;
    // Each slot this side met beneath the cut point it reads another side of
    // has sides of its own; one outside it is read off the reading enclosing
    // it, whose places this one does not hold.
    const enclosing = reading.chain[reading.chain.length - 1]?.slot;
    for (const slot of met.values()) {
      if (reading.chain.some((each) => each.slot.id === slot.id)) continue;
      if (enclosing && !isAtOrAbove(enclosing.keys, slot.keys)) continue;
      for (let side = 1; side < slot.sides.length; side++) {
        const chain = [...reading.chain, { slot, side }];
        const id = JSON.stringify(chain.map((each) => [each.slot.id, each.side]));
        if (known.has(id)) continue;
        known.add(id);
        readings.push({ chain });
      }
    }
    const inner = reading.chain[reading.chain.length - 1]?.slot;
    /** Where the place at `keys` holds on this side: inside the innermost
     *  cut point it takes another side of, each cut point on its way on the
     *  side this reading takes. */
    const sideOf = (keys: Keys): Condition | undefined => {
      if (inner && !isAtOrAbove(inner.keys, keys)) return undefined;
      let held = TRUE;
      const sideAt = (slot: MetSlot) => slot.sides[reading.chain.find((each) => each.slot.id === slot.id)?.side ?? 0]!.condition;
      for (const slot of met.values()) if (isAtOrAbove(slot.keys, keys)) held = space.and(held, sideAt(slot));
      for (const { slot } of reading.chain) if (!met.has(slot.id) && isAtOrAbove(slot.keys, keys)) held = space.and(held, sideAt(slot));
      return held;
    };
    const homeHere = (keys: Keys): boolean => {
      if (!home(keys)) return false;
      const side = sideOf(keys);
      return side !== undefined && side !== FALSE;
    };
    const heldHere = (keys: Keys): { condition: Condition; holdings: Holding[] } => {
      const side = sideOf(keys) ?? TRUE;
      return side === TRUE
        ? { condition, holdings: [...holdings] }
        : { condition: space.and(condition, side), holdings: [...holdings, { condition: side, path: [] }] };
    };
    // Where each manifest of the view is written in the declaration.
    const viewRoot = normalized[0]!;
    const keysOf = new Map<ResourceManifest, Keys>([[viewRoot, []]]);
    const byName = new Map<string, ResourceManifest>();
    for (const m of normalized) if (typeof m.metadata?.name === "string") byName.set(m.metadata.name, m);
    const placeOf = (m: ResourceManifest): Keys | undefined => {
      const known = keysOf.get(m);
      if (known) return known;
      const origin = readOrigin(m);
      if (!origin) return undefined;
      const parent = byName.get(origin.parentName);
      const at = parent && parent !== m ? placeOf(parent) : undefined;
      if (!at) return undefined;
      const keys = [...at, ...(origin.keysFromParent ?? parseKeys(origin.pathFromParent))];
      keysOf.set(m, keys);
      return keys;
    };
    const depthOf = (m: ResourceManifest): number => {
      const origin = readOrigin(m);
      const parent = origin ? byName.get(origin.parentName) : undefined;
      return parent && parent !== m ? 1 + depthOf(parent) : 0;
    };
    // Where each object of a view manifest stands, for a scope member: indexed
    // when a scope member is first read.
    let objectKeys: Map<object, Keys> | undefined;
    const indexObjects = (value: unknown, keys: Keys): void => {
      if (value === null || typeof value !== "object" || isRefSentinel(value) || isTaggedSentinel(value) || isCompiledValue(value)) return;
      if (objectKeys!.has(value)) return;
      objectKeys!.set(value, keys);
      if (Array.isArray(value)) value.forEach((item, i) => indexObjects(item, [...keys, i]));
      else for (const [key, member] of Object.entries(value)) indexObjects(member, [...keys, key]);
    };
    const objectKeysOf = (value: object): Keys | undefined => {
      if (!objectKeys) {
        objectKeys = new Map();
        for (const m of normalized) {
          const at = placeOf(m);
          if (at) indexObjects(m, at);
        }
      }
      return objectKeys.get(value);
    };
    // The view's nodes, by the view's ids.
    const unionIdOf = new Map<string, { id: string; keys: Keys; manifest: ResourceManifest }>();
    /** Where each declaration the view draws out is written in the declaration. */
    const drawnOut = new Map<ResourceManifest, Keys>();
    // An inline declaration a forward view holds as its writer wrote it is the
    // writer's extraction, as a run's view holds the reference its writer's
    // normalization left: the writer's node, never one of the view's own.
    const writers = new Map<string, string>();
    const writtenElsewhere = new Set<ResourceManifest>();
    for (const node of graph.nodes.values()) {
      if (node.type !== "resource") continue;
      const manifest = node.manifest;
      if (node.scoped) continue;
      if (manifest === viewRoot) {
        unionIdOf.set(node.id, { id: rootId, keys: [], manifest });
        const base = chain.holdings[0]!;
        if (first && firstReading && !selector) {
          nodes.push(hold({ id: rootId, node, declaration, keys: [] }, { place: [], condition: base.condition, holdings: [base], taken }, declaration));
        }
        continue;
      }
      if (!normalized.includes(manifest)) continue;
      const keys = placeOf(manifest);
      if (!keys) continue;
      const writer = viewSet.has(declaration) ? writersExtraction(valueThrough(root, keys, taken)) : undefined;
      if (writer !== undefined) {
        writers.set(node.id, writer);
        writtenElsewhere.add(manifest);
        continue;
      }
      const id = `${rootId}#inline#${JSON.stringify(keys)}`;
      unionIdOf.set(node.id, { id, keys, manifest });
      drawnOut.set(manifest, keys);
      if (!viewSet.has(declaration)) extractedIds.add(id);
      if (!selector && homeHere(keys)) {
        nodes.push(
          hold({ id, node, declaration, keys, extracted: true, depth: depthOf(manifest) }, { place: orderOf(keys), taken, ...heldHere(keys) }, declaration),
        );
      }
    }
    if (!selector) {
      views.push(
        hold(
          {
            declaration,
            manifests: normalized.flatMap((manifest) => {
              if (writtenElsewhere.has(manifest)) return [];
              const keys = placeOf(manifest);
              return keys ? [{ manifest, id: keys.length === 0 ? rootId : `${rootId}#inline#${JSON.stringify(keys)}`, keys }] : [];
            }),
          },
          { home: homeHere, orderOf, heldAt: heldHere, ...(inner ? heldHere(inner.keys) : { condition, holdings }) },
          declaration,
        ),
      );
    }
    for (const node of graph.nodes.values()) {
      if (node.type !== "resource" || !node.scoped || !node.scopeOwner || !node.scopeSite) continue;
      // A drawn-out holder's scope is read, by name, off where it is written.
      const scopeHolder = graph.nodes.get(node.scopeOwner);
      // A member of a declaration its writer extracts is the writer's.
      if (scopeHolder?.type === "resource" && writtenElsewhere.has(scopeHolder.manifest)) {
        writtenElsewhere.add(node.manifest);
        continue;
      }
      const drawnAt = scopeHolder?.type === "resource" ? drawnOut.get(scopeHolder.manifest) : undefined;
      if (drawnAt && scopeHolder?.type === "resource") {
        const address = addressOf(scopeHolder.manifest);
        if (address) names.declareInline(address, declaration, drawnAt);
      }
      if (selector) {
        // Read for its edges alone: what names the member is all it needs.
        const owner = graph.nodes.get(node.scopeOwner);
        const ownerUnion = owner?.type === "resource" ? unionIdOf.get(owner.id) : undefined;
        const holder = owner?.type === "resource" ? addressOf(owner.manifest) : undefined;
        const keys = objectKeysOf(node.manifest);
        if (holder && keys && ownerUnion) unionIdOf.set(node.id, { id: scopedMemberId({ holder, field: node.scopeSite }, node.kind, node.name), keys, manifest: node.manifest });
        continue;
      }
      const owner = graph.nodes.get(node.scopeOwner);
      const ownerUnion = owner?.type === "resource" ? (unionIdOf.get(owner.id) ?? undefined) : undefined;
      const holder = owner?.type === "resource" ? addressOf(owner.manifest) : undefined;
      const keys = objectKeysOf(node.manifest);
      if (!holder || !keys) continue;
      const site: ScopeSite = { holder, field: node.scopeSite };
      const id = scopedMemberId(site, node.kind, node.name);
      unionIdOf.set(node.id, { id, keys, manifest: node.manifest });
      if (homeHere(keys)) {
        nodes.push(
          hold(
            { id, node, declaration, keys, ...(ownerUnion ? { owner: ownerUnion.id } : {}), site },
            { place: orderOf(keys), taken, ...heldHere(keys) },
            declaration,
          ),
        );
      }
    }
    for (const node of selector ? [] : graph.nodes.values()) {
      if (node.type !== "step") continue;
      const owner = unionIdOf.get(node.owner);
      if (!owner) continue;
      const keys = beneath(owner.keys, keysAt(node.path));
      if (!homeHere(keys)) continue;
      nodes.push(
        hold({ id: `${owner.id}#${node.path}`, node, declaration, keys, owner: owner.id }, { place: orderOf(keys), taken, ...heldHere(keys) }, declaration),
      );
    }
    const ownerOf = (from: string): { id: string; keys: Keys; manifest: ResourceManifest } | undefined => {
      const node = graph.nodes.get(from);
      if (node?.type === "step") return unionIdOf.get(node.owner);
      return unionIdOf.get(from);
    };
    // The order this view's graph adds each owner's edges in, beside the
    // views of its other chains: one total order holding every view's.
    const seen = new Map<string, string[]>();
    graph.edges.forEach((edge) => {
      const owner = ownerOf(edge.from);
      if (!owner) return;
      const keys = beneath(owner.keys, keysAt(edge.path));
      const list = seen.get(owner.id) ?? [];
      list.push(edgeIdentity(edge, graph.nodes.get(edge.from)?.type === "step", keys));
      seen.set(owner.id, list);
    });
    for (const [owner, list] of seen) {
      const all = sequences.get(owner) ?? [];
      all.push(list);
      sequences.set(owner, all);
    }
    graph.edges.forEach((edge, index) => {
      const owner = ownerOf(edge.from);
      if (!owner) return;
      const position = positions ? positions[index]! : index;
      const keys = beneath(owner.keys, keysAt(edge.path));
      if (!homeHere(keys)) return;
      if (edge.useBy !== undefined) {
        const way = selectorWay(keys, edge.useBy);
        if (way.untaken) {
          split.add(way.untaken);
          return;
        }
        if (selector && !way.through.includes(selector)) return;
      } else if (selector) return;
      const fromNode = graph.nodes.get(edge.from);
      const from = fromNode?.type === "step" ? `${owner.id}#${fromNode.path}` : owner.id;
      const category = edge.moduleCall ? MODULE_CALLS : fromNode?.type === "step" ? STEP_EDGES : REFERENCE_EDGES;
      edges.push(
        hold(
          {
            edge,
            from,
            owner: owner.id,
            declaration,
            keys,
            reading: owner.manifest,
            target: targetRequest(edge, owner.manifest, module, isForwardedDeclaration(root), (name) => byName.get(name), unionIdOf, graph.nodes, writers),
            rank: [category, patternRank(owner.manifest, edge), ...orderOf(keys), position],
            identity: edgeIdentity(edge, fromNode?.type === "step", keys),
          },
          heldHere(keys),
          declaration,
        ),
      );
    });
    }
    for (const choice of split) {
      choice.options.forEach((option, index) => {
        readView(
          declaration,
          rootId,
          chain,
          {
            taken: [...context.taken, { alternatives: choice, option: index }],
            holdings: [...context.holdings, holdingOf(option)],
            condition: space.and(context.condition, option.condition),
          },
          false,
          choice,
        );
      });
    }
  }

  function targetRequest(
    edge: CallGraphEdge,
    source: ResourceManifest,
    module: string | undefined,
    forwarded: boolean,
    named: (name: string) => ResourceManifest | undefined,
    unionIdOf: ReadonlyMap<string, { id: string }>,
    viewNodes: ReadonlyMap<string, unknown>,
    /** The view's extractions its writer extracts, each the writer's node. */
    writers: ReadonlyMap<string, string>,
  ): TargetRequest {
    if (edge.moduleCall) {
      // A call through another module's name is resolved by no graph.
      return edge.toName.includes(".") ? { form: "none" } : { form: "call", name: edge.toName, module };
    }
    if (edge.coReferrer) return { form: "none" };
    const writer = edge.to === undefined ? undefined : writers.get(edge.to);
    if (writer !== undefined) return { form: "extracted", id: writer };
    // An inline declaration the view extracted is its holder's own.
    if (edge.to && viewNodes.has(edge.to) && unionIdOf.has(edge.to)) {
      const reached = named(edge.toName);
      if (reached && readOrigin(reached)) return { form: "extracted", id: unionIdOf.get(edge.to)!.id };
    }
    const value = valueAt(source, keysAt(edge.path));
    const written: ReferenceName | undefined = refSentinelTarget(value) ?? (isResolvedReference(value) ? value : undefined);
    if (!written) return { form: "none" };
    const scope = moduleAliasScope(source.metadata, aliases, aliasesByModule);
    const lookup = referenceLookup(written, module, (alias) => scope?.moduleForAlias(alias), edge.within, source);
    if (lookup === undefined) return { form: "none" };
    if (lookup.by === "bound") {
      return {
        form: "bound",
        name: lookup.name,
        module: lookup.module,
        ...(lookup.importPath ? { importPath: lookup.importPath } : {}),
        ...(lookup.within ? { within: lookup.within } : {}),
      };
    }
    if (lookup.by === "imported") {
      return { form: "alias", alias: written.alias!, name: lookup.name, module: lookup.module, importPath: lookup.importPath };
    }
    const importPath = importPathOf(source);
    return {
      form: "name",
      population: forwarded ? "declaredNodes" : "localNodes",
      name: lookup.name,
      module,
      ...(lookup.within ? { within: lookup.within } : {}),
      ...(importPath ? { importPath } : {}),
    };
  }
}

/**
 * The edges every `callsCoReferrers` slot adds, over every configuration: from
 * the slot's holder to each module-scope declaration of the call's kind, in the
 * load order of the lifetime domain of what the slot names, whose edge at the
 * call's slot names that same declaration — wherever the slot and that edge
 * both name it.
 */
function coReferrerEdges(
  graph: ConditionedCallGraph,
  scope: Pick<ConditionedCallGraphInputs, "defs" | "aliases" | "aliasesByModule">,
  overlay: ConditionOverlay,
): HeldGraphEdge[] {
  const calling = graph.edges.filter((edge) => edge.edge.callsCoReferrers);
  if (calling.length === 0) return [];
  const { defs, aliases, aliasesByModule } = scope;
  const domains = graph.lifetimeDomains();
  const kinds = new Map<string, string | undefined>();
  const kindOf = (node: ResourceGraphNode): string | undefined => {
    if (!kinds.has(node.id)) kinds.set(node.id, coReferrerKindIn(defs, aliases, aliasesByModule, node.manifest));
    return kinds.get(node.id);
  };
  const out: HeldGraphEdge[] = [];
  for (const via of calling) {
    // Each edge holds where the calling one does.
    const facts = overlay.get(via);
    const call = via.edge.callsCoReferrers!;
    const path = pointerToPath(call.slot);
    for (const target of new Set(graph.targets(via).map((t) => t.to))) {
      if (target === undefined) continue;
      const root = domains.roots.get(domains.domainOf(target)?.key ?? APP_DOMAIN);
      if (!root) continue;
      let index = 0;
      for (const instance of instancesInLoadOrder(root)) {
        for (const declaration of instance.declarations) {
          const position = index++;
          if (declaration.id === via.from) continue;
          const kind = kindOf(declaration);
          if (kind === undefined || !kindIsA(kind, call.kind, (k) => defs.resolve(k))) continue;
          for (const referrer of graph.edgesFrom(declaration.id)) {
            const { edge } = referrer;
            if (edge.nested || edge.moduleCall || edge.coReferrer || edge.path !== path) continue;
            if (!graph.targets(referrer).some((t) => t.to === target)) continue;
            const added: HeldGraphEdge = {
              ...via,
              edge: {
                from: via.edge.from,
                toName: declaration.name,
                slot: via.edge.slot,
                ...(via.edge.slotKeys ? { slotKeys: via.edge.slotKeys } : {}),
                path: via.edge.path,
                use: ["call"],
                coReferrer: true,
              },
              target: { form: "coReferrer", via, referrer, target, id: declaration.id },
              rank: [Number.MAX_SAFE_INTEGER, ...via.rank, position],
              identity: `coReferrer:${via.identity}:${declaration.id}:${referrer.identity}`,
            };
            if (facts) {
              overlay.set(added, facts);
              reportKeyCost({ kind: "graph-record", declaration: via.declaration });
            }
            out.push(added);
          }
        }
      }
    }
  }
  return out;
}

/** An edge's identity in its owner's order: what kind of site it is and
 *  where. */
function edgeIdentity(edge: CallGraphEdge, fromStep: boolean, keys: Keys): string {
  const category = edge.moduleCall ? MODULE_CALLS : fromStep ? STEP_EDGES : REFERENCE_EDGES;
  return `${category}:${edge.slot}:${JSON.stringify(keys)}`;
}

/**
 * `edges` grouped by owner, in the order owners first appear, each owner's
 * ranked by one order holding every view's own: each view's graph adds an
 * owner's edges in a run's order, and two edges no view holds together fall
 * back on their kind of site, their slot's place in the reach and where each
 * is written. An edge read as written — none in `overlay` — keeps the rank its
 * build gave it, its owner's edges already together.
 */
function ordered(edges: HeldGraphEdge[], sequences: ReadonlyMap<string, readonly string[][]>, overlay: ConditionOverlay): HeldGraphEdge[] {
  const byOwner = new Map<string, HeldGraphEdge[]>();
  for (const edge of edges) {
    if (!overlay.has(edge)) continue;
    const list = byOwner.get(edge.owner);
    if (list) list.push(edge);
    else byOwner.set(edge.owner, [edge]);
  }
  for (const [owner, list] of byOwner) {
    const fallback = new Map<string, readonly number[]>();
    for (const edge of list) {
      const known = fallback.get(edge.identity);
      if (!known || compareRanks(edge.rank, known) < 0) fallback.set(edge.identity, edge.rank);
    }
    const before = new Map<string, Set<string>>();
    const after = new Map<string, Set<string>>();
    for (const id of fallback.keys()) {
      before.set(id, new Set());
      after.set(id, new Set());
    }
    for (const sequence of sequences.get(owner) ?? []) {
      const held = sequence.filter((id) => fallback.has(id));
      for (let i = 1; i < held.length; i++) {
        if (held[i - 1] === held[i]) continue;
        before.get(held[i])!.add(held[i - 1]!);
        after.get(held[i - 1])!.add(held[i]!);
      }
    }
    const position = new Map<string, number>();
    const ready = [...fallback.keys()].filter((id) => before.get(id)!.size === 0);
    const byFallback = (a: string, b: string) => compareRanks(fallback.get(a)!, fallback.get(b)!);
    while (position.size < fallback.size) {
      if (ready.length === 0) {
        // Views disagreeing is no order: what is left goes by its fallback.
        const rest = [...fallback.keys()].filter((id) => !position.has(id)).sort(byFallback);
        ready.push(rest[0]!);
      }
      ready.sort(byFallback);
      const next = ready.shift()!;
      if (position.has(next)) continue;
      position.set(next, position.size);
      for (const later of after.get(next)!) {
        const waiting = before.get(later)!;
        waiting.delete(next);
        if (waiting.size === 0 && !position.has(later)) ready.push(later);
      }
    }
    for (const edge of list) (edge as { rank: readonly number[] }).rank = [position.get(edge.identity)!, ...edge.rank];
  }
  const out: HeldGraphEdge[] = [];
  for (const edge of edges) {
    if (!overlay.has(edge)) out.push(edge);
    else {
      const list = byOwner.get(edge.owner);
      if (!list) continue;
      byOwner.delete(edge.owner);
      for (const each of list) out.push(each);
    }
  }
  return out;
}

/** The union's value at `keys` of `root`, through the options `taken`. */
function valueThrough(root: unknown, keys: Keys, taken: ReadonlyMap<Alternatives, number>): unknown {
  let node = root;
  for (const key of [...keys, undefined]) {
    while (isAlternatives(node)) {
      const option = node.options[taken.get(node) ?? -1];
      if (!option?.present) return undefined;
      node = option.value;
    }
    if (key === undefined) return node;
    if (node === null || typeof node !== "object") return undefined;
    node = (node as Record<string | number, unknown>)[key];
  }
  return node;
}

/** The value at `keys` of `root`, undefined where nothing is. */
function valueAt(root: unknown, keys: Keys): unknown {
  let node = root;
  for (const key of keys) {
    if (node === null || typeof node !== "object") return undefined;
    node = (node as Record<string | number, unknown>)[key];
  }
  return node;
}

/** `value` with each choice written as an array of every option it may take:
 *  what a reader of the declarations every configuration writes walks. */
function everyOptionWritten(value: unknown): unknown {
  if (isAlternatives(value)) return value.options.filter((option) => option.present).map((option) => everyOptionWritten(option.value));
  if (Array.isArray(value)) {
    const items = value.map(everyOptionWritten);
    return items.some((item, i) => item !== value[i]) ? items : value;
  }
  if (!isPlainObject(value)) return value;
  let copy: Record<string, unknown> | undefined;
  for (const [key, member] of Object.entries(value)) {
    const read = everyOptionWritten(member);
    if (read !== member) (copy ??= { ...value })[key] = read;
  }
  return copy ?? value;
}

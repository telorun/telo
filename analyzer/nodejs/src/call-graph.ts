/**
 * The typed reference graph — one model of "what calls what", replacing the
 * private walkers each analysis used to build for itself.
 *
 * **Two node kinds.** Resource nodes carry their declaration-site identity. Step
 * nodes carry name, lexical order, enclosing array and nesting parent, and
 * *optionally* an outgoing edge. Steps are nodes rather than edge decorations
 * because a pure `value:` step produces `steps.<name>.result` while referencing
 * nothing — it has no edge to hang on — and because step identity, ordering and
 * nesting are exactly what `steps.<name>.result` typing, per-step throws
 * coverage and the editor's step rendering consume.
 *
 * **Lexical order and containment, not execution order.** Order is the written
 * order of the array; which branch actually runs is decided by runtime
 * predicates and is not statically derivable. That is sufficient by
 * construction: result typing needs step names, throws coverage needs
 * `try` / `catch` containment rather than which arm fires, and the editor
 * renders rows as written.
 *
 * **Edges are `(from, slot, to, use)` and the graph is a MULTIGRAPH.** The slot
 * path is part of an edge's identity, so a kind declaring several ref slots
 * emits one edge per slot, each with its own `use` — a cache view holds its
 * `store:` as a `dependency` while its `invoke:` is a `call` — and two slots may
 * name the same target without collapsing. Array slots emit one edge per
 * element. This is a requirement, not a detail: the old `dependency-graph.ts`
 * kept a set-valued adjacency map, which erases parallel edges and would
 * silently merge a dependency with a call. The init-order consumer projects the
 * multigraph down to unique pairs itself, since that is the only consumer for
 * which the distinction genuinely does not matter.
 *
 * **Four discovery mechanics, one graph.** Reference sites (Phase-5 injection
 * sites — `edge.injected`), schema-driven step slots in the step bodies the
 * reach deliberately stops at, a value-tree scan for `!ref`
 * anywhere else — so a ref in a structure no annotation anticipated is still an
 * edge (with no declared `use`, read conservatively) — and the module calls a
 * resource's expressions make (`edge.moduleCall`). Inline declarations
 * inside `x-telo-scope` arrays become nodes of their own and their slots are
 * walked, so a `with:`-scoped resource's references are part of the one model.
 *
 * **Two halves.** A declaration's outgoing references, unresolved, are a fact
 * of the declaration ({@link declarationReferences}), walked once per
 * declaration object and registry — the only entry to the step recursion. One
 * linking rule ({@link linkReference}) decides what each reaches. The graph
 * links the facts; a key reads them and builds no graph.
 *
 * Browser-safe: no Node built-ins.
 */
import { emittedStepIdentity, stepLabel, type ResourceDefinition, type ResourceManifest } from "@telorun/sdk";
import { isRefSentinel, isTaggedSentinel } from "@telorun/templating";
import { appendConcreteKey } from "@telorun/sdk";
import { refSentinelTarget } from "./ref-sentinel-target.js";
import { nodeIdFor, resourceId } from "./node-identity.js";
import type { AliasResolver } from "./alias-resolver.js";
import type { DefinitionRegistry, DefinitionLookup } from "./definition-registry.js";
import {
  enclosingOf,
  propertySchemas,
  resolveLocalRef,
} from "./manifest-navigation.js";
import { visitManifest } from "./manifest-visitor.js";
import {
  possibleUses,
  readRefSlot,
  transfersControl,
  type CoReferrerCall,
  type RefSlot,
  type RefUse,
  type RefUseCases,
} from "./ref-slot.js";
import { canonicalKindOf } from "./co-referrer-slot.js";
import { CoReferrerSearch, type CoReferrerInstance } from "./co-referrers.js";
import { isStepSlot } from "./step-slot.js";
import { topologyRoleOf, type TopologyRole } from "./topology-role.js";
import { type RefFieldEntry } from "./reference-field-map.js";
import { isInlineDeclaration, isResolvedReference, referenceBindingOf } from "./resolved-reference.js";
import { type Pattern } from "./reference-reach.js";
import { enclosingDefault, siteRefEntry, type ReachRef } from "./reach-sites.js";
import { isKindDocumentOrImport } from "./system-kinds.js";
import { moduleAliasScope } from "./module-alias-scope.js";
import { moduleCallSites } from "./cel-access-chains.js";
import { shapeFieldsOf } from "./contract-shapes.js";
import {
  declaringModuleKey,
  moduleCallNamesByModule,
  moduleCallNamesOf,
  ROOT_MODULE_KEY,
  SELF_ALIAS,
} from "./module-call-names.js";
import { isModuleKind } from "./module-kinds.js";
import { scopeAddress, type ScopeAddress, type ScopeSite } from "./scope-address.js";
import { declaredScopes, scopeMembers, type DeclaredScope } from "./scope-declarations.js";
import { isScopeMemberDeclaration, scopeMemberOf } from "./scope-members.js";
import { pointerToPath } from "./resource-rule.js";
import {
  instancesOf,
  moduleInstanceTreeOfSet,
  ROOT_INSTANCE,
  type ImportDocument,
  type ModuleInstance,
} from "./module-instance-tree.js";
import type { ModuleDocuments } from "./module-documents.js";
import type { NamedShapeLookup } from "./schema-reference.js";
import { moduleIdentityOfDocument } from "./module-identity.js";
import {
  answerLookup,
  importPathOf,
  referenceLookup,
  scopeSiteAt,
  scopeSiteAtPath,
  ScopedNameResolver,
  type DeclarationReading,
  type ReferenceName,
  type ReferenceResolver,
  type ScopedResolution,
} from "./scoped-name-resolver.js";

export interface ResourceGraphNode {
  type: "resource";
  id: string;
  kind: string;
  name: string;
  manifest: ResourceManifest;
  /** Declared inside another resource's `x-telo-scope` array: created when the
   *  scope opens rather than at boot, so it takes no part in init ordering. Its
   *  declaration-site identity is the scope site, never the module. */
  scoped?: boolean;
  /** Node id of the resource whose scope declares this one (set iff `scoped`). */
  scopeOwner?: string;
  /** The scope field's JSON Pointer on the owner (set iff `scoped`). */
  scopeSite?: string;
  /** The owner's regions the scope's names resolve in, as keys from the
   *  owner's root (set iff `scoped`). */
  scopeRegions?: readonly (readonly string[])[];
}

export interface StepGraphNode {
  type: "step";
  id: string;
  /** The step's declared `name:`, when it has one. */
  name?: string;
  /** A step a template repeat emitted carries `__emitted` in place of `name`:
   *  its identity as text (`runs['a']`). */
  emitted?: string;
  /** Node id of the resource whose body declares this step. */
  owner: string;
  /** Concrete path within the owner (`steps[0].do[1]`). */
  path: string;
  /** Concrete path of the enclosing step array (`steps`, `steps[0].do`). */
  array: string;
  /** Enclosing step node, when this step nests inside another's branch. */
  parent?: string;
  /** Lexical index within its own array. */
  index: number;
  /** The step value as written. */
  step: Record<string, unknown>;
  /**
   * Which branch of the step grammar this step IS — matched on the `oneOf` /
   * `anyOf` branch's REQUIRED keys.
   *
   * Matched on the branch's REQUIRED keys, and IS those keys — sorted and
   * joined (`if+then`, `invoke`, `do+while`). A machine identity, so a consumer
   * may branch on it; it was the branch's `title`, which is prose an author may
   * reword at any time, and a view was splitting it on `/` to recover a keyword.
   * Absent for a step matching no branch — one just added, and still empty.
   */
  variant?: string;
  /** The branch's `title` as its author wrote it, for a view to render verbatim.
   *  Never parsed: it is a label, and the moment anything reads its SHAPE it
   *  becomes a vocabulary the author cannot change. */
  variantLabel?: string;
  /**
   * The expression that decides whether or how this step runs, as written: an
   * `if:`, a `while:`, a `switch:`, or the `when:` guard on a dispatch.
   *
   * Found through `x-telo-topology-role`, never by keyword, so a third-party
   * composer annotating its own predicate is read the same way.
   */
  predicate?: string;
  /** The field holding {@link predicate} (`if`, `while`, `switch`, `when`) — the
   *  one the step grammar annotates as a predicate or discriminator. */
  predicateField?: string;
  /**
   * Every reference slot this step's grammar declares — filled, empty, or
   * holding a declaration written at the site.
   *
   * Recorded here because this is the one place a step's item schema and its
   * value are both in hand: a step array's items are a step body, where the
   * reference reach deliberately stops, and a consumer
   * asking "what may this step dispatch to, and where is that written" has
   * nowhere else to look. An EMPTY slot is listed for exactly that reason — it
   * is a site an editor can offer to fill, and an edge says nothing about one.
   */
  refSlots?: { key: string; path: string; kinds: string[]; uses: RefUse[]; inline?: boolean }[];
  /** Every step array this step's grammar variant declares, written or not. */
  branches?: StepBranch[];
}

/** A step array nested in a step: where it is written and whether it holds no step. */
export interface StepBranch {
  path: string;
  empty: boolean;
}

export type CallGraphNode = ResourceGraphNode | StepGraphNode;

export interface CallGraphEdge {
  /** Node id of the resource or step that declares the slot. */
  from: string;
  /** The referenced resource's NAME, always present — including when no node
   *  carries it. A `!ref` to a name that does not exist is a real edge some
   *  other validator reports; dropping it would make the graph disagree with
   *  the manifest about what was written. */
  toName: string;
  /** Node id of the target, when the name resolves to one. A name declared in
   *  the source's own scope resolves to the SCOPED node (scope-local first, the
   *  order `ScopeContext` and `!ref` already agree on), never to a same-named
   *  module-level resource. */
  to?: string;
  /** The import alias the reference is written through (`!ref Lib.sweep`),
   *  `Self` excluded. An export exists only once its import has initialized. */
  alias?: string;
  /** Field-map path of the slot — part of the edge's identity. */
  slot: string;
  /** The slot's pattern as segments, for an edge the reference reach found —
   *  exact for a property name holding a dot. */
  slotKeys?: Pattern;
  /** Concrete path of this site (`routes[2].handler`). */
  path: string;
  /**
   * What the declaring resource does with the target at this site. Resolved
   * against a case map's selector when the graph could read it; otherwise every
   * use the slot could take (see {@link CallGraphEdge.unresolved}).
   */
  use: RefUse[];
  /** Set when a case map's selector could not be resolved statically, so `use`
   *  is the union of the map's cases rather than the one that holds. */
  unresolved?: RefUseCases;
  /** Why the selector did not resolve: written in CEL (`dynamic` — a
   *  diagnostic, see `validate-ref-slots.ts`), absent with no schema default
   *  (`absent`), or a literal matching no case (`unmatched`). */
  unresolvedReason?: "dynamic" | "absent" | "unmatched";
  /** JSON Pointer to the field carrying this call's arguments, when declared. */
  inputs?: string;
  /** The scope a bare name written at this site reads in, scope first, when
   *  the site lies in a region of one. */
  within?: ScopeSite;
  /** The selector a case map chooses this edge's {@link use} by — a JSON
   *  Pointer from the object enclosing the slot. */
  useBy?: string;
  /** This site is a Phase-5 injection site — the reference reach reaches it, so
   *  the kernel puts the live instance into the field before `init()`. THE
   *  init-order criterion: injection is what forces construct-before-use,
   *  regardless of whether the slot is declared at resource level or inside an
   *  inline step array (`Telo.Application.targets`). Step slots in a step body
   *  and value-tree-discovered refs are not injection sites — those resolve at
   *  dispatch. */
  injected?: boolean;
  /** Found by the value-tree scan rather than a declared slot — no schema, no
   *  declared `use` (read conservatively as control-transferring). */
  nested?: boolean;
  /** The target is declared INSIDE the source's own `x-telo-scope`, so it is
   *  created on demand when the scope opens rather than at boot. Recorded rather
   *  than dropped: it is a real edge, and only the init-order consumer wants it
   *  gone. */
  scoped?: boolean;
  /**
   * A CEL module call (`Self.format(x)`) rather than a reference slot. `slot`
   * and `path` are the value holding the expression, `use` is `dependency`, and
   * `toName` is the called name as a reference to it would be written — the
   * bare name through `Self` or the module's own name, `<Alias>.<name>` across
   * an import, which this graph carries unresolved like a `!ref`. The kernel
   * binds every call a resource makes when it creates the resource, so the
   * callee must exist first: init order keeps these edges as it keeps injection
   * sites, and a body calling itself, directly or through another, is a cycle.
   */
  moduleCall?: boolean;
  /** The slot declares `callsCoReferrers`: dispatching `from` also calls the
   *  co-referrers of this edge's target, each an edge marked
   *  {@link CallGraphEdge.coReferrer}. */
  callsCoReferrers?: CoReferrerCall;
  /**
   * Added by a `callsCoReferrers` slot rather than written: `from` calls this
   * co-referrer of the slot's target (`co-referrers.ts`). `slot` and `path` are
   * the calling slot's; nothing at `path` names the target, so a reader of
   * written references skips it. Not an injection site, so it orders no boot.
   */
  coReferrer?: boolean;
}

export interface CallGraph {
  nodes: ReadonlyMap<string, CallGraphNode>;
  edges: readonly CallGraphEdge[];
  /** Edges leaving a node, in declaration order. */
  edgesFrom(id: string): CallGraphEdge[];
  /** Edges arriving at a resource node. */
  edgesTo(id: string): CallGraphEdge[];
  resource(kind: string, name: string): ResourceGraphNode | undefined;
  /**
   * The resource a bare name addresses, read from `fromModule`'s scope.
   *
   * A name is module-scoped, so the module is how two declarations of one name
   * are told apart — see {@link resolveScopedName}. Omitting it answers for a
   * name declared once and, where several modules declare it, declines rather
   * than taking whichever came first.
   */
  resourceByName(name: string, fromModule?: string): ResourceGraphNode | undefined;
  /** Step nodes declared by a resource, in lexical order. */
  steps(resourceId: string): StepGraphNode[];
  /** Every edge whose `use` includes at least one control transfer, plus every
   *  edge whose slot declares no `use` at all — see {@link CallGraph.controlEdges}. */
  controlEdges(): CallGraphEdge[];
  /**
   * The LIFETIME DOMAIN of a module-scope resource node: undefined for one the
   * application holds for its whole life (the root, its imports, every `shared`
   * library), else the scoped `Telo.Import` whose instance — and its imports —
   * lives as long as one run of its scope. A `callsCoReferrers` fan-out reaches
   * the co-referrers of its target's domain alone.
   */
  lifetimeDomainOf?(nodeId: string): LifetimeDomain | undefined;
}

/** A scoped `Telo.Import`'s instance, as the domain its subtree lives in. */
export interface LifetimeDomain {
  /** The instance's module and path (`Lib\0seq/Inner`): two options importing
   *  different libraries at one place are two domains. */
  readonly key: string;
  /** The scope member's name, its holders and its scope field. */
  readonly alias: string;
  readonly holders: readonly string[];
  readonly field: string;
  /** The resolved source of the library the scoped import reaches, where the
   *  loader stamped one. */
  readonly source?: string;
}

export { nodeIdFor, resourceId } from "./node-identity.js";

/** The module a manifest was declared in, when the loader stamped one. */
const declaringModule = (manifest: ResourceManifest): string | undefined =>
  (manifest.metadata as { module?: string } | undefined)?.module;

export { resolveScopedName } from "./scoped-name-resolver.js";

/** How a graph node names itself and the module that declared it. */
const NODE_READING: DeclarationReading<ResourceGraphNode> = {
  nameOf: (node) => node.name,
  moduleOf: (node) => declaringModule(node.manifest),
  importPathOf: (node) => importPathOf(node.manifest),
};

/**
 * Does control reach this edge's target?
 *
 * An edge whose slot declares NO use — the bare-string form, still accepted
 * while the ecosystem migrates, and every value-tree-discovered ref — counts as
 * control-transferring. That is the conservative direction for every consumer
 * of this predicate: the cost of a false "control reaches here" is a check that
 * stays silent, while the cost of a false "it never does" is a valid manifest
 * rejected. It is also exactly what the walkers this replaced did, so an
 * unannotated third-party kind behaves as it did before. The branch disappears
 * when `use` becomes mandatory.
 */
export function reachesTarget(edge: Pick<CallGraphEdge, "use">): boolean {
  return edge.use.length === 0 || edge.use.some(transfersControl);
}

/**
 * Where a case map's selector stands: the keys of the object enclosing the slot
 * at `slotKeys`, joined with the selector pointer's segments (`steps[0].invoke`
 * + `/detach` → `steps[0].detach`). The one reading of a selector's place, for
 * every graph and every finding about one.
 */
export function selectorKeysOf(slotKeys: readonly (string | number)[], pointer: string): (string | number)[] {
  const segments = pointer
    .replace(/^\//, "")
    .split("/")
    .filter((segment) => segment !== "")
    .map((segment) => segment.replace(/~1/g, "/").replace(/~0/g, "~"));
  return [...slotKeys.slice(0, -1), ...segments];
}

/** Navigate a JSON Pointer relative to the object enclosing the annotated slot.
 *
 *  One rule serves a resource-level sibling and an array item's sibling, and
 *  nothing can address across an array boundary — if a case for root anchoring
 *  ever appears it gets its own spelling, the split `x-telo-context-from` /
 *  `x-telo-context-from-root` already make. */
function navigatePointer(enclosing: unknown, pointer: string): unknown {
  if (!pointer.startsWith("/")) return undefined;
  let current: unknown = enclosing;
  for (const rawSegment of pointer.slice(1).split("/")) {
    if (current == null || typeof current !== "object") return undefined;
    const segment = rawSegment.replace(/~1/g, "/").replace(/~0/g, "~");
    current = Array.isArray(current)
      ? (current as unknown[])[Number(segment)]
      : (current as Record<string, unknown>)[segment];
  }
  return current;
}

type SchemaDefault = (pointer: string) => unknown;

const NO_DEFAULT: SchemaDefault = () => undefined;

/** Schema-declared `default:` for a selector pointer, resolved against the
 *  schema of the object ENCLOSING the annotated slot — the same anchoring the
 *  runtime value walk uses. This is what classifies the common spelling: a
 *  critical-section kind that omits `detach:` takes the schema's `default: false`
 *  and is a `call` edge, not an unresolved one. */
function schemaDefaultOf(enclosingSchema: Record<string, any> | undefined): SchemaDefault {
  if (!enclosingSchema) return NO_DEFAULT;
  return (pointer) => {
    if (!pointer.startsWith("/")) return undefined;
    let current: Record<string, any> | undefined = enclosingSchema;
    let value: unknown;
    for (const rawSegment of pointer.slice(1).split("/")) {
      if (!current) return undefined;
      const segment = rawSegment.replace(/~1/g, "/").replace(/~0/g, "~");
      const next: Record<string, any> | undefined = propertySchemas(current).find(
        ([k]) => k === segment,
      )?.[1];
      if (!next) return undefined;
      value = next.default;
      current = next;
    }
    return value;
  };
}

/** A site's selector defaults, read off the reach: the first slot at the site
 *  whose enclosing object declares one (`enclosingDefault`). */
function reachDefault(refs: readonly ReachRef[]): SchemaDefault {
  if (refs.length === 0) return NO_DEFAULT;
  return (pointer) => {
    for (const ref of refs) {
      const value = enclosingDefault(ref, pointer);
      if (value !== undefined) return value;
    }
    return undefined;
  };
}

/**
 * Resolve a slot's declared use at one concrete site.
 *
 * A case map's selector must be statically resolvable — a literal or a schema
 * default. There is deliberately no fallback: no single value is conservative
 * for every consumer, since the throws union must assume `call` to keep an error
 * path and a zone requirement must assume the opposite to avoid inventing one.
 * When the selector cannot be read the edge reports every case's use AND says
 * why (`unresolvedReason`), so a consumer chooses its own reading — and
 * `validate-ref-slots.ts` turns the `dynamic` reason into a diagnostic, because
 * a call graph known only at runtime is not statically analyzable.
 */
/** Whether `concretePath` sits in one of the fields a contract or signature
 *  names a shape through (`contract-shapes.ts`, the one reader of which those are). */
function isShapeField(manifest: ResourceManifest, concretePath: string): boolean {
  const head = concretePath.split(/[.[]/, 1)[0]!;
  return shapeFieldsOf(manifest).includes(head);
}

function resolveUseAtSite(
  entry: RefFieldEntry,
  root: unknown,
  concretePath: string,
  schemaDefault: SchemaDefault,
): Pick<CallGraphEdge, "use" | "unresolved" | "unresolvedReason" | "useBy"> {
  if (!entry.useCases) return { use: entry.uses };
  const useBy = entry.useCases.by;
  const enclosing = enclosingOf(root, concretePath);
  let selector = navigatePointer(enclosing, entry.useCases.by);
  if (selector === undefined) selector = schemaDefault(entry.useCases.by);
  if (selector !== undefined && typeof selector !== "object") {
    const resolved = entry.useCases.cases[String(selector)];
    if (resolved) return { use: resolved, useBy };
  }
  const slot = {
    kinds: entry.refs,
    uses: entry.uses,
    useCases: entry.useCases,
    inline: false,
    valueBranches: [],
  };
  const unresolvedReason = isTaggedSentinel(selector)
    ? "dynamic"
    : selector === undefined
      ? "absent"
      : "unmatched";
  return { use: possibleUses(slot), unresolved: entry.useCases, unresolvedReason, useBy };
}

/**
 * A slot's use at one concrete site of one resource, for a consumer that walks
 * the resource's reach itself rather than reading the graph's edges.
 *
 * The same rule the graph applies to a resource-level edge — the same enclosing
 * object, the same schema default — so a consumer and an edge cannot disagree
 * about which case of a case map holds. `concretePath` is the site
 * (`routes[0].handler`); `ref` is the reach slot it resolved from, whose
 * enclosing declarations the schema default is read against.
 */
export function resolveSlotUseAt(
  slot: RefSlot,
  resource: unknown,
  ref: ReachRef,
  concretePath: string,
): Pick<CallGraphEdge, "use" | "unresolved" | "unresolvedReason"> {
  const entry: RefFieldEntry = {
    refs: slot.kinds,
    uses: slot.uses,
    isArray: false,
    ...(slot.useCases ? { useCases: slot.useCases } : {}),
  };
  return resolveUseAtSite(entry, resource, concretePath, reachDefault([ref]));
}

/** A resolved reference — the shape `resolveRefSentinels` leaves at a ref
 *  site. NOT a step: a bare boot target written `!ref X` must not mint a step
 *  node. */
function isPlainRefValue(value: Record<string, unknown>): boolean {
  return isResolvedReference(value);
}

type CallGraphBuild = (
  resources: ResourceManifest[],
  registry: DefinitionLookup,
  options: BuildCallGraphOptions,
  graph: CallGraph,
) => void;

let buildObserver: CallGraphBuild | undefined;

/** Observe every call graph built, with what it was built over, until the
 *  returned function is called. */
export function observeCallGraphBuilds(listener: CallGraphBuild): () => void {
  buildObserver = listener;
  return () => {
    if (buildObserver === listener) buildObserver = undefined;
  };
}

/**
 * A step as the declaration's references walk finds it: a step node of the
 * call graph before the graph names its owner.
 */
export interface StepFact {
  /** Concrete path within the holder (`steps[0].do[1]`). */
  readonly path: string;
  readonly array: string;
  /** The path of the step this one nests in, when it nests. */
  readonly parent?: string;
  readonly index: number;
  readonly step: Record<string, unknown>;
  readonly name?: string;
  readonly emitted?: string;
  readonly variant?: string;
  readonly variantLabel?: string;
  readonly predicate?: string;
  readonly predicateField?: string;
  readonly refSlots?: NonNullable<StepGraphNode["refSlots"]>;
  readonly branches?: readonly StepBranch[];
}

/**
 * A place a declaration references another declaration at, UNRESOLVED: what is
 * written there, what the slot there does with it and takes, and the scope a
 * bare name written there reads in. What it reaches is the linking rule's
 * ({@link linkReference}).
 */
export interface ReferencePlace {
  readonly path: string;
  /** Field-map path of the slot. */
  readonly slot: string;
  readonly slotKeys?: Pattern;
  /** The target as written: `<name>`, or `<Alias>.<name>` through an import. */
  readonly toName: string;
  /** The value written at the place. */
  readonly written: unknown;
  /** The import alias the reference is written through, `Self` excluded. */
  readonly alias?: string;
  /** The kinds the slot accepts; none where no slot is declared. */
  readonly kinds: readonly string[];
  readonly use: RefUse[];
  readonly unresolved?: RefUseCases;
  readonly unresolvedReason?: "dynamic" | "absent" | "unmatched";
  readonly useBy?: string;
  readonly inputs?: string;
  readonly callsCoReferrers?: CoReferrerCall;
  /** The scope a bare name written here reads in; a step's is its holder's. */
  readonly within?: ScopeSite;
  /** Found by the value-tree scan rather than the reach. */
  readonly nested?: boolean;
}

/** A place one of the holder's steps writes, at that step's slot. */
export interface StepPlace extends ReferencePlace {
  /** The path of the step writing it. */
  readonly step: string;
}

/** A site the visit of a declaration's own value meets: every one, whether or
 *  not a step holds it, and the place where its value names a target. */
export interface VisitSite {
  readonly path: string;
  readonly nested: boolean;
  readonly place?: ReferencePlace;
}

/** The members one scope of a holder declares, each walked. */
export interface ScopeReferences {
  readonly scope: DeclaredScope;
  readonly members: readonly MemberReferences[];
}

/** A scope member's references, walked inside its holder. */
export interface MemberReferences {
  /** The member as its holder's array holds it. */
  readonly manifest: ResourceManifest;
  readonly kind: string;
  readonly name: string;
  /** The member read in its holder's module. */
  readonly view: ResourceManifest;
  readonly address: ScopeAddress;
  /** Its own reference slots, each reading names in its scope first. */
  readonly places: readonly ReferencePlace[];
  readonly steps: readonly StepFact[];
  readonly stepPlaces: readonly StepPlace[];
  /** The scopes it declares, and their members. */
  readonly scopes: readonly DeclaredScope[];
  readonly members: readonly ScopeReferences[];
}

/**
 * A declaration's outgoing references, unresolved — a fact of the declaration
 * alone: its steps and the places they write, the scopes it declares and their
 * members' references, and the places its own value holds, each phase in the
 * order the call graph emits its edges.
 */
export interface DeclarationReferences {
  readonly manifest: ResourceManifest;
  readonly steps: readonly StepFact[];
  readonly stepPlaces: readonly StepPlace[];
  /** Its address, when its scopes are read: undefined, none is. */
  readonly holder: ScopeAddress | undefined;
  readonly scopes: readonly DeclaredScope[];
  readonly members: readonly ScopeReferences[];
  readonly visit: readonly VisitSite[];
}

/**
 * What a step IS, and what decides whether it runs.
 *
 * Both come off the schema rather than off a keyword list: the variant is the
 * `oneOf` / `anyOf` branch whose REQUIRED keys the step carries, and the
 * predicate is the field annotated as one. A composer that declares a step body
 * of its own is therefore described in its own words, and nothing here knows
 * that `while` exists. A boot list's entry is a union of the same kind (a gated
 * reference, an invoke step), so its rows are described by the same reading.
 *
 * A step matching several branches takes the FIRST — in a `oneOf` more than one
 * match is a manifest the checker rejects, and guessing among them would be a
 * second opinion on a question the checker already answers.
 */
export function classifyStep(
  step: Record<string, unknown>,
  itemSchema: Record<string, any> | undefined,
  rootSchema: Record<string, any>,
): { variant?: string; variantLabel?: string; predicate?: string; predicateField?: string } {
  if (!itemSchema) return {};
  const matched = matchedVariant(step, itemSchema, rootSchema);
  const variant = matched?.variant;
  const variantLabel = matched?.label;

  let predicate: string | undefined;
  let predicateField: string | undefined;
  for (const [key, propSchema] of propertySchemas(itemSchema)) {
    const role = topologyRoleOf(propSchema);
    if (role !== "predicate" && role !== "discriminator") continue;
    const written = expressionSource(step[key]);
    if (written !== undefined) {
      predicate = written;
      predicateField = key;
      break;
    }
  }
  return {
    ...(variant ? { variant } : {}),
    ...(variantLabel ? { variantLabel } : {}),
    ...(predicate ? { predicate, predicateField } : {}),
  };
}

/** The `oneOf` / `anyOf` branch a step matches: the first whose required keys it carries. */
function matchedVariant(
  step: Record<string, unknown>,
  itemSchema: Record<string, any>,
  rootSchema: Record<string, any>,
): { variant: string; label?: string; schema: Record<string, any> } | undefined {
  const branches = [
    ...(Array.isArray(itemSchema.oneOf) ? itemSchema.oneOf : []),
    ...(Array.isArray(itemSchema.anyOf) ? itemSchema.anyOf : []),
  ];
  for (const raw of branches) {
    const branch = resolveLocalRef(raw, rootSchema);
    const required = Array.isArray(branch?.required) ? (branch.required as string[]) : [];
    if (!branch || required.length === 0 || !required.every((key) => step[key] !== undefined)) continue;
    // The keys are what the branch IS; the title is what it is called.
    return {
      variant: [...required].sort().join("+"),
      ...(typeof branch.title === "string" ? { label: branch.title } : {}),
      schema: branch,
    };
  }
  return undefined;
}

/**
 * The step arrays a step's matched grammar variant declares — `branch`, a
 * `branch-list` entry's, a `case-map`'s written keys — whether they are written
 * or not, so an editor knows an empty one exists and where it is written.
 */
function stepBranches(
  step: Record<string, unknown>,
  path: string,
  itemSchema: Record<string, any> | undefined,
  rootSchema: Record<string, any>,
): StepBranch[] {
  const matched = itemSchema ? matchedVariant(step, itemSchema, rootSchema) : undefined;
  if (!matched) return [];
  const out: StepBranch[] = [];
  const add = (at: string, value: unknown): void => {
    out.push({ path: at, empty: !Array.isArray(value) || value.length === 0 });
  };
  const read = (holder: Record<string, unknown>, schema: Record<string, any>, at: string): void => {
    for (const [key, propSchema] of propertySchemas(schema)) {
      const role = topologyRoleOf(propSchema);
      const value = holder[key];
      if (role === "branch") add(appendConcreteKey(at, key), value);
      else if (role === "case-map" && value && typeof value === "object" && !Array.isArray(value)) {
        for (const [caseKey, arr] of Object.entries(value as Record<string, unknown>)) {
          if (Array.isArray(arr)) add(appendConcreteKey(appendConcreteKey(at, key), caseKey), arr);
        }
      } else if (role === "branch-list" && Array.isArray(value)) {
        const entrySchema = resolveLocalRef(propSchema.items, rootSchema);
        if (!entrySchema) continue;
        value.forEach((entry, i) => {
          if (entry && typeof entry === "object") read(entry as Record<string, unknown>, entrySchema, `${appendConcreteKey(at, key)}[${i}]`);
        });
      }
    }
  };
  read(step, matched.schema, path);
  return out;
}

/** A predicate as the author wrote it. A CEL value reaches here as a tagged
 *  sentinel or as an already-compiled node, and the SOURCE is the only part of
 *  either worth showing. */
function expressionSource(value: unknown): string | undefined {
  if (typeof value === "string") return value;
  if (value === null || typeof value !== "object") return undefined;
  const record = value as { source?: unknown; __compiled?: unknown };
  return typeof record.source === "string" ? record.source : undefined;
}


interface StepWalk {
  readonly rootSchema: Record<string, any>;
  readonly itemSchema: Record<string, any> | undefined;
  /** Field-map-style prefix for slots on a step of this list (`steps[]`). */
  readonly slotPrefix: string;
  readonly steps: StepFact[];
  readonly places: StepPlace[];
}

/**
 * The slots a single step's grammar declares, and the places they write.
 *
 * Read from the step ITEM SCHEMA rather than from the reference reach: a step
 * array's items are a step body, where the reach deliberately stops (reaching
 * it would turn every step's `invoke` into a Phase-5 injection site).
 */
function stepSlotsAt(
  path: string,
  step: Record<string, unknown>,
  walk: StepWalk,
): { refSlots: NonNullable<StepGraphNode["refSlots"]>; places: StepPlace[] } {
  const refSlots: NonNullable<StepGraphNode["refSlots"]> = [];
  const places: StepPlace[] = [];
  if (!walk.itemSchema) return { refSlots, places };
  const schemaDefault = schemaDefaultOf(walk.itemSchema);
  for (const [key, propSchema] of propertySchemas(walk.itemSchema)) {
    const slot = readRefSlot(propSchema);
    if (!slot || slot.kinds.length === 0) continue;
    const written = step[key];
    const inline =
      written !== null &&
      typeof written === "object" &&
      !Array.isArray(written) &&
      isInlineDeclaration(written);
    // Every declared slot is recorded, whatever is in it: an empty one is a
    // site an editor can fill, and a declaration written at the site is a real
    // dispatch that emits no edge.
    refSlots.push({
      key,
      path: appendConcreteKey(path, key),
      kinds: slot.kinds,
      uses: possibleUses(slot),
      ...(inline ? { inline: true } : {}),
    });
    const targetName = refTargetName(written);
    if (targetName === undefined) continue;
    const entry: RefFieldEntry = {
      refs: slot.kinds,
      uses: slot.uses,
      isArray: false,
      ...(slot.useCases ? { useCases: slot.useCases } : {}),
      ...(slot.inputs !== undefined ? { inputs: slot.inputs } : {}),
    };
    // The step itself is the enclosing object, so a `use` case map and an
    // `inputs` pointer both resolve against the step's own siblings.
    const { use, unresolved, unresolvedReason, useBy } = resolveUseAtSite(entry, step, key, schemaDefault);
    places.push({
      step: path,
      path: appendConcreteKey(path, key),
      slot: appendConcreteKey(walk.slotPrefix, key),
      toName: targetName,
      written,
      kinds: slot.kinds,
      use,
      ...(useBy !== undefined ? { useBy } : {}),
      ...(unresolved ? { unresolved } : {}),
      ...(unresolvedReason ? { unresolvedReason } : {}),
      ...(slot.inputs !== undefined ? { inputs: slot.inputs } : {}),
      ...(slot.callsCoReferrers ? { callsCoReferrers: slot.callsCoReferrers } : {}),
    });
  }
  return { refSlots, places };
}

/**
 * The single step-array recursion in the analyzer, entered only from a
 * declaration's references walk.
 *
 * A step's position is manifest data, never schema data: no definition declares
 * a next or previous step, and none needs to — order is the written order of the
 * array, and this is a manifest × schema co-traversal, so the array is in hand
 * exactly where steps are found. The schema's whole contribution is to mark an
 * array as a step list and to name the fields that nest further steps
 * (`branch`, `branch-list`, `case-map`).
 */
function walkSteps(steps: unknown[], arrayPath: string, parent: string | undefined, walk: StepWalk): void {
  const dispatchRole = (
    data: unknown,
    role: TopologyRole,
    itemsSchema: Record<string, any> | undefined,
    path: string,
    stepPath: string,
  ): void => {
    if (role === "branch" && Array.isArray(data)) {
      walkSteps(data, path, stepPath, walk);
    } else if (role === "case-map" && data && typeof data === "object" && !Array.isArray(data)) {
      for (const [caseKey, arr] of Object.entries(data as Record<string, unknown>)) {
        if (Array.isArray(arr)) walkSteps(arr, appendConcreteKey(path, caseKey), stepPath, walk);
      }
    } else if (role === "branch-list" && Array.isArray(data)) {
      const entrySchema = resolveLocalRef(itemsSchema, walk.rootSchema);
      if (!entrySchema) return;
      data.forEach((entry, i) => {
        if (!entry || typeof entry !== "object") return;
        for (const [subKey, subSchema] of propertySchemas(entrySchema)) {
          const subRole = topologyRoleOf(subSchema);
          if (!subRole) continue;
          dispatchRole(
            (entry as Record<string, any>)[subKey],
            subRole,
            subSchema.items as Record<string, any> | undefined,
            appendConcreteKey(`${path}[${i}]`, subKey),
            stepPath,
          );
        }
      });
    }
  };

  steps.forEach((step, index) => {
    if (!step || typeof step !== "object" || Array.isArray(step)) return;
    // A bare reference in a step position (`targets: [!ref X]`, or the resolved
    // `{kind, name}` it becomes) is a target, not a step — the visit owns that
    // place. Minting a step here would put ref noise in the step model.
    if (isRefSentinel(step)) return;
    const value = step as Record<string, unknown>;
    if (isPlainRefValue(value)) return;
    const path = `${arrayPath}[${index}]`;
    const { variant, variantLabel, predicate, predicateField } = classifyStep(value, walk.itemSchema, walk.rootSchema);
    const { refSlots, places } = stepSlotsAt(path, value, walk);
    const branches = stepBranches(value, path, walk.itemSchema, walk.rootSchema);
    walk.steps.push({
      path,
      array: arrayPath,
      index,
      step: value,
      ...(typeof value.name === "string"
        ? { name: value.name }
        : emittedStepIdentity(value)
          ? { emitted: stepLabel(value) }
          : {}),
      ...(variant ? { variant } : {}),
      ...(variantLabel ? { variantLabel } : {}),
      ...(predicate ? { predicate, predicateField } : {}),
      ...(parent ? { parent } : {}),
      ...(refSlots.length > 0 ? { refSlots } : {}),
      ...(branches.length > 0 ? { branches } : {}),
    });
    walk.places.push(...places);

    if (!walk.itemSchema) return;
    for (const [key, propSchema] of propertySchemas(walk.itemSchema)) {
      const role = topologyRoleOf(propSchema);
      if (!role) continue;
      dispatchRole(value[key], role, propSchema.items as Record<string, any> | undefined, appendConcreteKey(path, key), path);
    }
  });
}

/** The concrete step path a nested site belongs to, or undefined for a
 *  resource-level site. Longest-prefix match, so a site inside `steps[0].do[1]`
 *  attaches to that step rather than to `steps[0]`. */
function ownerStepOf<S extends { readonly path: string }>(steps: readonly S[], concretePath: string): S | undefined {
  let best: S | undefined;
  for (const step of steps) {
    if (!concretePath.startsWith(`${step.path}.`)) continue;
    if (!best || step.path.length > best.path.length) best = step;
  }
  return best;
}

export interface BuildCallGraphOptions {
  aliases?: AliasResolver;
  aliasesByModule?: Map<string, AliasResolver>;
  /** Whether a `callsCoReferrers` slot's fan-out edges are added. Off for a
   *  library's zone summary: the importer's graph wires the fan-out, once. */
  coReferrers?: boolean;
  /** Whether a module call is an edge. Off where only the references a
   *  declaration writes are asked for. */
  moduleCalls?: boolean;
  /** Every imported library's full documents — the order a library instance's
   *  declarations are read in. */
  libraries?: readonly ModuleDocuments[];
  /** The lookup every reach read takes a named shape through — a running
   *  configuration's view (`AnalysisRegistry.forConfiguration`); the
   *  registry's when omitted. */
  shapes?: NamedShapeLookup;
}

type AliasOptions = Pick<BuildCallGraphOptions, "aliases" | "aliasesByModule" | "shapes">;

/**
 * A resource's definition, resolved in the scope of the module that DECLARED
 * it. A manifest carries the kind as AUTHORED (`Telo.Sequence`), while the
 * registry is keyed canonically (`run.Sequence`), so a raw lookup misses for
 * every alias-form kind — and silently: no step list would be found, and a
 * case map's selector would find no schema `default`.
 */
function definitionIn(
  registry: DefinitionLookup,
  manifest: ResourceManifest,
  options: AliasOptions,
): ResourceDefinition | undefined {
  const direct = registry.resolve(manifest.kind as string);
  if (direct) return direct;
  const scope = moduleAliasScope(manifest.metadata, options.aliases, options.aliasesByModule);
  const canonical = scope?.resolveKind(manifest.kind as string);
  return canonical ? registry.resolve(canonical) : undefined;
}

/** The steps of every step array `manifest`'s kind declares, and the places
 *  they write. */
function stepsOf(
  manifest: ResourceManifest,
  registry: DefinitionLookup,
  options: AliasOptions,
): { steps: StepFact[]; places: StepPlace[] } {
  const steps: StepFact[] = [];
  const places: StepPlace[] = [];
  const schema = registry.effectiveSchemaOf(definitionIn(registry, manifest, options)) as Record<string, any> | undefined;
  if (!schema) return { steps, places };
  for (const [key, propSchema] of propertySchemas(schema)) {
    if (!isStepSlot(propSchema)) continue;
    const value = (manifest as Record<string, unknown>)[key];
    if (!Array.isArray(value)) continue;
    const list = appendConcreteKey("", key);
    walkSteps(value, list, undefined, {
      rootSchema: schema,
      itemSchema: resolveLocalRef(propSchema.items as Record<string, any>, schema),
      slotPrefix: `${list}[]`,
      steps,
      places,
    });
  }
  return { steps, places };
}

/**
 * The members of `scopes`, each walked as its holder reads it — in its holder's
 * module, its own slots reading names in its scope first, its steps and the
 * members of the scopes it declares in turn.
 */
function memberReferences(
  holder: ScopeAddress,
  scopes: readonly DeclaredScope[],
  module: string | undefined,
  registry: DefinitionLookup,
  options: AliasOptions,
): ScopeReferences[] {
  return scopes.map((scope) => {
    const site: ScopeSite = { holder, field: scope.path };
    const members: MemberReferences[] = [];
    for (const manifest of scopeMembers(scope)) {
      if (!manifest.kind) continue;
      const name = manifest.metadata.name;
      const address = scopeAddress(site, name);
      // A member's kind is written in its holder's module, whose alias table the
      // registry reads off `metadata.module`.
      const view =
        module !== undefined && declaringModule(manifest) === undefined
          ? ({ ...manifest, metadata: { ...manifest.metadata, module } } as ResourceManifest)
          : manifest;
      const sites = registry.referenceSites(view, options.aliases, options.aliasesByModule, manifest, options.shapes);
      const ownScopes = declaredScopes(sites);
      const places: ReferencePlace[] = [];
      for (const each of sites) {
        if (each.refs.length === 0) continue;
        const targetName = refTargetName(each.data);
        if (targetName === undefined) continue;
        const { fieldPath, fieldKeys } = each.refs[0]!;
        const entry = siteRefEntry(each);
        const { use, unresolved, unresolvedReason, useBy } = resolveUseAtSite(entry, manifest, each.path, reachDefault(each.refs));
        const within = scopeSiteAt(address, ownScopes, each.keys);
        const alias = referenceAlias(each.data);
        places.push({
          path: each.path,
          slot: fieldPath,
          slotKeys: fieldKeys,
          toName: targetName,
          written: each.data,
          ...(alias !== undefined ? { alias } : {}),
          kinds: entry.refs,
          use,
          ...(useBy !== undefined ? { useBy } : {}),
          ...(unresolved ? { unresolved } : {}),
          ...(unresolvedReason ? { unresolvedReason } : {}),
          ...(entry.inputs !== undefined ? { inputs: entry.inputs } : {}),
          ...(entry.callsCoReferrers ? { callsCoReferrers: entry.callsCoReferrers } : {}),
          ...(within ? { within } : {}),
        });
      }
      const { steps, places: stepPlaces } = stepsOf(manifest, registry, options);
      members.push({
        manifest,
        kind: manifest.kind,
        name,
        view,
        address,
        places,
        steps,
        stepPlaces,
        scopes: ownScopes,
        members: memberReferences(address, ownScopes, module, registry, options),
      });
    }
    return { scope, members };
  });
}

let walkObserver: ((declaration: object, registry: object) => void) | undefined;

/** Observe every declaration's references walk until the returned function is
 *  called. */
export function observeReferenceWalks(listener: (declaration: object, registry: object) => void): () => void {
  walkObserver = listener;
  return () => {
    if (walkObserver === listener) walkObserver = undefined;
  };
}

/** The references walked so far, per registry, by declaration object. */
const referencesMemo = new WeakMap<
  object,
  WeakMap<object, { readonly options: AliasOptions; readonly references: DeclarationReferences }>
>();

/**
 * `manifest`'s outgoing references, unresolved — computed once per declaration
 * object, registry and shape lookup (a configuration's expansion shares its
 * unchanged declarations with the written set), the only entry to the step
 * recursion.
 *
 * Every place where the declaration, its steps or its scope members reference
 * another declaration, each with its path, its target as written, its scope
 * site, the kinds and use of its slot and whether a value-tree scan found it;
 * its steps; and the scopes it declares. What a place reaches is decided by
 * {@link linkReference} alone.
 */
export function declarationReferences(
  manifest: ResourceManifest,
  registry: DefinitionLookup,
  options: AliasOptions = {},
): DeclarationReferences {
  let byDeclaration = referencesMemo.get(registry);
  if (!byDeclaration) referencesMemo.set(registry, (byDeclaration = new WeakMap()));
  const known = byDeclaration.get(manifest);
  const { shapes } = options;
  // Walked through a configuration's shapes, a declaration none of whose kinds
  // reads one apart from the registry reads as the registry's walk does, and
  // is memoized so.
  const readsShapes = (m: ResourceManifest): boolean =>
    shapes !== undefined && registry.kindReadsConfiguredShape(m, options.aliases, options.aliasesByModule, shapes);
  const membersRead = (scopes: readonly ScopeReferences[]): boolean =>
    scopes.some(({ members }) => members.some((member) => readsShapes(member.view) || membersRead(member.members)));
  if (
    known &&
    known.options.aliases === options.aliases &&
    known.options.aliasesByModule === options.aliasesByModule &&
    (known.options.shapes === shapes ||
      (known.options.shapes === undefined && !readsShapes(manifest) && !membersRead(known.references.members)))
  ) {
    return known.references;
  }
  walkObserver?.(manifest, registry);
  const { steps, places: stepPlaces } = stepsOf(manifest, registry, options);
  let holder: ScopeAddress | undefined;
  let scopes: readonly DeclaredScope[] = [];
  let members: ScopeReferences[] = [];
  const visit: VisitSite[] = [];
  // The visitor fires `onScope` before the declaration's reference sites.
  visitManifest(
    [manifest],
    registry,
    {
      onScope: (event) => {
        if (!event.holder) return;
        holder = event.holder;
        scopes = event.scopes;
        members = memberReferences(event.holder, event.scopes, declaringModule(manifest), registry, options);
      },
      onRef: (event) => {
        const nested = event.nested === true;
        const targetName = refTargetName(event.value);
        if (targetName === undefined) {
          visit.push({ path: event.concretePath, nested });
          return;
        }
        // A shape a contract or signature names (`params[0].schema: !ref Money`)
        // sits in no declared slot, but what it states is known: it names a
        // shape, so it is a `schema` reference rather than an unknown one.
        const { use, unresolved, unresolvedReason, useBy }: Pick<
          CallGraphEdge,
          "use" | "unresolved" | "unresolvedReason" | "useBy"
        > =
          nested && isShapeField(manifest, event.concretePath)
            ? { use: ["schema"] }
            : resolveUseAtSite(event.entry, manifest, event.concretePath, reachDefault(event.refs));
        const alias = referenceAlias(event.value);
        visit.push({
          path: event.concretePath,
          nested,
          place: {
            path: event.concretePath,
            slot: event.fieldPath,
            ...(event.fieldKeys ? { slotKeys: event.fieldKeys } : {}),
            toName: targetName,
            written: event.value,
            ...(alias !== undefined ? { alias } : {}),
            kinds: nested ? [] : event.entry.refs,
            use,
            ...(useBy !== undefined ? { useBy } : {}),
            ...(unresolved ? { unresolved } : {}),
            ...(unresolvedReason ? { unresolvedReason } : {}),
            ...(event.entry.inputs !== undefined ? { inputs: event.entry.inputs } : {}),
            ...(event.entry.callsCoReferrers ? { callsCoReferrers: event.entry.callsCoReferrers } : {}),
            ...(event.within ? { within: event.within } : {}),
            ...(nested ? { nested } : {}),
          },
        });
      },
    },
    {
      aliases: options.aliases,
      aliasesByModule: options.aliasesByModule,
      ...(options.shapes ? { shapes: options.shapes } : {}),
      expand: true,
      discoverNestedRefs: true,
    },
  );
  const references: DeclarationReferences = { manifest, steps, stepPlaces, holder, scopes, members, visit };
  const readsAny = readsShapes(manifest) || membersRead(members);
  byDeclaration.set(manifest, {
    options: { aliases: options.aliases, aliasesByModule: options.aliasesByModule, ...(readsAny ? { shapes } : {}) },
    references,
  });
  return references;
}

/** Whether `manifest` is a node of a call graph over a set holding it: a named
 *  instance at module level. */
export function isGraphDeclaration(manifest: ResourceManifest): boolean {
  return (
    !!manifest.metadata?.name &&
    !!manifest.kind &&
    !isKindDocumentOrImport(manifest) &&
    !isScopeMemberDeclaration(manifest)
  );
}

/** How a declaration the linking rule reaches is read. */
export interface LinkReading<T> {
  nameOf(declaration: T): string | undefined;
  moduleOf(declaration: T): string | undefined;
  /** Whether a scope declares it. */
  scoped(declaration: T): boolean;
  manifestOf(declaration: T): ResourceManifest;
}

/** The names the linking rule reads: the scoped rule over some declarations. */
export interface LinkNames<T> {
  locate(name: string, fromModule: string | undefined, within?: ScopeSite): ScopedResolution<T> | undefined;
  declarationsOf(name: string): readonly T[];
  inModule(name: string, module: string | undefined, importPath?: readonly string[]): T | undefined;
}

export interface Linking<T> extends AliasOptions {
  readonly names: LinkNames<T>;
  readonly reading: LinkReading<T>;
}

/**
 * Which place a reference is written at, which decides how its name reads: a
 * declaration's own value (scope first, an import's instance through its alias,
 * a library copy's own instance for a bare name), a scope member's slot (scope
 * first), or a step's slot (an import's instance through its alias, else scope
 * first).
 */
export type PlaceForm = "declaration" | "member" | "step";

/**
 * What a reference place reaches — the ONE linking rule, read by the call graph
 * and by a key's door alike. A bound reference, where its binding locates it,
 * wherever it is read; otherwise scope first, innermost out; through an import
 * alias, that import's instance; a bare name written in one copy of a library
 * imported several times, that copy's own instance. A re-exported copy reached
 * stands for the declaration it re-exports. `writer` is the declaration whose
 * alias table the place is read through, `module` the module its bare names
 * read in.
 */
export function linkReference<T>(
  linking: Linking<T>,
  place: Pick<ReferencePlace, "toName" | "written">,
  writer: ResourceManifest,
  module: string | undefined,
  within: ScopeSite | undefined,
  form: PlaceForm,
): { readonly to?: T; readonly found?: ScopedResolution<T>; readonly bound?: true } {
  const { names, reading } = linking;
  const answering: ReferenceResolver<T> = {
    resolve: (name, fromModule, inScope) => names.locate(name, fromModule, inScope)?.declaration,
    inModule: (name, inModule, importPath) => names.inModule(name, inModule, importPath),
  };
  // The resolution seam's lookup for the value as written: a dependency's copy
  // keeps its `!ref <Alias>.<name>`, read through the alias table of the module
  // that wrote it.
  const written = place.written;
  const reference: ReferenceName | undefined =
    refSentinelTarget(written) ?? (isResolvedReference(written) ? written : undefined);
  const scope = reference ? moduleAliasScope(writer.metadata, linking.aliases, linking.aliasesByModule) : undefined;
  const lookup = reference
    ? referenceLookup(reference, declaringModule(writer), (alias) => scope?.moduleForAlias(alias), undefined, writer)
    : undefined;
  const owned = (to: T | undefined): T | undefined => {
    if (to === undefined) return undefined;
    const name = reading.nameOf(to);
    if (name === undefined) return to;
    return reExportedOwner(reading.manifestOf(to), names.declarationsOf(name), reading.manifestOf) ?? to;
  };
  const linked = (to: T | undefined, found?: ScopedResolution<T>) => {
    const owner = owned(to);
    return { ...(owner !== undefined ? { to: owner } : {}), ...(found ? { found } : {}) };
  };
  if (lookup?.by === "bound") return { ...linked(answerLookup(lookup, answering)), bound: true };
  /** The declaration a reference through an import alias reaches, where that
   *  import's module is imported as several instances; undefined anywhere else. */
  const instanceThrough = (): T | undefined => {
    if (lookup?.by !== "imported") return undefined;
    const declared = names.declarationsOf(lookup.name).filter((d) => reading.moduleOf(d) === lookup.module);
    if (declared.length === 0) return undefined;
    // The alias names the module, so a bare-name lookup — same module first —
    // would land on a same-named resource of the referring module instead.
    if (declared.length === 1) return declared[0];
    return answerLookup(lookup, answering);
  };
  if (form === "step") {
    return linked(instanceThrough() ?? names.locate(place.toName, module, within)?.declaration);
  }
  const found = names.locate(place.toName, module, within);
  if (form === "member") return linked(found?.declaration, found);
  /** The declaration of `found`'s name in the writer's own module instance,
   *  where the writer is one copy of a library imported as several. */
  const ownInstance = (): T | undefined => {
    const path = importPathOf(writer);
    const own = declaringModule(writer);
    const declaration = found?.declaration;
    if (!path || declaration === undefined || reading.scoped(declaration) || reading.moduleOf(declaration) !== own) {
      return undefined;
    }
    return names.inModule(reading.nameOf(declaration)!, own, path);
  };
  return linked(instanceThrough() ?? ownInstance() ?? found?.declaration, found);
}

/**
 * Build the call graph for one manifest set, by LINKING the references of its
 * declarations ({@link declarationReferences}).
 *
 * Reference discovery is the facts'. Reach sites are Phase-5 injection sites
 * and stamped `injected`; step slots are read from the step item schema,
 * because they sit behind local `$ref`s the field map does not descend; and
 * the value-tree scan catches a `!ref` anywhere else — with no declared `use`,
 * read conservatively. Inline declarations in `x-telo-scope` arrays become
 * scoped nodes with edges of their own. Every declaration's step places come
 * first, in declaration order, then every declaration's visit — its scope
 * members' places and its own, as the visit meets them — then module calls and
 * the co-referrer fan-out.
 */
export function buildCallGraph(
  resources: ResourceManifest[],
  registry: DefinitionLookup,
  options: BuildCallGraphOptions = {},
): CallGraph {
  const nodes = new Map<string, CallGraphNode>();
  const edges: CallGraphEdge[] = [];
  const stepsByOwner = new Map<string, StepGraphNode[]>();
  const stepEdgesByPath = new Map<string, CallGraphEdge>();
  const aliasOptions: AliasOptions = {
    aliases: options.aliases,
    aliasesByModule: options.aliasesByModule,
    ...(options.shapes ? { shapes: options.shapes } : {}),
  };
  const referencesOf = (manifest: ResourceManifest) => declarationReferences(manifest, registry, aliasOptions);

  for (const manifest of resources) {
    if (!isGraphDeclaration(manifest)) continue;
    const node: ResourceGraphNode = {
      type: "resource",
      id: nodeIdFor(manifest),
      kind: manifest.kind,
      name: manifest.metadata.name as string,
      manifest,
    };
    if (nodes.has(node.id)) continue;
    nodes.set(node.id, node);
  }
  const topLevel = [...nodes.values()] as ResourceGraphNode[];
  const names = new ScopedNameResolver(topLevel, NODE_READING);
  const linking: Linking<ResourceGraphNode> = {
    names,
    reading: {
      nameOf: (node) => node.name,
      moduleOf: (node) => declaringModule(node.manifest),
      scoped: (node) => !!node.scoped,
      manifestOf: (node) => node.manifest,
    },
    ...aliasOptions,
  };
  /** The edges a bound reference placed, which no scope re-resolves. */
  const boundEdges = new Set<CallGraphEdge>();

  // --- step nodes ---
  const addSteps = (
    node: ResourceGraphNode,
    steps: readonly StepFact[],
    places: readonly StepPlace[],
    writer: ResourceManifest,
    module: string | undefined,
    within?: ScopeSite,
  ): void => {
    const collected: StepGraphNode[] = [];
    for (const fact of steps) {
      const step: StepGraphNode = {
        type: "step",
        id: `${node.id}#${fact.path}`,
        owner: node.id,
        path: fact.path,
        array: fact.array,
        index: fact.index,
        step: fact.step,
      };
      if (fact.name !== undefined) step.name = fact.name;
      else if (fact.emitted !== undefined) step.emitted = fact.emitted;
      if (fact.variant) step.variant = fact.variant;
      if (fact.variantLabel) step.variantLabel = fact.variantLabel;
      if (fact.predicate) {
        step.predicate = fact.predicate;
        step.predicateField = fact.predicateField;
      }
      if (fact.parent !== undefined) step.parent = `${node.id}#${fact.parent}`;
      if (fact.refSlots) step.refSlots = [...fact.refSlots];
      if (fact.branches) step.branches = [...fact.branches];
      nodes.set(step.id, step);
      collected.push(step);
    }
    for (const place of places) {
      const edge: CallGraphEdge = {
        from: `${node.id}#${place.step}`,
        toName: place.toName,
        slot: place.slot,
        path: place.path,
        use: place.use,
      };
      const { to } = linkReference(linking, place, writer, module, within, "step");
      if (to) edge.to = to.id;
      if (within) edge.within = within;
      if (place.useBy !== undefined) edge.useBy = place.useBy;
      if (place.unresolved) edge.unresolved = place.unresolved;
      if (place.unresolvedReason) edge.unresolvedReason = place.unresolvedReason;
      if (place.inputs !== undefined) edge.inputs = place.inputs;
      if (place.callsCoReferrers) edge.callsCoReferrers = place.callsCoReferrers;
      edges.push(edge);
      if (referenceBindingOf(place.written)) boundEdges.add(edge);
      stepEdgesByPath.set(`${node.id}\0${edge.path}`, edge);
    }
    if (collected.length > 0) stepsByOwner.set(node.id, collected);
  };

  for (const node of topLevel) {
    const references = referencesOf(node.manifest);
    addSteps(node, references.steps, references.stepPlaces, node.manifest, declaringModule(node.manifest));
  }

  /** Re-resolve `ownerId`'s step edges against the scopes it declares. */
  const rescopeStepEdges = (
    ownerId: string,
    holder: ScopeAddress,
    scopes: readonly DeclaredScope[],
    module: string | undefined,
  ): void => {
    for (const [key, edge] of stepEdgesByPath) {
      if (!key.startsWith(`${ownerId}\0`) || boundEdges.has(edge)) continue;
      const within = scopeSiteAtPath(holder, scopes, edge.path);
      if (within) edge.within = within;
      const found = names.locate(edge.toName, module, within);
      if (!found?.address.scope) continue;
      edge.to = found.declaration.id;
      edge.scoped = true;
    }
  };

  /**
   * Every member of `scopes` as a node of its own — ONE per member, keyed by
   * its scope site (`<owner>#with#<kind>/<name>`), the declaration-site identity
   * the zones correlate on — with its own reference and step edges, resolved
   * scope first, and the members of the scopes it declares in turn. A member is
   * reached through its holder whether or not the set also holds it as a
   * declaration: an editor's projection holds only top-level documents.
   * Excluded from init ordering (created when the scope opens).
   */
  const declareScopedMembers = (
    ownerId: string,
    holder: ScopeAddress,
    scopes: readonly ScopeReferences[],
    module: string | undefined,
  ): boolean => {
    const declared: Array<{ node: ResourceGraphNode; site: ScopeSite; references: MemberReferences }> = [];
    for (const { scope, members: written } of scopes) {
      const site: ScopeSite = { holder, field: scope.path };
      const members: ResourceGraphNode[] = [];
      for (const references of written) {
        const node: ResourceGraphNode = {
          type: "resource",
          id: `${ownerId}#${scope.path}#${resourceId(references.kind, references.name)}`,
          kind: references.kind,
          name: references.name,
          manifest: references.manifest,
          scoped: true,
          scopeOwner: ownerId,
          scopeSite: scope.path,
          scopeRegions: scope.regions,
        };
        if (nodes.has(node.id)) continue;
        nodes.set(node.id, node);
        members.push(node);
        declared.push({ node, site, references });
      }
      names.declareScope(site, members);
    }
    for (const { node, site, references } of declared) {
      // The scoped resource's own ref slots, at its concrete sites.
      for (const place of references.places) {
        const edge: CallGraphEdge = {
          from: node.id,
          toName: place.toName,
          slot: place.slot,
          slotKeys: place.slotKeys,
          path: place.path,
          use: place.use,
        };
        if (place.within) edge.within = place.within;
        const { to, found, bound } = linkReference(linking, place, references.view, module, place.within, "member");
        if (to) edge.to = to.id;
        if (found?.address.scope || (bound && to?.scoped)) edge.scoped = true;
        if (place.useBy !== undefined) edge.useBy = place.useBy;
        if (place.unresolved) edge.unresolved = place.unresolved;
        if (place.unresolvedReason) edge.unresolvedReason = place.unresolvedReason;
        if (place.inputs !== undefined) edge.inputs = place.inputs;
        if (place.callsCoReferrers) edge.callsCoReferrers = place.callsCoReferrers;
        edges.push(edge);
      }
      // Its step arrays too, resolved scope-local first.
      addSteps(node, references.steps, references.stepPlaces, references.view, module, site);
      if (declareScopedMembers(node.id, references.address, references.members, module)) {
        rescopeStepEdges(node.id, references.address, references.scopes, module);
      }
    }
    return declared.length > 0;
  };

  // --- edges ---
  // A declaration's scopes are declared to the resolver before any edge they
  // qualify is added.
  for (const source of resources) {
    if (!isGraphDeclaration(source)) continue;
    const references = referencesOf(source);
    const sourceId = nodeIdFor(source);
    const sourceModule = declaringModule(source);
    if (references.holder) {
      // Even a scope declaring nothing yet is where its regions' names read.
      declareScopedMembers(sourceId, references.holder, references.members, sourceModule);
      // The owner's own step edges were emitted before this scope was seen, so
      // their names resolved module-level. Re-resolve them now that the scope
      // exists, so a step's `invoke: !ref X` with X declared in `with:` reaches
      // the scoped node, never a same-named module-level shadow.
      rescopeStepEdges(sourceId, references.holder, references.scopes, sourceModule);
    }
    for (const site of references.visit) {
      // A site inside a step was already emitted by the step walk, which reads
      // the step item schema directly. When the REACH also reaches it —
      // `Telo.Application`'s inline `targets[].invoke`, unlike a
      // `Telo.Sequence` step body's `steps[].invoke` — the site is a Phase-5
      // injection site, and the existing step edge is stamped so the
      // init-order projection keeps it.
      if (ownerStepOf(stepsByOwner.get(sourceId) ?? [], site.path)) {
        if (!site.nested) {
          const stepEdge = stepEdgesByPath.get(`${sourceId}\0${site.path}`);
          if (stepEdge) stepEdge.injected = true;
        }
        continue;
      }
      const place = site.place;
      if (!place) continue;
      const edge: CallGraphEdge = {
        from: sourceId,
        toName: place.toName,
        slot: place.slot,
        ...(place.slotKeys ? { slotKeys: place.slotKeys } : {}),
        path: place.path,
        use: place.use,
      };
      const { to, found, bound } = linkReference(linking, place, source, sourceModule, place.within, "declaration");
      if (to) edge.to = to.id;
      if (place.useBy !== undefined) edge.useBy = place.useBy;
      if (place.unresolved) edge.unresolved = place.unresolved;
      if (place.unresolvedReason) edge.unresolvedReason = place.unresolvedReason;
      if (place.inputs !== undefined) edge.inputs = place.inputs;
      if (place.callsCoReferrers) edge.callsCoReferrers = place.callsCoReferrers;
      if (place.alias !== undefined) edge.alias = place.alias;
      if (site.nested) edge.nested = true;
      else edge.injected = true;
      if (found?.address.scope || (bound && to?.scoped)) edge.scoped = true;
      if (place.within) edge.within = place.within;
      edges.push(edge);
    }
  }

  // --- module calls ---
  // Resolved as the kernel binds them: through `Self` or the module's own name
  // among the declaring module's own resources, never a `with:` scope's;
  // through an alias to the import, whose export this graph does not follow.
  const callNames = moduleCallNamesByModule(resources);
  const rootModules = new Set<string>();
  for (const manifest of resources) {
    const identity = isModuleKind(manifest.kind as string) ? moduleIdentityOfDocument(manifest) : undefined;
    if (identity !== undefined) rootModules.add(identity);
  }
  const moduleKeyOf = (manifest: ResourceManifest): string => {
    const key = declaringModuleKey(manifest);
    return rootModules.has(key) ? ROOT_MODULE_KEY : key;
  };
  const callees = new ScopedNameResolver(topLevel, {
    nameOf: (node) => node.name,
    moduleOf: (node) => moduleKeyOf(node.manifest),
    importPathOf: (node) => importPathOf(node.manifest),
  });
  for (const node of options.moduleCalls === false ? [] : [...nodes.values()]) {
    if (node.type !== "resource" || node.scoped) continue;
    const module = moduleKeyOf(node.manifest);
    const ownNames = module === ROOT_MODULE_KEY ? rootModules : new Set([module]);
    for (const { path, call } of moduleCallSites(
      node.manifest,
      moduleCallNamesOf(callNames, node.manifest),
    )) {
      const dot = call.indexOf(".");
      const receiver = call.slice(0, dot);
      const own = receiver === SELF_ALIAS || ownNames.has(receiver);
      const toName = own ? call.slice(dot + 1) : call;
      const edge: CallGraphEdge = {
        from: node.id,
        toName,
        slot: path,
        path,
        use: ["dependency"],
        moduleCall: true,
      };
      const callee = own ? (callees.inModule(toName, module, importPathOf(node.manifest)) ?? callees.inModule(toName, module)) : undefined;
      // A re-exported copy stands for the declaration it re-exports.
      const target = callee && (reExportedOwner(callee.manifest, names.declarationsOf(callee.name), (n) => n.manifest) ?? callee);
      if (target) edge.to = target.id;
      edges.push(edge);
    }
  }

  let domainsMemo: ReturnType<typeof lifetimeDomains> | undefined;
  const domainsOf = () => (domainsMemo ??= lifetimeDomains(resources, nodes, options.libraries));
  if (options.coReferrers !== false) {
    edges.push(
      ...coReferrerEdges(
        domainsOf,
        edges,
        (node) => {
          const definition = definitionIn(registry, node.manifest, aliasOptions);
          return definition ? canonicalKindOf(definition) : undefined;
        },
        (kind) => registry.resolve(kind),
      ),
    );
  }

  const fromIndex = new Map<string, CallGraphEdge[]>();
  const toIndex = new Map<string, CallGraphEdge[]>();
  const push = (index: Map<string, CallGraphEdge[]>, key: string, edge: CallGraphEdge): void => {
    const bucket = index.get(key);
    if (bucket) bucket.push(edge);
    else index.set(key, [edge]);
  };
  for (const edge of edges) {
    push(fromIndex, edge.from, edge);
    if (edge.to) push(toIndex, edge.to, edge);
  }

  const graph: CallGraph = {
    nodes,
    edges,
    edgesFrom: (id) => fromIndex.get(id) ?? [],
    edgesTo: (id) => toIndex.get(id) ?? [],
    // Both accessors take a name with no module, so both answer for the one
    // declaration that name has — and, where a flattened set has several, the
    // first in declaration order. A caller that must tell two apart holds a
    // node id, which carries the module.
    resource: (kind, name) =>
      (nodes.get(resourceId(kind, name)) as ResourceGraphNode | undefined) ??
      names.declarationsOf(name).find((n) => n.kind === kind),
    resourceByName: (name, fromModule) => names.resolve(name, fromModule),
    steps: (ownerId) => stepsByOwner.get(ownerId) ?? [],
    controlEdges: () => edges.filter(reachesTarget),
    lifetimeDomainOf: (id) => domainsOf().domainOf(id),
  };
  buildObserver?.(resources, registry, options, graph);
  return graph;
}

/**
 * The `call` edges every `callsCoReferrers` slot adds: one from the slot's
 * holder to each co-referrer of its target, read by the shared definition over
 * the tree of the target's lifetime domain ({@link lifetimeDomains}); a node no
 * instance of the tree holds is no co-referrer.
 */
function coReferrerEdges(
  domainsOf: () => ReturnType<typeof lifetimeDomains>,
  edges: readonly CallGraphEdge[],
  kindOf: (node: ResourceGraphNode) => string | undefined,
  resolve: (kind: string) => ResourceDefinition | undefined,
): CallGraphEdge[] {
  const calling = edges.filter((edge) => edge.callsCoReferrers && edge.to);
  if (calling.length === 0) return [];

  const written = new Map<string, Map<string, string>>();
  for (const edge of edges) {
    if (!edge.to || edge.nested || edge.moduleCall) continue;
    let byPath = written.get(edge.from);
    if (!byPath) written.set(edge.from, (byPath = new Map()));
    if (!byPath.has(edge.path)) byPath.set(edge.path, edge.to);
  }

  const domains = domainsOf();
  const searches = new Map<string, CoReferrerSearch<ResourceGraphNode, string>>();
  const searchFor = (domain: string): CoReferrerSearch<ResourceGraphNode, string> | undefined => {
    let search = searches.get(domain);
    if (!search) {
      const root = domains.roots.get(domain);
      if (!root) return undefined;
      search = new CoReferrerSearch<ResourceGraphNode, string>(
        root,
        { kindOf, targetAt: (node, call) => written.get(node.id)?.get(pointerToPath(call.slot)) },
        resolve,
      );
      searches.set(domain, search);
    }
    return search;
  };
  const out: CallGraphEdge[] = [];
  for (const edge of calling) {
    // The co-referrers of the domain its target lives in.
    const search = searchFor(domains.domainOf(edge.to!)?.key ?? APP_DOMAIN);
    for (const coReferrer of search?.of(edge.callsCoReferrers!, edge.to!) ?? []) {
      if (coReferrer.id === edge.from) continue;
      out.push({
        from: edge.from,
        toName: coReferrer.name,
        to: coReferrer.id,
        slot: edge.slot,
        ...(edge.slotKeys ? { slotKeys: edge.slotKeys } : {}),
        path: edge.path,
        use: ["call"],
        coReferrer: true,
      });
    }
  }
  return out;
}

export const APP_DOMAIN = "";

/**
 * The lifetime domains of a set's module-scope resource nodes, over the
 * module-instance tree its imports — scope members' included — describe: the
 * application's (the root, its imports, every `shared` library wherever first
 * reached) and one per scoped `Telo.Import` (its instance and the isolated ones
 * beneath it). Each domain's co-referrer tree holds an instance's nodes — a
 * library's those stamped with its `metadata.importPath`, or unstamped when the
 * library has one instance — in the order its documents are read.
 */
export function lifetimeDomains(
  resources: readonly ResourceManifest[],
  nodes: ReadonlyMap<string, CallGraphNode>,
  libraries: readonly ModuleDocuments[] | undefined,
): {
  roots: Map<string, CoReferrerInstance<ResourceGraphNode>>;
  domainOf(nodeId: string): LifetimeDomain | undefined;
  /** Every domain an instance holding node `nodeId` lives in: more than one
   *  only over a set holding every option, where two options import one
   *  library at one place beneath different scoped imports. */
  domainsOf(nodeId: string): LifetimeDomain[];
} {
  const { tree, rootModules } = moduleInstanceTreeOfSet(resources);
  const ownerKey = (module: string | undefined) =>
    module === undefined || rootModules.has(module) ? ROOT_INSTANCE : module;
  const instances = instancesOf(tree);
  const pathKey = (module: string, path: readonly string[]) => `${module}\0${path.join("/")}`;
  // Over a set holding every option, two instances may share a module and a path.
  const byPath = new Map<string, ModuleInstance<ImportDocument>[]>();
  const firstOf = new Map<string, ModuleInstance<ImportDocument>>();
  for (const instance of instances) {
    const key = pathKey(instance.module, instance.path);
    const list = byPath.get(key);
    if (list) list.push(instance);
    else byPath.set(key, [instance]);
    if (!firstOf.has(instance.module)) firstOf.set(instance.module, instance);
  }
  const groups = new Map<ModuleInstance<ImportDocument>, ResourceGraphNode[]>();
  const instancesOfNode = new Map<string, ModuleInstance<ImportDocument>[]>();
  for (const node of nodes.values()) {
    if (node.type !== "resource" || node.scoped) continue;
    const module = ownerKey(declaringModule(node.manifest));
    const stamped = module !== ROOT_INSTANCE ? importPathOf(node.manifest) : undefined;
    const path = stamped ?? firstOf.get(module)?.path;
    const held = path === undefined ? undefined : byPath.get(pathKey(module, path));
    if (!held) continue;
    instancesOfNode.set(node.id, held);
    for (const instance of held) {
      const group = groups.get(instance);
      if (group) group.push(node);
      else groups.set(instance, [node]);
    }
  }

  // A library's declarations in the order its documents are read: forwarded
  // copies and stand-ins enter the set at different points.
  const rank = new Map<string, number>();
  for (const library of libraries ?? []) {
    library.manifests.forEach((m, index) => {
      const meta = m.metadata as { source?: unknown; sourceLine?: unknown } | undefined;
      rank.set(`${library.module}\0${String(meta?.source)}\0${String(meta?.sourceLine)}`, index);
    });
  }
  const ordered = (module: string, declarations: ResourceGraphNode[]): ResourceGraphNode[] => {
    if (module === ROOT_INSTANCE || rank.size === 0) return declarations;
    let last = -1;
    const keyed = declarations.map((node, index) => {
      const meta = node.manifest.metadata as { source?: unknown; sourceLine?: unknown } | undefined;
      const found = rank.get(`${module}\0${String(meta?.source)}\0${String(meta?.sourceLine)}`);
      if (found !== undefined) last = found;
      return { node, rank: found ?? last, index };
    });
    return keyed.sort((a, b) => a.rank - b.rank || a.index - b.index).map(({ node }) => node);
  };

  // Each instance's domain: a scoped import starts one, a shared library is the
  // application's wherever it is reached, anything else is its importer's.
  const domain = new Map<ModuleInstance<ImportDocument>, LifetimeDomain | undefined>();
  const assign = (instance: ModuleInstance<ImportDocument>, inherited: LifetimeDomain | undefined): void => {
    const via = instance.via;
    const own = via?.shared
      ? undefined
      : instance.holders.length > 0
        ? {
            key: pathKey(instance.module, instance.path),
            alias: via!.alias,
            holders: instance.holders,
            field: via!.field ?? "",
            ...(via!.source !== undefined ? { source: via!.source } : {}),
          }
        : inherited;
    domain.set(instance, own);
    for (const child of instance.imports) assign(child, own);
  };
  assign(tree, undefined);

  const coInstances = new Map<ModuleInstance<ImportDocument>, CoReferrerInstance<ResourceGraphNode>>();
  const instanceOf = (instance: ModuleInstance<ImportDocument>): CoReferrerInstance<ResourceGraphNode> => {
    const known = coInstances.get(instance);
    if (known) return known;
    const mine = domain.get(instance)?.key;
    const built: CoReferrerInstance<ResourceGraphNode> = {
      key: `${instance.module}\0${instance.path.join("/")}`,
      declarations: ordered(instance.module, groups.get(instance) ?? []),
      imports: instance.imports.filter((child) => domain.get(child)?.key === mine).map(instanceOf),
    };
    coInstances.set(instance, built);
    return built;
  };
  const roots = new Map<string, CoReferrerInstance<ResourceGraphNode>>();
  const app = instanceOf(tree);
  roots.set(APP_DOMAIN, app);
  for (const instance of instances) {
    if (instance === tree || !instance.importer) continue;
    const own = domain.get(instance);
    const parent = domain.get(instance.importer);
    if (own?.key === parent?.key) continue;
    // A shared library first reached beneath a scoped import is the
    // application's, at its first reach.
    if (own === undefined) (app.imports as CoReferrerInstance<ResourceGraphNode>[]).push(instanceOf(instance));
    else roots.set(own.key, instanceOf(instance));
  }
  return {
    roots,
    domainOf: (nodeId) => {
      const held = instancesOfNode.get(nodeId);
      return held ? domain.get(held[0]!) : undefined;
    },
    domainsOf: (nodeId) => {
      const out = new Map<string, LifetimeDomain>();
      for (const instance of instancesOfNode.get(nodeId) ?? []) {
        const own = domain.get(instance);
        if (own && !out.has(own.key)) out.set(own.key, own);
      }
      return [...out.values()];
    },
  };
}

/**
 * The declaration a re-exported copy (`forwardedExport` under a module other
 * than its `declaringModule`) stands for, among `sameNamed` — the declarations
 * sharing its name: of the declaring module, the same file, the instance whose
 * import path extends the copy's — when exactly one does. A copy with no import
 * path stands for an instance of a module imported once, whatever its own path.
 * Undefined for anything else.
 */
export function reExportedOwner<T>(
  copy: ResourceManifest,
  sameNamed: readonly T[],
  manifestOf: (candidate: T) => ResourceManifest,
): T | undefined {
  const meta = copy.metadata as
    | { module?: string; declaringModule?: string; source?: string; forwardedExport?: boolean }
    | undefined;
  if (!meta?.forwardedExport || !meta.declaringModule || meta.declaringModule === meta.module) return undefined;
  const stamped = importPathOf(copy);
  const own = stamped ?? [];
  const owners = sameNamed.filter((candidate) => {
    const manifest = manifestOf(candidate);
    const m = manifest.metadata as { module?: string; source?: string } | undefined;
    if (manifest === copy || m?.module !== meta.declaringModule || m?.source !== meta.source) return false;
    const path = importPathOf(manifest) ?? [];
    return (path.length > own.length || stamped === undefined) && own.every((segment, i) => path[i] === segment);
  });
  return owners.length === 1 ? owners[0] : undefined;
}

/** The import alias a ref site's value is written through, `Self` excluded. */
function referenceAlias(value: unknown): string | undefined {
  const alias = refSentinelTarget(value)?.alias ?? (isResolvedReference(value) ? value.alias : undefined);
  return typeof alias === "string" && alias !== "Self" ? alias : undefined;
}

/** The target resource NAME a ref site's value carries. Both written forms reach
 *  here: an unresolved `!ref <name>` sentinel and the resolved reference
 *  `resolveRefSentinels` rewrites it into. */
function refTargetName(value: unknown): string | undefined {
  // An edge's target is taken VERBATIM — the scoped name resolver
  // are what resolve it, and a cross-module `Alias.name` is a target this graph
  // legitimately carries unresolved. That is this pass's reduction over the
  // shared parse, not a second reading of the tag.
  const sentinel = refSentinelTarget(value);
  // A family member's edge reaches the family: one box, whichever member.
  if (sentinel) return sentinel.indexes.length > 0 ? sentinel.name : sentinel.source;
  if (!isResolvedReference(value)) return undefined;
  // Qualified like the `!ref` it was resolved from, so a bare-name lookup never
  // lands on a same-named resource of the referring module.
  return value.alias !== undefined && value.alias !== "Self" ? `${value.alias}.${value.name}` : value.name;
}

export interface ProjectToPairsOptions {
  /** Keep only edges whose use satisfies this. Omit to keep every edge. */
  keepUse?: (use: RefUse[]) => boolean;
  /** Also include edges that are NOT injection sites (step slots behind a
   *  `$ref`, value-tree-discovered refs). Default false — see below. */
  includeNonInjected?: boolean;
}

/**
 * Unique `(from, to)` pairs, dropping slot identity and `use`. The projection
 * the init-order consumer needs — the only consumer for which the distinction
 * between two parallel edges genuinely does not matter.
 *
 * **Only injection sites order boot, and that is a property of the SITE, never
 * of the node kind.** A site the reference reach reaches is a Phase-5
 * injection site: the kernel puts the live instance into the field before
 * `init()`, so the target must be constructed first — and that is as true for
 * `Telo.Application`'s inline `targets[].invoke` (a step-declared slot the
 * reach reaches, its `items` being a reference slot) as for a resource-level
 * `connection:`. A step slot in a step body and a value-tree-discovered ref
 * resolve at dispatch instead, so their targets need only exist by the time
 * the step runs. An earlier
 * revision keyed this on node kind and silently dropped boot targets' inline
 * invoke edges from init order — the regression this comment exists to prevent.
 * A module call orders boot for the injection site's reason: the kernel binds
 * it when the caller is created, so the callee is constructed first.
 *
 * Scoped nodes take no part at all: a `with:`-scoped resource is created when
 * the scope opens, and an edge into a scope is the owner's runtime business.
 */
export function projectToPairs(
  graph: CallGraph,
  options: ProjectToPairsOptions = {},
): Map<string, Set<string>> {
  const out = new Map<string, Set<string>>();
  for (const [id, node] of graph.nodes) {
    if (node.type === "resource" && !node.scoped) out.set(id, new Set());
  }
  for (const edge of graph.edges) {
    if (!edge.to) continue;
    if (!edge.injected && !edge.moduleCall && !options.includeNonInjected) continue;
    if (options.keepUse && !options.keepUse(edge.use)) continue;
    const from = graph.nodes.get(edge.from);
    const to = graph.nodes.get(edge.to);
    if (to?.type === "resource" && to.scoped) continue;
    let ownerId: string;
    if (from?.type === "step") ownerId = from.owner;
    else if (from?.type === "resource" && from.scoped) continue;
    else ownerId = edge.from;
    out.get(ownerId)?.add(edge.to);
  }
  return out;
}

/**
 * Where `manifest` references another declaration, as the edges leaving its
 * node and its steps' nodes leave it, in edge order — its steps' slots, then
 * every reference its value holds outside them; a scope member it declares
 * reaches from its own node, a module call is no reference — each with the
 * kinds the slot there accepts, none where no slot is declared. A scope
 * member's places are read off it as off a top-level declaration. A projection
 * of its references ({@link declarationReferences}); no graph is built.
 */
export function referencePlacesOf(
  manifest: ResourceManifest,
  registry: DefinitionLookup,
  options: AliasOptions = {},
): { readonly path: string; readonly kinds: readonly string[] }[] {
  if (!manifest.metadata?.name || !manifest.kind || isKindDocumentOrImport(manifest)) return [];
  const references = declarationReferences(manifest, registry, options);
  const out = new Map<string, readonly string[]>();
  for (const place of references.stepPlaces) if (!out.has(place.path)) out.set(place.path, place.kinds);
  for (const site of references.visit) {
    if (!site.place || ownerStepOf(references.steps, site.path) || out.has(site.path)) continue;
    out.set(site.path, site.place.kinds);
  }
  return [...out].map(([path, kinds]) => ({ path, kinds }));
}

/**
 * Every reference slot naming `manifest`: the resource declaring the slot and
 * its concrete path. A module call and a step's dispatch are not such slots.
 */
export function referrerSlotsOf(
  graph: CallGraph,
  manifest: ResourceManifest,
): Array<{ manifest: ResourceManifest; path: string }> {
  const out: Array<{ manifest: ResourceManifest; path: string }> = [];
  for (const edge of graph.edgesTo(nodeIdFor(manifest))) {
    if (edge.moduleCall || edge.coReferrer) continue;
    const from = graph.nodes.get(edge.from);
    if (!from || from.type !== "resource") continue;
    out.push({ manifest: from.manifest, path: edge.path });
  }
  return out;
}

/** A resource-level place a declaration's visit emits: what a referrer is read
 *  off — never a step's dispatch, a module call or a co-referrer fan-out. */
export interface ReferrerEntry {
  /** The declaration the call graph's edge leaves: the declaration, or the
   *  scope member writing the place. */
  readonly referrer: ResourceManifest;
  readonly place: ReferencePlace;
  readonly form: "declaration" | "member";
  /** The declaration whose alias table the place is read through. */
  readonly writer: ResourceManifest;
  /** The module its bare names read in. */
  readonly module: string | undefined;
  /** Its place among the declaration's edges. */
  readonly seq: number;
}

/**
 * Every resource-level place the visit of `references`' declaration emits, in
 * edge order: its scope members' places as the visit meets them, then its own
 * outside its steps. `earlier` are the declarations of the same node id read
 * before it, as a call graph over a set holding them all reads them: the first
 * is the node, whose steps its places are read against, and their members are
 * declared first.
 */
export function referrerEntries(
  references: DeclarationReferences,
  earlier: readonly DeclarationReferences[] = [],
): ReferrerEntry[] {
  const out: ReferrerEntry[] = [];
  const declared = new Set<string>();
  const replay = (owner: string, scopes: readonly ScopeReferences[], module: string | undefined, record: boolean): void => {
    const taken: Array<{ id: string; member: MemberReferences }> = [];
    for (const { scope, members } of scopes) {
      for (const member of members) {
        const id = `${owner}#${scope.path}#${resourceId(member.kind, member.name)}`;
        if (declared.has(id)) continue;
        declared.add(id);
        taken.push({ id, member });
      }
    }
    for (const { id, member } of taken) {
      if (record) {
        for (const place of member.places) {
          out.push({ referrer: member.manifest, place, form: "member", writer: member.view, module, seq: out.length });
        }
      }
      replay(id, member.members, module, record);
    }
  };
  const ownerId = nodeIdFor(references.manifest);
  for (const each of earlier) if (each.holder) replay(ownerId, each.members, declaringModule(each.manifest), false);
  const module = declaringModule(references.manifest);
  if (references.holder) replay(ownerId, references.members, module, true);
  const node = earlier[0] ?? references;
  for (const site of references.visit) {
    if (!site.place || ownerStepOf(node.steps, site.path)) continue;
    out.push({
      referrer: node.manifest,
      place: site.place,
      form: "declaration",
      writer: references.manifest,
      module,
      seq: out.length,
    });
  }
  return out;
}

/**
 * The steps a call graph over `group` gives `manifest`, read off the
 * references of the declaration holding it — its own, or its top-level
 * holder's for a scope member — with no graph built: none where the graph
 * would hold no node for it.
 */
export function declarationStepsIn(
  manifest: ResourceManifest,
  group: readonly ResourceManifest[],
  registry: DefinitionLookup,
  options: AliasOptions = {},
): readonly StepFact[] {
  let top = manifest;
  let depth = 0;
  for (let member = scopeMemberOf(top); member; member = scopeMemberOf(top)) {
    top = member.holder;
    depth++;
  }
  if (!isGraphDeclaration(top)) return [];
  const id = nodeIdFor(top);
  const sameId = group.filter((m) => isGraphDeclaration(m) && nodeIdFor(m) === id);
  if (!sameId.includes(top)) return [];
  if (depth === 0) return sameId[0] === manifest ? declarationReferences(manifest, registry, options).steps : [];
  // A member is a node where the graph declares it: its holders' members in
  // the order the visit declares them, one per member id.
  const declared = new Set<string>();
  const find = (owner: string, scopes: readonly ScopeReferences[]): MemberReferences | undefined => {
    const taken: Array<{ id: string; member: MemberReferences }> = [];
    for (const { scope, members } of scopes) {
      for (const member of members) {
        const memberId = `${owner}#${scope.path}#${resourceId(member.kind, member.name)}`;
        if (declared.has(memberId)) continue;
        declared.add(memberId);
        taken.push({ id: memberId, member });
      }
    }
    for (const each of taken) {
      if (each.member.manifest === manifest) return each.member;
      const inner = find(each.id, each.member.members);
      if (inner) return inner;
    }
    return undefined;
  };
  for (const each of sameId) {
    const references = declarationReferences(each, registry, options);
    const found = references.holder ? find(id, references.members) : undefined;
    if (found) return found.steps;
  }
  return [];
}

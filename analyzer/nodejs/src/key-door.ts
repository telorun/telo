/**
 * The DOOR: how a key's environment answers the requests of the builders that
 * judge one CEL site — the only way a fact that depends on a configuration
 * reaches the judgement.
 *
 * A key's environment holds the site's own declaration projected at the key's
 * witness and every declaration its classes cover, each normalized there
 * (`key-parts.ts`), over the shared layer of the declarations no configuration
 * the key is judged for varies (`doorCare`): the kept configurations for a key
 * some configuration holds — its care set — and the whole space for a key a
 * branch no configuration takes reads. The door answers a request from those
 * two layers, and only where the key's classes say the answer is the same
 * wherever the key holds:
 *  - **by name** — answered when every declaration of the name is invariant,
 *    out of view or the site's own, when a class covers the name whole, when a
 *    read by name holds every declaration of it as the places its reader reads,
 *    or when one covers both what a reference to it resolves to and the region
 *    read there. A name no declaration present at the witness answers to is
 *    answered absent only under the presence class. Anything else is refused.
 *  - **named enumeration** — answered when no declaration the key does not
 *    cover could join the set, or from the class covering it; otherwise refused.
 *
 * A refusal is an internal error naming the site and the request: a read the
 * key does not capture, which would otherwise be a verdict over what some other
 * configuration happens to hold.
 *
 * Browser-safe.
 */
import { printedModuleName } from "./kind-spelling.js";
import type { NamedShapeLookup } from "./schema-reference.js";
import type { ResourceManifest } from "@telorun/sdk";
import type { KeyCoverage } from "./cel-site-solve.js";
import {
  isAlternatives,
  takenAt,
  type ConditionedDeclaration,
  type ConditionedExpansion,
  type World,
} from "./conditioned-expansion.js";
import type { ChoiceReading, ReadValue, StandInConstruct } from "./choice-reading.js";
import type { ModuleRead } from "./decision-reads.js";
import type { ConditionedNameIndex } from "./conditioned-name-index.js";
import {
  isModuleInstanceDeclaration,
  type DeclarationRequests,
  type ForwardEntry,
  type NameRequests,
  type ReferringSlot,
} from "./declaration-requests.js";
import type { DecidedInput, InputNarrowing } from "./kernel-globals.js";
import { isKindDocument } from "./kind-declaration.js";
import { analysisOrder, type SharedLayer } from "./key-parts.js";
import {
  declarationReferences,
  isGraphDeclaration,
  linkReference,
  nodeIdFor,
  referrerEntries,
  type DeclarationReferences,
  type Linking,
  type ReferrerEntry,
} from "./call-graph.js";
import type { DefinitionLookup } from "./definition-registry.js";
import type { AliasResolver } from "./alias-resolver.js";
import { isScopeMemberDeclaration } from "./scope-members.js";
import { scopeAddress } from "./scope-address.js";
import { resolutionOver, type NameResolution } from "./reference-resolution.js";
import { FALSE, TRUE, type Condition } from "./presence-condition.js";
import { resolveScopedName, type ScopedNameResolver } from "./scoped-name-resolver.js";
import { referredIdentityOf } from "./referred-identity.js";
import { pathText } from "./template-expansion.js";

/**
 * A request a key's door cannot answer: a read no class of the key covers.
 * `missing` names the declarations the answer is read from, where they can be
 * named: held whole beside the key they answer it, and what the key judges
 * holds only where each is as it is at the witness ({@link holdingBeyond}).
 */
export class DoorRefusal extends Error {
  constructor(
    site: string,
    request: string,
    readonly missing: readonly ConditionedDeclaration[] = [],
  ) {
    super(`internal: the environment of CEL site ${site} was asked ${request}, which no class of its key covers.`);
    this.name = "DoorRefusal";
  }
}

/**
 * `judge` over `coverage`, a door's refusal answered by holding what it names
 * whole and judging again: what a key's classes do not foresee narrows where
 * its verdict holds, never what it finds. `beyond` is what was held so. A
 * refusal naming nothing further is thrown.
 */
export function holdingBeyond<T>(
  coverage: KeyCoverage,
  /** Every declaration sharing a name with one of `missing`: a name is held
   *  with all it may resolve to. */
  named: (name: string) => readonly ConditionedDeclaration[],
  isView: (declaration: ConditionedDeclaration) => boolean,
  judge: (coverage: KeyCoverage, beyond: ReadonlySet<ConditionedDeclaration>) => T,
): { readonly result: T; readonly beyond: readonly ConditionedDeclaration[] } {
  const beyond = new Set<ConditionedDeclaration>();
  let held = coverage;
  for (;;) {
    try {
      return { result: judge(held, beyond), beyond: [...beyond] };
    } catch (error) {
      if (!(error instanceof DoorRefusal)) throw error;
      const before = beyond.size;
      for (const declaration of error.missing) {
        const name = declaration.manifest.metadata?.name;
        for (const each of isView(declaration) || typeof name !== "string" ? [declaration] : named(name)) beyond.add(each);
        beyond.add(declaration);
      }
      if (beyond.size === before) throw error;
      const names = new Set(coverage.names);
      const parts = new Map(coverage.parts);
      for (const declaration of beyond) {
        const name = declaration.manifest.metadata?.name;
        if (isView(declaration) || typeof name !== "string") parts.set(declaration, [[]]);
        else names.add(name);
      }
      held = { ...coverage, names, parts };
    }
  }
}

/** Whether a value of the union holds a choice anywhere inside it. */
export function holdsChoice(value: unknown): boolean {
  if (isAlternatives(value)) return true;
  if (value === null || typeof value !== "object") return false;
  return (Array.isArray(value) ? value : Object.values(value)).some(holdsChoice);
}

/** Whether an instance declaration written with no choice holds a cut point
 *  (`KeyParts.holdsCutPoint`): a choice its normalization writes. */
export type CutPointHolder = (declaration: ConditionedDeclaration) => boolean;

/** Whether `declaration` holds a choice its normalization writes: a cut point
 *  of an instance declaration. A kind or module document is read whole by
 *  every key, through the enumerations a door answers without a cover. */
function holdsCut(declaration: ConditionedDeclaration, cuts: CutPointHolder | undefined): boolean {
  return cuts !== undefined && isModuleInstanceDeclaration(declaration.manifest) && cuts(declaration);
}

/** The declarations of the union no configuration varies: declared in every
 *  configuration, with no choice inside — none written, and, read through
 *  `cuts`, no cut point its normalization writes. */
export function invariantDeclarations(union: ConditionedExpansion, cuts?: CutPointHolder): ReadonlySet<ConditionedDeclaration> {
  const out = new Set<ConditionedDeclaration>();
  for (const declaration of union.declarations) {
    if (declaration.condition === TRUE && !holdsChoice(declaration.manifest) && !holdsCut(declaration, cuts)) out.add(declaration);
  }
  return out;
}

/**
 * What a key's door holds fixed, read over the configurations the key is
 * judged for: the declarations and forward views the same in every one of
 * them, and the declarations none of them holds.
 */
export interface DoorCare {
  readonly invariant: ReadonlySet<ConditionedDeclaration>;
  readonly outOfView: ReadonlySet<ConditionedDeclaration>;
}

/**
 * The door's care over `care`, the configurations kept: a declaration or view
 * declared throughout them whose every choice takes one option throughout them,
 * and that holds no cut point `cuts` reads, is invariant, one declared in none
 * of them is out of view. Without `care`, the whole space a branch no
 * configuration takes is read in: a declaration is invariant only where no
 * choice is written in it and no cut point held, and none is out of view.
 */
export function doorCare(union: ConditionedExpansion, care?: Condition, cuts?: CutPointHolder): DoorCare {
  if (care === undefined) return { invariant: invariantDeclarations(union, cuts), outOfView: new Set() };
  const { space } = union;
  const decided = (value: unknown): boolean => {
    if (isAlternatives(value)) {
      const option = value.options.find((each) => space.implies(care, each.condition));
      return option !== undefined && (!option.present || decided(option.value));
    }
    if (value === null || typeof value !== "object") return true;
    return (Array.isArray(value) ? value : Object.values(value)).every(decided);
  };
  const invariant = new Set<ConditionedDeclaration>();
  const outOfView = new Set<ConditionedDeclaration>();
  for (const declaration of [...union.declarations, ...union.views]) {
    if (space.and(declaration.condition, care) === FALSE) outOfView.add(declaration);
    else if (space.implies(care, declaration.condition) && decided(declaration.manifest) && !holdsCut(declaration, cuts)) {
      invariant.add(declaration);
    }
  }
  return { invariant, outOfView };
}

/** What one key's door reads: the union, its witness, and what it covers. */
export interface DoorScope {
  /** The site the environment judges, for a refusal to name. */
  readonly site: string;
  readonly union: ConditionedExpansion;
  readonly names: ConditionedNameIndex;
  readonly witness: World;
  readonly coverage: KeyCoverage;
  /** What the door holds fixed at the witness. */
  readonly care: DoorCare;
  /** The site's own declaration, where the key holds it whole. */
  readonly own?: ConditionedDeclaration;
  /** The site's own declaration, where the key holds it as the region the
   *  site is judged on: what a reference naming it reads is held there. */
  readonly region?: ConditionedDeclaration;
  /** The forward views whose sites the environment judges together, each held
   *  whole: what a reference naming one reads is held there. */
  readonly together?: ReadonlySet<ConditionedDeclaration>;
}

const namesOfSets = new WeakMap<ReadonlySet<ConditionedDeclaration>, ReadonlySet<unknown>>();
function namesOf(declarations: ReadonlySet<ConditionedDeclaration>): ReadonlySet<unknown> {
  let known = namesOfSets.get(declarations);
  if (!known) namesOfSets.set(declarations, (known = new Set([...declarations].map((d) => d.manifest.metadata?.name))));
  return known;
}

/** The declarations keeping the door from standing for every configuration the
 *  key holds in, beside the site's own: each declaration of the union it does
 *  not hold whole that is neither invariant nor out of view — one it holds only
 *  as the regions a reference reads included. */
function uncovered(scope: DoorScope): ConditionedDeclaration[] {
  return scope.union.declarations.filter((d) => {
    const name = d.manifest.metadata?.name;
    return !(
      d.unreachable ||
      d === scope.own ||
      scope.care.invariant.has(d) ||
      scope.care.outOfView.has(d) ||
      (typeof name === "string" && scope.coverage.names.has(name))
    );
  });
}

function coversName(scope: DoorScope, name: unknown): boolean {
  if (typeof name !== "string") return false;
  const { coverage } = scope;
  if (coverage.names.has(name) || coverage.named.has(name)) return true;
  if (!coverage.outcomes.has(name)) return false;
  // A declaration a reference resolves to, held as the regions read in it —
  // or, where the reference resolves to nothing, none of the name is there.
  if (scope.region?.manifest.metadata?.name === name || (scope.together && namesOf(scope.together).has(name))) return true;
  if ([...coverage.parts.keys()].some((d) => d.manifest.metadata?.name === name)) return true;
  const { space } = scope.union;
  const { assignment, forcing } = scope.witness;
  return scope.names.declarationsNamed(name).every((d) => !takenAt(space, d.condition, d.path, assignment, forcing));
}

/** Whether the door answers a by-name request for `name`. */
export function answersName(scope: DoorScope, name: string): boolean {
  const declared = scope.names.declarationsNamed(name);
  if (declared.every((d) => d === scope.own || scope.care.invariant.has(d) || scope.care.outOfView.has(d))) return true;
  if (coversName(scope, name)) return true;
  // Absent wherever the key holds: the presence class says so.
  const { space } = scope.union;
  const { assignment, forcing } = scope.witness;
  return scope.coverage.presence && declared.every((d) => !takenAt(space, d.condition, d.path, assignment, forcing));
}

/** Whether the key holds every declaration named `name` whole — a named
 *  shape it reads as its class holds it, never through the places a reader
 *  reads in it. */
export function holdsWhole(scope: DoorScope, name: string): boolean {
  const declared = scope.names.declarationsNamed(name);
  if (declared.every((d) => d === scope.own || scope.care.invariant.has(d) || scope.care.outOfView.has(d))) return true;
  return scope.coverage.names.has(name);
}

/** Whether the key holds the content of the declarations named `name` — what a
 *  `resources` record lists as an entry holding no member where it does not,
 *  and what the exit audit refuses a read of. The one test of both: an inert
 *  entry is known by this, never by its node's shape. */
export function holdsContentOf(scope: DoorScope, name: string): boolean {
  return answersName({ ...scope, coverage: { ...scope.coverage, presence: false } }, name);
}

function guardName(scope: DoorScope, name: string, request: string): void {
  if (!answersName(scope, name)) throw new DoorRefusal(scope.site, `${request} '${name}'`, scope.names.declarationsNamed(name));
}

/** What one key's environment holds: its own declarations, normalized, over
 *  the shared layer every key reads beneath them (`key-parts.ts`). */
export interface DoorLayers {
  /** The key's own manifests, in analysis order. */
  readonly own: readonly ResourceManifest[];
  /** Name resolution over both layers. */
  readonly names: ScopedNameResolver<ResourceManifest>;
  readonly shared: SharedLayer;
  /** The shared layer's manifests the key's own stand in for: a template
   *  definition's, its body as the key's witness decides it. */
  readonly hidden: ReadonlySet<ResourceManifest>;
}

const sharedKinds = new WeakMap<SharedLayer, { list: readonly ResourceManifest[]; held: ReadonlySet<ResourceManifest> }>();

/** The kind documents of a shared layer, listed once. */
function sharedKindDocuments(shared: SharedLayer): { list: readonly ResourceManifest[]; held: ReadonlySet<ResourceManifest> } {
  let known = sharedKinds.get(shared);
  if (!known) {
    const list = shared.manifests.filter((m) => isKindDocument(m));
    sharedKinds.set(shared, (known = { list, held: new Set(shared.manifests) }));
  }
  return known;
}

/** Every manifest of both layers, in analysis order — for a request reading
 *  the whole application. */
function everything(layers: DoorLayers): readonly ResourceManifest[] {
  const own = new Set(layers.own);
  return [...layers.own, ...layers.shared.manifests.filter((m) => !own.has(m) && !layers.hidden.has(m))].sort(analysisOrder);
}

/** The by-name requests over both layers, each refused for a name the door
 *  does not answer. A scope member is read inside the declaration holding it,
 *  so it is answered from that declaration. */
function doorNames(layers: DoorLayers, scope: DoorScope): NameRequests {
  const inner = layers.names;
  return {
    resolve: (name, fromModule, within, accept) => {
      if (!inner.scopeMember(name, within)) guardName(scope, name, "for the declaration named");
      return inner.resolve(name, fromModule, within, accept);
    },
    locate: (name, fromModule, within, accept) => {
      if (!inner.scopeMember(name, within)) guardName(scope, name, "for the declaration named");
      return inner.locate(name, fromModule, within, accept);
    },
    scopeMember: (name, within) => inner.scopeMember(name, within),
    declarationsOf: (name) => {
      guardName(scope, name, "for every declaration named");
      return inner.declarationsOf(name);
    },
    inModule: (name, module, importPath) => {
      guardName(scope, name, "for the declaration of a module named");
      return inner.inModule(name, module, importPath);
    },
  };
}

/** What a key's door reads of a declaration's referrers beyond the
 *  references its layers write: the declaration one written inline is written
 *  in, and the forward views of the union carrying a referrer's reference
 *  forward — each read where the union holds it, never built. */
export interface DoorForwards {
  /** The declaration of the key `m` was drawn out of, if any. */
  parentOf(m: ResourceManifest): ResourceManifest | undefined;
  /** The body entry `m` is a forward view of, for a view the key holds. */
  entryOf(m: ResourceManifest): ForwardEntry | undefined;
  /** The slot a consumer writes `m` in, for one drawn out of a forward view
   *  that holds what the consumer wrote. Refused, as every answer below is,
   *  where the key does not hold the declaration answering. */
  consumerSlotOf(m: ResourceManifest): ReferringSlot | undefined;
  /** The forward views carrying the reference at `path` of `referrer`
   *  forward, each as the innermost declaration of it holding it. */
  viewsOf(referrer: ResourceManifest, path: string): readonly ReferringSlot[];
  /** Whether `m` is a consumer's own declaration a forward view of the key
   *  holds with the value it forwards: what it references, the consumer's
   *  document says. */
  isConsumersOwn(m: ResourceManifest): boolean;
  /** The views a body or a mapping aims a reference to `m` in, `m` itself one. */
  viewsAimedAt(m: ResourceManifest): readonly ReferringSlot[];
  /** Where the declaration a forward view was built from writes what `m`
   *  holds at `path` (`DeclarationRequests.forwardedFrom`). */
  forwardedFrom(m: ResourceManifest, path: string): ReferringSlot | undefined;
}

/** The slot of the declaration `m` is written in holding it, for one drawn
 *  out of a declaration of the key — never a step's dispatch target, which
 *  is identified by name. */
function writtenInOf(m: ResourceManifest, forwards: DoorForwards): ReferringSlot | undefined {
  const origin = (m.metadata as { xTeloOrigin?: { keysFromParent?: readonly (string | number)[]; stepTarget?: true } } | undefined)
    ?.xTeloOrigin;
  if (!origin?.keysFromParent || origin.stepTarget) return undefined;
  const parent = forwards.parentOf(m);
  return parent ? { manifest: parent, path: pathText(origin.keysFromParent) } : undefined;
}

/** How a door answers the slots referencing a declaration: over its layers,
 *  through its guarded names. */
export type DoorReferrers = (layers: DoorLayers, names: NameRequests, m: ResourceManifest) => readonly ReferringSlot[];

/** What a shared layer's referrers are found by: every resource-level place
 *  its declarations write, by the name each names, and its declarations by
 *  node id — built once per shared layer. */
interface ReferrerIndex {
  readonly registry: DefinitionLookup;
  readonly byName: ReadonlyMap<string, readonly IndexedEntry[]>;
  readonly byId: ReadonlyMap<string, readonly ResourceManifest[]>;
  readonly position: ReadonlyMap<ResourceManifest, number>;
}

interface OwnIndex {
  readonly position: ReadonlyMap<ResourceManifest, number>;
  readonly byId: ReadonlyMap<string, readonly ResourceManifest[]>;
  readonly byName: ReadonlyMap<string, readonly IndexedEntry[]>;
}

interface IndexedEntry {
  readonly declaration: ResourceManifest;
  readonly entry: ReferrerEntry;
}

const referrerIndexes = new WeakMap<SharedLayer, ReferrerIndex>();
const entriesByName = new WeakMap<DeclarationReferences, ReadonlyMap<string, readonly ReferrerEntry[]>>();

/** The name a place names, its import alias set aside. */
const namedBy = (toName: string): string => toName.slice(toName.indexOf(".") + 1);

/** `references`' resource-level places by the name each names. */
function entriesOf(references: DeclarationReferences): ReadonlyMap<string, readonly ReferrerEntry[]> {
  let known = entriesByName.get(references);
  if (!known) {
    const out = new Map<string, ReferrerEntry[]>();
    for (const entry of referrerEntries(references)) {
      const name = namedBy(entry.place.toName);
      const list = out.get(name);
      if (list) list.push(entry);
      else out.set(name, [entry]);
    }
    entriesByName.set(references, (known = out));
  }
  return known;
}

/**
 * The slots referencing a declaration, answered from the references of the
 * declarations a door holds — each a fact of its declaration, computed once —
 * and never from a call graph: the candidates naming it, from the shared
 * layer's index (less what the key's own declarations stand in for) and the
 * key's own declarations, each confirmed by the linking rule over the door's
 * guarded names. Resource-level places only, as a call graph's referrers are;
 * referrers in analysis order, places within one in edge order.
 */
export function doorReferrers(
  defs: DefinitionLookup,
  options: { readonly aliases?: AliasResolver; readonly aliasesByModule?: Map<string, AliasResolver> },
): DoorReferrers {
  const referencesOf = (m: ResourceManifest) => declarationReferences(m, defs, options);
  const indexOf = (shared: SharedLayer): ReferrerIndex => {
    const known = referrerIndexes.get(shared);
    if (known && known.registry === defs) return known;
    const byName = new Map<string, IndexedEntry[]>();
    const byId = new Map<string, ResourceManifest[]>();
    const position = new Map<ResourceManifest, number>();
    shared.manifests.forEach((declaration, i) => {
      position.set(declaration, i);
      if (!isGraphDeclaration(declaration)) return;
      const id = nodeIdFor(declaration);
      const same = byId.get(id);
      if (same) same.push(declaration);
      else byId.set(id, [declaration]);
      for (const [name, entries] of entriesOf(referencesOf(declaration))) {
        const list = byName.get(name) ?? [];
        for (const entry of entries) list.push({ declaration, entry });
        byName.set(name, list);
      }
    });
    const index: ReferrerIndex = { registry: defs, byName, byId, position };
    referrerIndexes.set(shared, index);
    return index;
  };
  /** The key's own declarations, by position, by node id and by the names
   *  their places name: read once per key. */
  const ownIndexes = new WeakMap<readonly ResourceManifest[], OwnIndex>();
  const ownIndexOf = (list: readonly ResourceManifest[]): OwnIndex => {
    const known = ownIndexes.get(list);
    if (known) return known;
    const position = new Map<ResourceManifest, number>();
    const byId = new Map<string, ResourceManifest[]>();
    const byName = new Map<string, IndexedEntry[]>();
    list.forEach((declaration, i) => {
      position.set(declaration, i);
      if (!isGraphDeclaration(declaration)) return;
      const id = nodeIdFor(declaration);
      const same = byId.get(id);
      if (same) same.push(declaration);
      else byId.set(id, [declaration]);
      for (const [name, entries] of entriesOf(referencesOf(declaration))) {
        const list = byName.get(name) ?? [];
        for (const entry of entries) list.push({ declaration, entry });
        byName.set(name, list);
      }
    });
    const index = { position, byId, byName };
    ownIndexes.set(list, index);
    return index;
  };
  return (layers, names, m) => {
    const name = m.metadata?.name;
    if (typeof name !== "string") return [];
    const index = indexOf(layers.shared);
    const { position: own, byId: ownById, byName: ownByName } = ownIndexOf(layers.own);
    const held = (d: ResourceManifest) => !own.has(d) && !layers.hidden.has(d);
    const candidates: Array<{ declaration: ResourceManifest; entry: ReferrerEntry; tie: number }> = [];
    for (const { declaration, entry } of index.byName.get(name) ?? []) {
      if (held(declaration)) candidates.push({ declaration, entry, tie: layers.own.length + index.position.get(declaration)! });
    }
    for (const { declaration, entry } of ownByName.get(name) ?? []) candidates.push({ declaration, entry, tie: own.get(declaration)! });
    if (candidates.length === 0) return [];
    // Both layers in analysis order, the key's own first among equals.
    candidates.sort((a, b) => analysisOrder(a.declaration, b.declaration) || a.tie - b.tie || a.entry.seq - b.entry.seq);

    // A declaration sharing its node id with one read before it reads as the
    // call graph reads it: after the earlier ones, their node standing for it.
    const tieOf = (d: ResourceManifest) => own.get(d) ?? layers.own.length + index.position.get(d)!;
    const earlierOf = (declaration: ResourceManifest): ResourceManifest[] => {
      const id = nodeIdFor(declaration);
      const same = [...(ownById.get(id) ?? []), ...(index.byId.get(id) ?? []).filter(held)];
      if (same.length < 2) return [];
      same.sort((a, b) => analysisOrder(a, b) || tieOf(a) - tieOf(b));
      return same.slice(0, same.indexOf(declaration));
    };
    const linking = doorLinking(names, options);
    const target = nodeIdFor(m);
    const out: ReferringSlot[] = [];
    const regrouped = new Map<ResourceManifest, readonly ReferrerEntry[] | undefined>();
    for (const { declaration, entry: indexed } of candidates) {
      if (!regrouped.has(declaration)) {
        const earlier = earlierOf(declaration);
        regrouped.set(declaration, earlier.length > 0 ? referrerEntries(referencesOf(declaration), earlier.map(referencesOf)) : undefined);
      }
      const read = regrouped.get(declaration);
      const entry = read ? read.find((each) => each.place === indexed.place) : indexed;
      if (!entry) continue;
      const { to } = linkReference(linking, entry.place, entry.writer, entry.module, entry.place.within, entry.form);
      if (to === undefined || isScopeMemberDeclaration(to) || nodeIdFor(to) !== target) continue;
      out.push({ manifest: entry.referrer, path: entry.place.path });
    }
    return out;
  };
}

/** The linking rule's names over a door's guarded names: at module level, the
 *  declarations a call graph holds as nodes, one per node id. */
function doorLinking(
  names: NameRequests,
  options: { readonly aliases?: AliasResolver; readonly aliasesByModule?: Map<string, AliasResolver> },
): Linking<ResourceManifest> {
  const moduleOf = (d: ResourceManifest) => (d.metadata as { module?: string } | undefined)?.module;
  const declarationsOf = (name: string): readonly ResourceManifest[] => {
    const seen = new Set<string>();
    return names.declarationsOf(name).filter((d) => {
      if (!isGraphDeclaration(d)) return false;
      const id = nodeIdFor(d);
      if (seen.has(id)) return false;
      seen.add(id);
      return true;
    });
  };
  return {
    names: {
      locate: (name, fromModule, within) => {
        const member = names.scopeMember(name, within);
        if (member !== undefined) return { declaration: member, address: scopeAddress(within!, name) };
        const declaration = resolveScopedName(declarationsOf(name), moduleOf, fromModule);
        return declaration === undefined ? undefined : { declaration, address: scopeAddress(moduleOf(declaration), name) };
      },
      declarationsOf,
      inModule: (name, module, importPath) => {
        const declared = declarationsOf(name).filter((d) => moduleOf(d) === module);
        if (declared.length <= 1 || importPath === undefined) return declared[0];
        return declared.find((d) => {
          const path = (d.metadata as { importPath?: unknown } | undefined)?.importPath;
          return Array.isArray(path) && path.length === importPath.length && path.every((segment, i) => segment === importPath[i]);
        });
      },
    },
    reading: {
      nameOf: (d) => (typeof d.metadata?.name === "string" ? d.metadata.name : undefined),
      moduleOf,
      scoped: (d) => isScopeMemberDeclaration(d),
      manifestOf: (d) => d,
    },
    ...options,
  };
}

/**
 * Every request a key's environment answers. `referrers` answers the slots
 * referencing a declaration. An enumeration a builder reads per key — what
 * `resources` publishes, the callables — is the key's own declarations, the
 * shared layer standing beneath a lookup by name; one reading the whole
 * application — a catch ladder, the referrers — is both layers, and only where
 * the key's classes cover it.
 */
export function doorRequests(
  layers: DoorLayers,
  scope: DoorScope,
  referrers: DoorReferrers,
  /** Whether a module document varies outside its `targets:`. */
  moduleDocumentsVary: boolean,
  /** What the module documents request answers: each declaring module's
   *  shared globals base, or — read whole — the module documents the key holds. */
  moduleDocuments: readonly ResourceManifest[],
  /** Whether a manifest of the layers is an analysis-only view. */
  analysisOnly: (m: ResourceManifest) => boolean,
  /** The derived named shapes the analysis registered (`DeclarationRequests.derivedShapes`). */
  derivedShapes?: NamedShapeLookup,
  /** What reads a derived shape off a declaration of the layers, given these
   *  requests (`DeclarationRequests.derivedShapeOf`). */
  derivedShapeReader?: (requests: DeclarationRequests) => (declaration: Record<string, any>) => Record<string, any> | undefined,
  /** The referrers read beyond the layers' references. */
  forwards?: DoorForwards,
): DeclarationRequests {
  const names = doorNames(layers, scope);
  let kinds: readonly ResourceManifest[] | undefined;
  let all: readonly ResourceManifest[] | undefined;
  let derivedOf: ((declaration: Record<string, any>) => Record<string, any> | undefined) | undefined;
  const whole = () => (all ??= everything(layers));
  const requests: DeclarationRequests = {
    names,
    kindDocuments: () => {
      if (kinds) return kinds;
      const shared = sharedKindDocuments(layers.shared);
      const extra = layers.own.filter((m) => isKindDocument(m) && !shared.held.has(m));
      const list = layers.hidden.size === 0 ? shared.list : shared.list.filter((m) => !layers.hidden.has(m));
      kinds = extra.length === 0 ? list : [...list, ...extra].sort(analysisOrder);
      return kinds;
    },
    moduleDocuments: () => {
      if (moduleDocumentsVary) throw new DoorRefusal(scope.site, "for the module documents, one of which a choice varies");
      return moduleDocuments;
    },
    published: () => layers.own,
    callables: () => layers.own,
    catchScope: () => {
      const missing = uncovered(scope);
      if (missing.length > 0) throw new DoorRefusal(scope.site, "for every declaration a catch ladder reads", missing);
      return whole();
    },
    referrersOf: (m) => {
      // A declaration written inline is covered as its place in its top-level holder.
      const identity = referredIdentityOf(m, (child) => forwards?.parentOf(child as ResourceManifest));
      if (!(identity !== undefined && scope.coverage.referrers.has(identity))) {
        const missing = uncovered(scope);
        if (missing.length > 0) throw new DoorRefusal(scope.site, `for the declarations referencing '${String(m.metadata?.name)}'`, missing);
      }
      const referring = referrers(layers, names, m);
      if (!forwards) return referring;
      const found = referring.filter((each) => !forwards.isConsumersOwn(each.manifest));
      const same = (a: ReferringSlot, b: ReferringSlot) => a.manifest === b.manifest && a.path === b.path;
      const written = writtenInOf(m, forwards);
      if (written && !found.some((each) => same(each, written))) found.unshift(written);
      const consumer = forwards.consumerSlotOf(m);
      if (consumer && !found.some((each) => same(each, consumer))) found.unshift(consumer);
      for (const view of forwards.viewsAimedAt(m)) if (!found.some((each) => same(each, view))) found.push(view);
      // Each referrer's forward views carrying the reference, and theirs.
      for (let i = 0; i < found.length; i++) {
        for (const view of forwards.viewsOf(found[i]!.manifest, found[i]!.path)) if (!found.some((each) => same(each, view))) found.push(view);
      }
      return found;
    },
    ...(forwards
      ? {
          writtenIn: (m: ResourceManifest) => writtenInOf(m, forwards),
          forwardEntryOf: (m: ResourceManifest) => forwards.entryOf(m),
          forwardedFrom: (m: ResourceManifest, path: string) => forwards.forwardedFrom(m, path),
        }
      : {}),
    declaredInModule: (module) => {
      for (const d of scope.union.declarations) {
        const name = d.manifest.metadata?.name;
        if (typeof name !== "string" || moduleOfManifest(d.manifest) !== module || !isModuleInstanceDeclaration(d.manifest)) continue;
        guardName(scope, name, `for the declarations of module '${printedModuleName(module)}', among them the one named`);
      }
      return whole().filter((m) => moduleOfManifest(m) === module && isModuleInstanceDeclaration(m) && !analysisOnly(m));
    },
    holdsContentOf: (m) => {
      const name = m.metadata?.name;
      return typeof name !== "string" || holdsContentOf(scope, name);
    },
    ...(derivedShapes ? { derivedShapes } : {}),
    ...(derivedShapeReader ? { derivedShapeOf: (declaration) => (derivedOf ??= derivedShapeReader(requests))(declaration) } : {}),
  };
  return requests;
}

function moduleOfManifest(m: ResourceManifest): unknown {
  return (m.metadata as { module?: unknown } | undefined)?.module;
}

/** The resolution seam a builder reading through a reference asks — the
 *  consumer expander's `declarationAt`, a forward view's `fromSelf` — answered
 *  over both layers and refused for a name the door does not answer. */
export function doorResolution(layers: DoorLayers, scope: DoorScope): NameResolution {
  const inner = resolutionOver(layers.names);
  return {
    locate: (name, fromModule, within, accept) => {
      guardName(scope, name, "for what a reference resolves to, named");
      return inner.locate(name, fromModule, within, accept);
    },
    inModule: (name, module, importPath) => {
      guardName(scope, name, "for what a reference resolves to, named");
      return inner.inModule(name, module, importPath);
    },
    declareScope: (site, members) => inner.declareScope(site, members),
  };
}

/** What a witness decides of each module's inputs, for typing: its baseline's.
 *  Forcing takes a branch and decides no input. */
export function narrowingAt(choices: ChoiceReading, witness: World): InputNarrowing {
  return choices.narrowing(witness.assignment);
}

/** The inputs a key's expressions read: each block read whole, and each entry
 *  read by name (`variables.flag`, `needs.databaseAccess`). */
export interface InputReads {
  readonly whole: ReadonlySet<string>;
  readonly entries: ReadonlySet<string>;
}

/** `narrowing` holding only the entries `reads` names: what a key's classes
 *  narrow, laid over its module's globals base. */
export function narrowingOfReads(narrowing: InputNarrowing, reads: InputReads): InputNarrowing {
  const read = (chain: string): boolean => {
    const [block, name] = chain.split(".");
    return reads.whole.has(block!) || reads.entries.has(`${block}.${name}`);
  };
  const entries = (block: string, decided: ReadonlyMap<string, DecidedInput>) =>
    new Map([...decided].filter(([name]) => read(`${block}.${name}`)));
  return (module, importPath) => {
    const decided = narrowing(module, importPath);
    if (!decided) return undefined;
    return {
      variables: entries("variables", decided.variables),
      secrets: entries("secrets", decided.secrets),
      ...(decided.chains ? { chains: new Map([...decided.chains].filter(([chain]) => read(chain))) } : {}),
      ...(decided.present ? { present: new Set([...decided.present].filter(read)) } : {}),
      ...(decided.needs ? { needs: new Map([...decided.needs].filter(([need]) => read(`needs.${need}`))) } : {}),
    };
  };
}

/** The value of `source`, written in `holder`, at a witness: over its
 *  baseline's inputs, which forcing leaves as they are. */
export function valueInAt(
  choices: ChoiceReading,
  witness: World,
): (holder: ResourceManifest, source: string) => ReadValue {
  return (holder, source) => choices.valueIn(holder, source, witness.assignment);
}

/** What a read a template body makes of its module's inputs or needs finds at a
 *  witness, as {@link valueInAt} reads an expression. */
export function readValueInAt(
  choices: ChoiceReading,
  witness: World,
): (runner: ResourceManifest, read: ModuleRead) => ReadValue | undefined {
  return (runner, read) => choices.readValueIn(runner, read, witness.assignment);
}

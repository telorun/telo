/**
 * The `peers:` / `entry` bindings of a referrer rule — a rule's view of the
 * SIBLING declarations a referrer lists beside the one that reached it — and
 * the `coReferrers:` binding of both rule families, the OTHER declarations
 * reaching the same resource through the same slot, whose references resolve by
 * the same rule.
 *
 * A rename marker is wrong only in relation to the *other* declarations a schema
 * lists, and an enum a column names is unlisted only in relation to the same set.
 * A resource rule sees one resource; a referrer rule sees a pair joined by one
 * reference; neither can state a relation between siblings. This is the binding
 * that can: a JSON Pointer naming a collection OF THE REFERRER, resolved.
 *
 * Four decisions carry the design:
 *
 * - **The kind's REACH decides what is a reference, never the value's shape.** A
 *   `{kind, name}` object is what a resolved `!ref` looks like, but it is also
 *   author data that happens to carry two common keys — and sniffing for it would
 *   either resolve such data to an unrelated manifest or abort the binding as
 *   unresolved. The referrer's concrete reference sites are the authority, and
 *   the caller already holds them.
 * - **Entries bind AS WRITTEN, with the references inside them resolved one
 *   level.** A collection's items are not always references — a server's
 *   `mounts:` holds `{mount, prefix}` — so a peer is the declaration where the
 *   entry is a bare `!ref`, and the declaration with its siblings beside it where
 *   it is not. One level only: references inside a resolved declaration stay
 *   references, since a self-referencing foreign key and a mutual pair are both
 *   cycles.
 * - **`self` is excluded by SLOT PATH, not by identity** — exact, cheap, and
 *   correct when the same resource is listed twice. An ARRAY collection excludes
 *   by index and a MAP collection by key, because the concrete path spells them
 *   differently (`tables[2]` versus `tables.orders`) and reading only the first
 *   left every entry of a map judging itself. A `peers:` naming a collection
 *   *other* than the one that reached me excludes nothing, because nothing there
 *   is me.
 * - **A collection is resolved ONCE per referrer and pointer.** A rule evaluates
 *   per entry, so re-resolving and re-cloning the whole collection each time is
 *   quadratic in the number of entries — at the editor's keystroke-time analysis,
 *   and with the rule budget then reporting a correct rule as a defective one.
 *
 * **Nothing the condition does not read can fail a binding.** An entry is bound
 * as written, a reference naming nothing loaded or a kind-only input is a mark
 * in its place (`rule-binding-marks.ts`), and each resolved declaration is
 * recorded as one, with the declaration it binds as its identity; the
 * read-narrowed check (`findDynamicRead`) then judges only what a condition
 * reads — an expression, a mark. A resolved declaration only compared (`==`,
 * `!=`, `in`) is its identity, so what it holds is not read; read whole any
 * other way it is read with everything it holds, since `findDynamicLeaf`
 * otherwise stops at a nested `{kind}`. A `!module-path` inside a resolved
 * declaration compares as written. Only `kind-refused` still fails a binding.
 *
 * **A slot that REFUSES the kind it names binds nothing, and is reported by
 * nothing.** Where a reference resolves to a declaration the slot does not
 * accept, the manifest is already refused at that very slot
 * (`REFERENCE_KIND_MISMATCH`) and a rule reading through it would compare a shape
 * it was never shown — a language slot holding an orientation model, whose
 * declaration carries no `code`. Unlike every other failure here, coverage did
 * not vary invisibly: the resource is refused, so a second diagnostic about the
 * rule's internals would blame the kind's author for the manifest author's
 * mistake. Hence `kind-refused` plus {@link isSilentBindingFailure}, and hence
 * the acceptance rule arriving from the host — the relations it reads and the
 * leniency that makes an undecidable kind acceptable both live there, and a
 * second implementation would eventually refuse what the reference check allows.
 *
 * **One unresolvable peer fails the whole binding**, rather than binding what
 * resolved and dropping the rest. A peer rule's condition is characteristically
 * an existential or a universal over the set (`peers.exists(…)`,
 * `peers.all(…)`), and a partial set answers both of those WRONGLY and silently:
 * dropping the one peer a duplicate check was about turns a violation into a
 * pass. A skip is reported and names the reference that did not resolve; a
 * verdict over a set quietly missing a member is not.
 *
 * Peers-by-kind was rejected rather than deferred: a binding over "every resource
 * of this kind in the analysis" needs no resolution and is unsound, because a
 * physical name is scoped by its namespace and two schema resources over one
 * connection would report a conflict between objects that never meet. The
 * reference collection is what defines the scope.
 *
 * Browser-safe: no Node built-ins.
 */
import type { DeclarationRequests, NameRequests } from "./declaration-requests.js";
import type { LibraryDeclarations } from "./library-declarations.js";
import {
  appendConcreteKey,
  concretePathBelow,
  concretePathOf,
  fieldPathOf,
  joinConcretePath,
  parseConcretePath,
  parseFieldPath,
  type ResourceManifest,
} from "@telorun/sdk";
import { isModulePathSentinel, isNativePathSentinel, isRefSentinel } from "@telorun/templating";
import { refSentinelTarget } from "./ref-sentinel-target.js";
import type { KindResolver } from "./module-alias-scope.js";
import type { DeclaredReach } from "./declared-reach.js";
import type { ReachSite } from "./reach-sites.js";
import { isInjectedDeclaration } from "./resource-input.js";
import {
  dynamicNode,
  findDynamicLeaf,
  pointerSegments,
  pointerToPath,
  resolvePointer,
  type DynamicLeaf,
} from "./resource-rule.js";
import { namedShapeReading } from "./named-shape-reading.js";
import {
  isIterableSchema,
  rulePointerReaches,
  type RulePointerVerdict,
  schemaAtPointer,
  type KindSchemas,
  type RuleShapeLookup,
} from "./validate-resource-rules.js";
import { isInlineDeclaration, isResolvedReference } from "./resolved-reference.js";
import { carryKindTest, markKindTest } from "./rule-kinds.js";
import {
  carryDeclarationMarks,
  declarationIdentityOf,
  manifestDeclarationKey,
  markBoundDeclaration,
  markDeclarationIdentity,
  unboundFailureOf,
  unboundMember,
} from "./rule-binding-marks.js";
import { resolveSlotUseAt } from "./call-graph.js";
import type { RefUse } from "./ref-slot.js";
import type { ReachableSpec } from "./resource-rule.js";
import { walkReachable, type ReachEnv, type ReachableResult } from "./reachable-walk.js";
import { importPathOf, importPathThrough, referenceLookup, scopeReadAt, type ReferenceName } from "./scoped-name-resolver.js";

/**
 * The half of a definition registry both halves below need.
 *
 * Structural, the `ProjectionScope` precedent: a resolver rather than the
 * concrete registry, so this module keeps its own dependencies to the annotation
 * readers and a second host can supply its own.
 */
export interface PeerBinderRegistry {
  effectiveSchema(kind: string): Record<string, any> | undefined;
  resolve(kind: string): { kind?: string; metadata?: { module?: string } } | undefined;
  /** The kinds a slot or filter naming `kind` accepts (`DefinitionRegistry.assignableKinds`). */
  assignableKinds(kind: string): { metadata: { module?: string; name?: unknown } }[];
  declaredReachOf(
    resource: { kind: string; metadata?: { module?: unknown } },
    aliases?: KindResolver,
  ): DeclaredReach | undefined;
  referenceSites(resource: ResourceManifest, aliases?: KindResolver): ReachSite[];
}

/** The alias scope a reference is resolved in: `moduleForAlias` for the
 *  declaration lookup, `resolveKind` for the kind whose reach is read. */
export interface PeerAliasScope {
  moduleForAlias(alias: string): string | undefined;
  resolveKind(kind: string): string | undefined;
}

/**
 * The modules a reference may be written in that the analysis did not load as
 * its own — imported dependencies, of which a consumer holds only the exports.
 * A reference such a module's declaration writes is read in THAT module: its
 * own aliases, and its own declarations, the ones it keeps to itself included.
 */
export interface WritingModules {
  /** True when `module` is an imported dependency's, not an analysed module's. */
  isDependency(module: string): boolean;
  /** The module `alias` names in `module`'s own imports. */
  moduleForAlias(module: string, alias: string): string | undefined;
  /** `module`'s module-level declaration of `name` — exported or internal — of
   *  the instance at `instance` where it is imported as several. */
  declaredIn(module: string, name: string, instance: readonly string[] | undefined): ResourceManifest | undefined;
}

/** What a rule sees for one entry of a referrer's collection. */
export interface PeerBinding {
  /** The collection's other entries, references resolved one level. */
  readonly peers: unknown[];
  /** The referrer's own entry that reached `self`, resolved the same way. Where
   *  the entry is a bare reference this IS the referenced declaration. */
  readonly entry: unknown;
}

/** Why a binding could not be produced — reported rather than dropped, because a
 *  check whose coverage varies invisibly reads as passing. */
export interface PeerBindingFailure {
  /**
   * - `unresolved` — a reference names a declaration this analysis has not
   *   loaded, so the entry would bind to nothing.
   * - `no-collection` — the pointer resolves to something that is not a
   *   collection, absent included.
   * - `dynamic` — a value inside a bound declaration holds a `!cel`, so the
   *   comparison would run against a placeholder.
   * - `unknown-shape` — the referrer's kind is not resolvable here, so which of
   *   its paths hold references is not known.
   * - `kind-only` — a reference names an injected declaration — a library's
   *   `resources:` input or a judgement's target stand-in — known by its kind
   *   alone, so it has no fields to compare.
   * - `kind-refused` — the slot holding the reference does not accept the kind
   *   the declaration is. The resource is already refused at that very slot
   *   (`REFERENCE_KIND_MISMATCH`), so the rule's subject is a shape it was never
   *   shown, and reporting anything about the rule would blame the kind's author
   *   for the manifest author's mistake. Reported by NOTHING — see
   *   {@link isSilentBindingFailure}.
   */
  readonly reason:
    | "unresolved"
    | "no-collection"
    | "dynamic"
    | "unknown-shape"
    | "kind-only"
    | "kind-refused";
  /** Where, in the referrer, for the diagnostic. */
  readonly at: string;
  /** For `dynamic`: the noun phrase naming what sits there, quoted verbatim by
   *  the diagnostic. A `!ref` is never one — it names a declaration, which is
   *  the value a peer rule compares. */
  readonly what?: string;
}

export type PeerBindingResult =
  | { readonly ok: true; readonly binding: PeerBinding }
  | { readonly ok: false; readonly failure: PeerBindingFailure };

/** A reference as it reaches evaluation: the `{kind, name, alias?}` shape Phase
 *  2.5 rewrites a `!ref` into, or the sentinel itself where that pass has not
 *  run (a round-trip view). Both are read, so a rule means one thing whichever
 *  way the host loaded the manifest. */
export interface ReferenceValue extends ReferenceName {
  readonly kind?: string;
}

/** Resolves a reference to the manifest it names, or `undefined` when this
 *  analysis holds no such declaration. `from` is where it is written — the
 *  declaration holding it and the path there — when the binder knows it.
 *  Supplied by the caller, which owns the manifest set and the alias scope. */
export type DeclarationLookup = (
  ref: ReferenceValue,
  from?: { readonly referrer: ResourceManifest; readonly path: string },
) => ResourceManifest | undefined;

/** One concrete reference site of a referrer: the pattern that declares it, and
 *  the kinds that pattern accepts. */
export interface RefSite {
  /** The declared pattern (`tables[]`, `mounts[].mount`). */
  readonly shape: string;
  /** Every kind the slot accepts, unioned. Empty when the slot names none. */
  readonly kinds: readonly string[];
  /** What the declaring resource does with the target at this site, its
   *  case map resolved where it can be (`resolveSlotUseAt`); empty for a slot
   *  that declares none. Absent where the host does not say. */
  readonly uses?: readonly RefUse[];
}

/** What the binder needs from its host. Both halves are the caller's because
 *  only it holds the definition registry and the manifest set. */
export interface PeerBinderEnv {
  readonly declarationOf: DeclarationLookup;
  /** The reference patterns a referrer kind declares (`tables[]`,
   *  `mounts[].mount`, `tables.{}`) — what says whether a collection's entries
   *  hold references at all, whatever one manifest happens to write.
   *  `undefined` when the kind is not resolvable, which binds nothing rather
   *  than guessing. */
  readonly refSlotsOf: (kind: string) => readonly string[] | undefined;
  /** The concrete reference sites of one manifest of that kind (`tables[2]`,
   *  `mounts[1].mount`), each with the pattern declaring it — the authority on
   *  which values ARE references. `undefined` when the kind is not resolvable. */
  readonly refSitesOf: (manifest: ResourceManifest, kind: string) => ReadonlyMap<string, RefSite> | undefined;
  /**
   * Whether a declaration of `declarationKind` satisfies a slot constrained to
   * `slotKinds` — the Liskov question `REFERENCE_KIND_MISMATCH` answers at that
   * site, asked of the host because only it holds the acceptance rule.
   *
   * A rule reading through a slot that REFUSES what it names is a rule shown a
   * subject it was never written for, so the binding fails silently rather than
   * handing the condition a shape with none of the fields it reads. Omitted by a
   * host that cannot decide it, which binds exactly as before.
   */
  readonly slotAccepts?: (
    slotKinds: readonly string[],
    declarationKind: string,
  ) => boolean;
  /** A declaration's kind as `slotAccepts` compares it: canonical, read in the
   *  scope of the module that wrote it. Omitted, the kind as written. */
  readonly kindOf?: (declaration: ResourceManifest) => string | undefined;
  /** A declaration as a rule reads it — each accessor field as its binding
   *  (`rule-declaration-view.ts`). Omitted, a declaration reads as written. */
  readonly viewOf?: (declaration: ResourceManifest) => ResourceManifest;
  /** An inline declaration a referrer holds at a reference site, as a rule
   *  reads it — read in `module`, the referrer's. Omitted, as written. */
  readonly inlineOf?: (declaration: Record<string, unknown>, module: string | undefined) => unknown;
  /** What a `reachable:` walk reads beyond a binding. Omitted, the walk binds
   *  nothing. */
  readonly reach?: ReachEnv;
}

/** True for a binding failure that must be reported by NOTHING: the manifest is
 *  already refused at the very slot the rule would read, so a second diagnostic
 *  about the rule's internals would blame the kind's author for the manifest
 *  author's mistake. Every other reason is coverage that varied invisibly, which
 *  is reported. */
export function isSilentBindingFailure(failure: PeerBindingFailure): boolean {
  return failure.reason === "kind-refused";
}

function isObject(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

const toPointer = (segments: readonly string[]): string =>
  segments.map((segment) => `/${segment.replace(/~/g, "~0").replace(/\//g, "~1")}`).join("");

/** `value` with `replacement` at `segments`, copied along that path only. A
 *  declaration copied on the way is still the declaration it was. */
function replaceAt(value: unknown, segments: readonly string[], replacement: unknown): unknown {
  if (segments.length === 0) return replacement;
  const [head, ...rest] = segments;
  if (Array.isArray(value)) {
    const copy = [...value];
    copy[Number(head)] = replaceAt(copy[Number(head)], rest, replacement);
    copiedFrom.set(copy, writtenOf(value));
    return copy;
  }
  const record = isObject(value) ? value : {};
  const copy = { ...record, [head!]: replaceAt(record[head!], rest, replacement) };
  copiedFrom.set(copy, writtenOf(record));
  carryDeclarationMarks(record, copy);
  carryKindTest(record, copy);
  return copy;
}

/** What a copy {@link replaceAt} or {@link joinReadings} made was first copied from. */
const copiedFrom = new WeakMap<object, object>();
const writtenOf = (value: object): object => copiedFrom.get(value) ?? value;

/** Two readings of one value, each with other references in it resolved, as one
 *  with all of them resolved. */
function joinReadings(earlier: unknown, later: unknown): unknown {
  if (earlier === later || referenceValueOf(later) || unboundFailureOf(earlier)) return earlier;
  const lists = Array.isArray(earlier) && Array.isArray(later) && earlier.length === later.length;
  if (referenceValueOf(earlier) || !(lists || (isObject(earlier) && isObject(later)))) return later;
  const ours = earlier as Record<string, unknown>;
  const theirs = later as Record<string, unknown>;
  // Copies of one value: where only one of them departs from it, that one resolved something.
  const written = writtenOf(ours) === writtenOf(theirs) ? (writtenOf(ours) as Record<string, unknown>) : undefined;
  const copy = (lists ? [] : {}) as Record<string, unknown>;
  for (const key of new Set([...Object.keys(ours), ...Object.keys(theirs)])) {
    if (!(key in theirs) || (written && theirs[key] === written[key])) copy[key] = ours[key];
    else if (!(key in ours) || (written && ours[key] === written[key])) copy[key] = theirs[key];
    else copy[key] = joinReadings(ours[key], theirs[key]);
  }
  copiedFrom.set(copy, writtenOf(ours));
  for (const from of [ours, theirs]) {
    carryDeclarationMarks(from, copy);
    carryKindTest(from, copy);
  }
  return copy;
}

/** The reference a value holds, in either shape, or `undefined`. Read only at a
 *  reference site. */
export function referenceValueOf(value: unknown): ReferenceValue | undefined {
  if (!isObject(value)) return undefined;
  if (isRefSentinel(value)) {
    const target = refSentinelTarget(value);
    if (!target) return undefined;
    return target.alias !== undefined ? { alias: target.alias, name: target.name } : { name: target.name };
  }
  if (isResolvedReference(value)) {
    return {
      name: value.name,
      kind: value.kind,
      ...(value.alias !== undefined ? { alias: value.alias } : {}),
      ...(value.bound !== undefined ? { bound: value.bound } : {}),
    };
  }
  return undefined;
}

/** A concrete path (`mounts[1].mount`) as segments (`["mounts", "1",
 *  "mount"]`), the spelling {@link replaceAt} walks. A path off the grammar is
 *  a defect in whatever produced it. */
function pathSegments(path: string): string[] {
  const keys = parseConcretePath(path);
  if (!keys) throw new Error(`'${path}' is not a concrete path`);
  return keys.map(String);
}

/** The concrete path of the ENTRY a slot path sits in, truncated at the first
 *  `[]` / `{}` marker of the shape it matches — which is where an entry begins,
 *  everything after it being the entry's own shape. */
export function entryBoundary(concrete: string, shape: string): string {
  const keys = parseConcretePath(concrete);
  const segments = parseFieldPath(shape);
  if (!keys || !segments) return concrete;
  const at = segments.findIndex((segment) => typeof segment === "object");
  return at === -1 ? concrete : concretePathOf(keys.slice(0, at + 1));
}

/** Navigate a concrete path (`mounts[1].mount`) within a value — the spelling
 *  the call graph gives an edge, so an edge's own path is what reads the entry
 *  it came from. */
export function navigatePath(value: unknown, path: string): unknown {
  const keys = parseConcretePath(path);
  if (!keys) return undefined;
  let current: unknown = value;
  for (const key of keys) {
    if (typeof key === "number" ? !Array.isArray(current) : !isObject(current)) return undefined;
    current = (current as Record<string | number, unknown>)[key];
    if (current === undefined) return undefined;
  }
  return current;
}

/**
 * The entry shape a collection's items take — `tables[]` for an array,
 * `tables.{}` for a map — as the kind's declared patterns spell it.
 *
 * Chosen by the collection's RUNTIME type rather than by whichever shape the map
 * lists first: the two spell an entry's concrete path differently (`tables[2]`
 * versus `tables.orders`), so taking the wrong one leaves every entry unable to
 * recognise itself.
 */
function entryShapeOf(
  shapes: readonly string[],
  collectionPath: string,
  isArray: boolean,
): string | undefined {
  const wanted = fieldPathOf([...(parseFieldPath(collectionPath) ?? []), { wildcard: isArray ? "[]" : "{}" }]);
  return shapes.some((shape) => shape === wanted || concretePathBelow(shape, wanted) !== undefined)
    ? wanted
    : undefined;
}

/** A `!module-path` or `!native-path` names a file by what its author wrote, which is
 *  fixed in the manifest; only its absolute location waits for creation. Two declarations
 *  naming one path name one file, so it compares as written. Without this, every
 *  declaration that locates a file — a model, a static root — made any rule
 *  binding it skip. */
const isLocatedFile = (value: unknown): boolean => isModulePathSentinel(value) || isNativePathSentinel(value);

export type EntryResult =
  | { readonly ok: true; readonly value: unknown }
  | { readonly ok: false; readonly failure: PeerBindingFailure };

/** How one entry's references are read: which concrete paths are reference
 *  sites, what a reference names, and which slots refuse what they name. */
interface EntryResolver {
  readonly referrer: ResourceManifest;
  readonly siteAt: (path: string) => RefSite | undefined;
  readonly lookup: DeclarationLookup;
  readonly refuses: (site: RefSite, declaration: ResourceManifest) => boolean;
  /** An inline declaration at a site, as the rule reads it. */
  readonly inline: (declaration: Record<string, unknown>) => unknown;
}

/** One entry with the references INSIDE it resolved — the declaration itself for
 *  a bare `!ref`, or the entry with each reference site one level in replaced. */
function resolveEntry(value: unknown, at: string, resolver: EntryResolver): EntryResult {
  const own = resolver.siteAt(at);
  if (own) {
    const reference = referenceValueOf(value);
    // An inline declaration (`{kind, …config}` with no name) is not a reference;
    // it binds as written, a shape read as the shape it is.
    if (reference) return resolveReference(reference, own, at, resolver);
    if (isInlineDeclaration(value)) return { ok: true, value: resolver.inline(value) };
  }
  if (!isObject(value)) return { ok: true, value };

  const out: Record<string, unknown> = {};
  for (const [key, child] of Object.entries(value)) {
    const site = resolver.siteAt(appendConcreteKey(at, key));
    if (!site) {
      // The author's OWN entry data beside the reference (`prefix` next to
      // `mount`), as written: an expression in it is judged where a condition
      // reads it.
      out[key] = child;
      continue;
    }
    const reference = referenceValueOf(child);
    if (!reference) {
      out[key] = isInlineDeclaration(child) ? resolver.inline(child) : child;
      continue;
    }
    const resolved = resolveReference(reference, site, appendConcreteKey(at, key), resolver);
    if (!resolved.ok) return resolved;
    out[key] = resolved.value;
  }
  return { ok: true, value: out };
}

/** One reference resolved to the declaration it names. */
function resolveReference(
  reference: ReferenceValue,
  site: RefSite,
  at: string,
  resolver: EntryResolver,
): EntryResult {
  // A member that cannot be bound is marked, judged only where a condition reads it.
  const declaration = resolver.lookup(reference, { referrer: resolver.referrer, path: at });
  if (!declaration) return { ok: true, value: unboundMember({ reason: "unresolved", at }) };
  if (isInjectedDeclaration(declaration)) return { ok: true, value: unboundMember({ reason: "kind-only", at }) };
  // The slot refuses the kind this names, so the manifest is already refused
  // HERE. The rule would read fields off a shape it was never shown, and
  // whatever it then did is not a fact about the rule.
  if (resolver.refuses(site, declaration)) {
    return { ok: false, failure: { reason: "kind-refused", at } };
  }
  return {
    ok: true,
    value: markDeclarationIdentity(markBoundDeclaration(declaration, isLocatedFile), manifestDeclarationKey(declaration)),
  };
}

type ResolvedCollection =
  | {
      readonly ok: true;
      /** Concrete key of each entry — an index for an array, a key for a map. */
      readonly keys: string[];
      readonly values: unknown[];
      /** Absent for an empty collection: with no items there is no array/map
       *  distinction to draw, and nothing to exclude. */
      readonly entryShape?: string;
    }
  | { readonly ok: false; readonly failure: PeerBindingFailure };

/**
 * Binds `peers` and `entry`, resolving each referrer's collection once.
 *
 * One binder per analysis: the cache is what keeps a rule over an n-entry
 * collection linear in resolution work rather than quadratic, and it is shared
 * by the evaluation and the exercised check, which ask the same question.
 */
export class PeerBinder {
  constructor(private readonly env: PeerBinderEnv) {}

  private readonly collections = new WeakMap<ResourceManifest, Map<string, ResolvedCollection>>();
  private readonly coReferrers = new WeakMap<ResourceManifest, EntryResult>();

  /** `declaration` as a rule reads it. Every declaration a rule binds goes
   *  through here before anything scans it for dynamic values. */
  view<T extends ResourceManifest>(declaration: T): T {
    const viewed = (this.env.viewOf?.(declaration) as T | undefined) ?? declaration;
    // `satisfies` asks a bound declaration's kind through the slot-acceptance rule.
    const accepts = this.env.slotAccepts;
    const kind = this.env.kindOf ? this.env.kindOf(declaration) : viewed.kind;
    return markKindTest(viewed, (kinds) =>
      accepts && typeof kind === "string" && kind.length > 0 ? accepts(kinds, kind) : undefined,
    );
  }

  /** How an entry's references are read, over one manifest's sites. */
  private resolver(
    referrer: ResourceManifest,
    siteAt: (path: string) => RefSite | undefined,
  ): EntryResolver {
    const accepts = this.env.slotAccepts;
    return {
      referrer,
      siteAt,
      lookup: (reference, from) => {
        const declaration = this.env.declarationOf(reference, from);
        return declaration && this.view(declaration);
      },
      refuses: (site, declaration) => {
        if (!accepts || site.kinds.length === 0) return false;
        const kind = declaration.kind;
        if (typeof kind !== "string" || kind.length === 0) return false;
        return !accepts(site.kinds, kind);
      },
      inline: (declaration) => {
        const module = (referrer.metadata as { module?: unknown } | undefined)?.module;
        return this.env.inlineOf ? this.env.inlineOf(declaration, typeof module === "string" ? module : undefined) : declaration;
      },
    };
  }

  /**
   * @param slotPath concrete path of the edge that reached the referenced
   *   resource, e.g. `tables[2]` or `mounts[1].mount`.
   */
  bind(
    referrer: ResourceManifest,
    referrerKind: string,
    pointer: string,
    slotPath: string,
  ): PeerBindingResult {
    const collectionPath = pointerToPath(pointer);
    const shapes = this.env.refSlotsOf(referrerKind);
    const sites = this.env.refSitesOf(referrer, referrerKind);
    if (!shapes || !sites) {
      return { ok: false, failure: { reason: "unknown-shape", at: collectionPath } };
    }

    const resolved = this.collection(referrer, pointer, collectionPath, shapes, sites);
    if (!resolved.ok) return resolved;

    const mine = resolved.entryShape
      ? this.entryKey(slotPath, collectionPath, resolved.entryShape)
      : undefined;
    const at = mine === undefined ? -1 : resolved.keys.indexOf(mine);
    const peers = at === -1 ? resolved.values : resolved.values.filter((_, i) => i !== at);

    if (at !== -1) return { ok: true, binding: { peers, entry: resolved.values[at] } };

    // The edge runs through a DIFFERENT collection than the one `peers:` names
    // (a rule over a schema's `enums:` while my own entry sits in `tables:`), so
    // the entry is found through the pattern declaring the site this slot path is.
    const site = sites.get(slotPath);
    if (!site) {
      // Nothing written at the slot is an absent entry, not an unknown one.
      if (navigatePath(this.view(referrer), slotPath) === undefined) {
        return { ok: true, binding: { peers, entry: undefined } };
      }
      return { ok: false, failure: { reason: "unknown-shape", at: slotPath } };
    }
    const boundary = entryBoundary(slotPath, site.shape);
    const entry = resolveEntry(
      navigatePath(this.view(referrer), boundary),
      boundary,
      this.resolver(referrer, (path) => sites.get(path)),
    );
    if (!entry.ok) return entry;
    return { ok: true, binding: { peers, entry: entry.value } };
  }

  /**
   * The value at `pointer` with the references in it resolved one level — a
   * resource rule's `resolve:` view of its OWN reference slots. A single slot
   * yields the declaration it names; a collection yields the same collection
   * with each entry resolved, exactly as `peers:` binds one.
   */
  resolveReferences(
    manifest: ResourceManifest,
    kind: string,
    pointer: string,
  ): { readonly ok: true; readonly value: unknown } | { readonly ok: false; readonly failure: PeerBindingFailure } {
    const path = pointerToPath(pointer);
    const shapes = this.env.refSlotsOf(kind);
    const sites = this.env.refSitesOf(manifest, kind);
    if (!shapes || !sites) return { ok: false, failure: { reason: "unknown-shape", at: path } };
    const raw = resolvePointer(this.view(manifest), pointer);
    if (raw === undefined || raw === null) return { ok: true, value: raw };
    const own = sites.get(path);
    if (own) {
      return resolveEntry(raw, path, this.resolver(manifest, (at) => (at === path ? own : undefined)));
    }
    const resolved = this.collection(manifest, pointer, path, shapes, sites);
    if (!resolved.ok) return resolved;
    if (Array.isArray(raw)) return { ok: true, value: resolved.values };
    return { ok: true, value: Object.fromEntries(resolved.keys.map((k, i) => [k, resolved.values[i]])) };
  }

  /**
   * `view` with every reference along `pointer` resolved, a hop at a time — the
   * location grammar `x-telo-value-schema-from` reads: a segment past a
   * reference slot continues inside the declaration it names, and `*` ranges
   * over every item of a list or value of a map. A pointer crossing no
   * reference reads as {@link resolveReferences} reads it. Past one, a field
   * holding no reference in the kind reached binds as written for a rule that
   * asks that kind (`kinds:`); for any other rule it fails the binding. What
   * earlier pointers resolved in `view` stands, beside what this one reaches.
   */
  resolveAlong(
    manifest: ResourceManifest,
    kind: string,
    view: Record<string, unknown>,
    pointer: string,
    asksKind = false,
  ): { readonly ok: true; readonly view: Record<string, unknown> } | { readonly ok: false; readonly failure: PeerBindingFailure } {
    const segments = pointerSegments(pointer);
    if (!segments) return { ok: false, failure: { reason: "unknown-shape", at: pointer } };
    const read = this.along(manifest, kind, this.view(manifest) as unknown as Record<string, unknown>, segments, asksKind);
    return read.ok ? { ok: true, view: joinReadings(view, read.view) as Record<string, unknown> } : read;
  }

  private along(
    holder: ResourceManifest,
    kind: string,
    view: Record<string, unknown>,
    segments: readonly string[],
    asksKind: boolean,
    crossed = false,
  ): { readonly ok: true; readonly view: Record<string, unknown> } | { readonly ok: false; readonly failure: PeerBindingFailure } {
    for (let k = 1; k <= segments.length; k++) {
      if (segments[k - 1] === "*") {
        const head = segments.slice(0, k - 1);
        const container = resolvePointer(view, toPointer(head));
        if (!container || typeof container !== "object") return { ok: true, view };
        let current = view;
        for (const key of Object.keys(container as object)) {
          const each = this.along(holder, kind, current, [...head, key, ...segments.slice(k)], asksKind, crossed);
          if (!each.ok) return each;
          current = each.view;
        }
        return { ok: true, view: current };
      }
      const prefix = segments.slice(0, k);
      if (!this.isReferenceLocation(holder, kind, prefix, k < segments.length)) continue;
      const resolved = this.resolveReferences(holder, kind, toPointer(prefix));
      if (!resolved.ok) return resolved;
      if (resolved.value === undefined || resolved.value === null) return { ok: true, view };
      const continued = this.continueInto(resolved.value, segments.slice(k), asksKind);
      if (!continued.ok) return continued;
      return { ok: true, view: replaceAt(view, prefix, continued.value) as Record<string, unknown> };
    }
    // A rule asking what kind it reached reads a field holding no reference there as that kind's own data.
    if (crossed && asksKind && this.env.refSlotsOf(kind)) {
      const sites = this.env.refSitesOf(holder, kind);
      const path = pointerToPath(toPointer(segments));
      if (sites && ![...sites.keys()].some((site) => concretePathBelow(site, path) !== undefined)) return { ok: true, view };
    }
    const resolved = this.resolveReferences(holder, kind, toPointer(segments));
    if (!resolved.ok) return resolved;
    if (resolved.value === undefined) return { ok: true, view };
    return { ok: true, view: replaceAt(view, segments, resolved.value) as Record<string, unknown> };
  }

  /** A value a hop resolved, with the rest of the pointer applied inside it. */
  private continueInto(
    value: unknown,
    rest: readonly string[],
    asksKind: boolean,
  ): { readonly ok: true; readonly value: unknown } | { readonly ok: false; readonly failure: PeerBindingFailure } {
    if (rest.length === 0) return { ok: true, value };
    const [head, ...tail] = rest;
    if (head === "*") {
      if (Array.isArray(value)) {
        const out: unknown[] = [];
        for (const item of value) {
          const each = this.continueInto(item, tail, asksKind);
          if (!each.ok) return each;
          out.push(each.value);
        }
        return { ok: true, value: out };
      }
      if (!isObject(value)) return { ok: true, value };
      const out: Record<string, unknown> = {};
      for (const [key, item] of Object.entries(value)) {
        const each = this.continueInto(item, tail, asksKind);
        if (!each.ok) return each;
        out[key] = each.value;
      }
      return { ok: true, value: out };
    }
    if (!isObject(value)) return { ok: true, value };
    if (typeof value.kind === "string" && value.kind.length > 0) {
      const declaration = value as unknown as ResourceManifest;
      const along = this.along(declaration, value.kind, value, rest, asksKind, true);
      return along.ok ? { ok: true, value: along.view } : along;
    }
    const child = value[head!];
    if (child === undefined) return { ok: true, value };
    const each = this.continueInto(child, tail, asksKind);
    return each.ok ? { ok: true, value: { ...value, [head!]: each.value } } : each;
  }

  /** Whether the value at `segments` of a declaration is a reference site, or a
   *  collection whose entries are or hold one. A pointer that `continues` past a
   *  collection whose entries only HOLD references walks on into an entry, to the
   *  reference it names. */
  private isReferenceLocation(
    holder: ResourceManifest,
    kind: string,
    segments: readonly string[],
    continues = false,
  ): boolean {
    const sites = this.env.refSitesOf(holder, kind);
    const shapes = this.env.refSlotsOf(kind);
    if (!sites || !shapes) return false;
    const pointer = toPointer(segments);
    const path = pointerToPath(pointer);
    if (sites.has(path)) return true;
    const raw = resolvePointer(this.view(holder), pointer);
    if (!raw || typeof raw !== "object") return false;
    const entry = entryShapeOf(shapes, path, Array.isArray(raw));
    return entry !== undefined && (!continues || shapes.includes(entry));
  }

  /**
   * One co-referrer as a `coReferrers:` rule reads it: the declaration (through
   * {@link view}) with each of its reference sites resolved one level, by the
   * same per-reference resolution `peers:` applies — a slot refusing the kind
   * it names fails the binding, and an unresolved reference or a library's
   * kind-only input is a mark judged only where a condition reads it. The
   * declaration's own data is bound as written: which of it a condition reads
   * is the evaluator's read-narrowed scan, so an unrelated expression in a
   * co-referrer does not switch the rule off.
   *
   * Cached per declaration, so a rule judging n referrers of one slot resolves
   * each co-referrer once rather than once per referrer that sees it.
   */
  coReferrer(manifest: ResourceManifest, kind: string): EntryResult {
    const cached = this.coReferrers.get(manifest);
    if (cached) return cached;
    const resolved = this.resolveCoReferrer(manifest, kind);
    if (resolved.ok && resolved.value && typeof resolved.value === "object") {
      markDeclarationIdentity(resolved.value as object, manifestDeclarationKey(manifest));
    }
    this.coReferrers.set(manifest, resolved);
    return resolved;
  }

  private readonly walks = new WeakMap<ResourceManifest, Map<string, ReachableResult>>();

  /**
   * Every reference of `spec.kind` at a slot of use `spec.use` reachable from
   * `manifest` through slots and step `invoke:` targets whose use is in
   * `spec.through` — each named declaration bound by identity, with where it is
   * reported. Each declaration is walked once, so a cycle ends and the walk is
   * linear in what it reaches. Memoized per resource and spec.
   */
  reachable(manifest: ResourceManifest, kind: string, spec: ReachableSpec): ReachableResult {
    let bySpec = this.walks.get(manifest);
    if (!bySpec) this.walks.set(manifest, (bySpec = new Map()));
    const key = JSON.stringify([kind, spec.kind, spec.use, spec.through]);
    const known = bySpec.get(key);
    if (known) return known;
    const reach = this.env.reach;
    const result: ReachableResult = reach
      ? walkReachable(manifest, kind, spec, {
          ...reach,
          view: (declaration) => this.view(declaration),
          declarationOf: (reference, from) => {
            const declaration = this.env.declarationOf(reference, from);
            return declaration && this.view(declaration);
          },
          refSitesOf: (declaration, declarationKind) => this.env.refSitesOf(declaration, declarationKind),
          refuses: (site, declaration) => this.resolver(declaration, () => site).refuses(site, declaration),
          bind: (value, identity) =>
            declarationIdentityOf(value) === undefined
              ? markDeclarationIdentity(markBoundDeclaration(value, isLocatedFile), identity)
              : value,
        })
      : { ok: false, failure: { reason: "unknown-shape", at: "" } };
    bySpec.set(key, result);
    return result;
  }

  private resolveCoReferrer(manifest: ResourceManifest, kind: string): EntryResult {
    const name = (manifest.metadata?.name as string | undefined) ?? "<unnamed>";
    const sites = this.env.refSitesOf(manifest, kind);
    if (!sites) return { ok: false, failure: { reason: "unknown-shape", at: name } };
    const written = this.view(manifest);
    const resolver = this.resolver(manifest, (path) => sites.get(path));
    let value: unknown = written;
    for (const [path, site] of sites) {
      const reference = referenceValueOf(navigatePath(written, path));
      if (!reference) continue;
      const resolved = resolveReference(reference, site, joinConcretePath(appendConcreteKey("", name), path), resolver);
      if (!resolved.ok) return resolved;
      value = replaceAt(value, pathSegments(path), resolved.value);
    }
    return { ok: true, value };
  }

  /**
   * The declaration the single reference slot at `pointer` of `manifest` names,
   * as written — never a view, since it is the key co-referrers are grouped by.
   * A slot holding nothing names nothing; one the binder cannot resolve — a
   * value known only at creation, a reference naming nothing loaded, a library's
   * kind-only input — is a mark in the binding, judged where a condition reads
   * it. Only a slot refusing the kind it names fails.
   */
  slotTarget(
    manifest: ResourceManifest,
    kind: string,
    pointer: string,
  ):
    | { readonly ok: true; readonly declaration?: ResourceManifest; readonly mark?: Record<string, unknown> }
    | { readonly ok: false; readonly failure: PeerBindingFailure } {
    const path = pointerToPath(pointer);
    const raw = resolvePointer(this.view(manifest), pointer);
    if (raw === undefined || raw === null) return { ok: true };
    const dynamic = dynamicNode(raw, path);
    if (dynamic) return { ok: true, mark: unboundMember({ reason: "dynamic", at: path, what: dynamic.what }) };
    const site = this.env.refSitesOf(manifest, kind)?.get(path);
    const reference = site ? referenceValueOf(raw) : undefined;
    if (!site || !reference) return { ok: true, mark: unboundMember({ reason: "unknown-shape", at: path }) };
    const declaration = this.env.declarationOf(reference, { referrer: manifest, path });
    if (!declaration) return { ok: true, mark: unboundMember({ reason: "unresolved", at: path }) };
    if (isInjectedDeclaration(declaration)) return { ok: true, mark: unboundMember({ reason: "kind-only", at: path }) };
    if (this.resolver(manifest, () => site).refuses(site, declaration)) {
      return { ok: false, failure: { reason: "kind-refused", at: path } };
    }
    return { ok: true, declaration };
  }

  /** True when the rule has something to compare — the input to the
   *  never-exercised report, asked through the same cache. */
  hasPeers(
    referrer: ResourceManifest,
    referrerKind: string,
    pointer: string,
    slotPath: string,
  ): boolean {
    const bound = this.bind(referrer, referrerKind, pointer, slotPath);
    return bound.ok && bound.binding.peers.length > 0;
  }

  private collection(
    referrer: ResourceManifest,
    pointer: string,
    collectionPath: string,
    shapes: readonly string[],
    sites: ReadonlyMap<string, RefSite>,
  ): ResolvedCollection {
    let byPointer = this.collections.get(referrer);
    if (!byPointer) {
      byPointer = new Map();
      this.collections.set(referrer, byPointer);
    }
    const cached = byPointer.get(pointer);
    if (cached) return cached;

    const resolved = this.resolveCollection(referrer, pointer, collectionPath, shapes, sites);
    byPointer.set(pointer, resolved);
    return resolved;
  }

  private resolveCollection(
    referrer: ResourceManifest,
    pointer: string,
    collectionPath: string,
    shapes: readonly string[],
    sites: ReadonlyMap<string, RefSite>,
  ): ResolvedCollection {
    const raw = resolvePointer(this.view(referrer), pointer);
    // An ABSENT collection is an EMPTY one, not an unbindable one — the line
    // `resolveRuleSubjects` already draws for a resource rule's `in:`. A resource
    // that simply declares none is the loudest case a peer rule has (a column
    // naming an enum its schema lists nowhere), so degrading it to a skip would
    // silence exactly the manifest the rule exists for.
    if (raw === undefined || raw === null) return { ok: true, keys: [], values: [] };
    if (!Array.isArray(raw) && !isObject(raw)) {
      return { ok: false, failure: { reason: "no-collection", at: collectionPath } };
    }
    const entryShape = entryShapeOf(shapes, collectionPath, Array.isArray(raw));
    if (!entryShape) {
      return { ok: false, failure: { reason: "unknown-shape", at: collectionPath } };
    }
    const keys = Array.isArray(raw) ? raw.map((_, i) => String(i)) : Object.keys(raw);
    const items = Array.isArray(raw) ? raw : Object.values(raw);

    const values: unknown[] = [];
    const resolver = this.resolver(referrer, (path) => sites.get(path));
    for (let i = 0; i < items.length; i++) {
      const at = Array.isArray(raw) ? `${collectionPath}[${keys[i]}]` : appendConcreteKey(collectionPath, keys[i]!);
      const resolved = resolveEntry(items[i], at, resolver);
      if (!resolved.ok) return resolved;
      values.push(resolved.value);
    }
    return { ok: true, keys, values, entryShape };
  }

  /** The array index or map key `slotPath` occupies in the peers collection, or
   *  `undefined` when the path does not run through it at all. */
  private entryKey(
    slotPath: string,
    collectionPath: string,
    entryShape: string,
  ): string | undefined {
    if (entryShape.endsWith("[]")) {
      if (!slotPath.startsWith(`${collectionPath}[`)) return undefined;
      const match = /^\[(\d+)\]/.exec(slotPath.slice(collectionPath.length));
      return match ? match[1] : undefined;
    }
    const rest = concretePathBelow(slotPath, collectionPath);
    const key = rest === undefined ? undefined : parseConcretePath(rest)?.[0];
    return typeof key === "string" ? key : undefined;
  }
}

/** Why a binding could not be produced, as the sentence a reader acts on. Shared
 *  by referrer rules (`peers:`) and resource rules (`resolve:`). */
export function bindingFailureReason(failure: PeerBindingFailure): string {
  switch (failure.reason) {
    case "no-collection":
      return `'${failure.at}' holds no collection to resolve.`;
    case "unresolved":
      return (
        `a reference at '${failure.at}' names a declaration this analysis does not hold, ` +
        "so it would resolve to nothing."
      );
    case "kind-only":
      return (
        `a reference at '${failure.at}' names a declaration known by its kind alone — a library's ` +
        "resources: input until the importer supplies it, or a target a stored declaration is judged " +
        "against by kind and contract — so there is nothing to compare yet."
      );
    case "dynamic":
      return (
        `a value at '${failure.at}' holds ${failure.what ?? "a value"}, which is not known ` +
        "until the resource is created, so the comparison would run against a placeholder."
      );
    case "unknown-shape":
      return (
        `which paths under '${failure.at}' hold references is not known here, so nothing ` +
        "could be resolved into a declaration."
      );
    case "kind-refused":
      // Never rendered: the reason is reported by nothing (`isSilentBindingFailure`).
      // Worded anyway, because a reason with no sentence is one a later caller
      // prints as `undefined`.
      return (
        `the reference at '${failure.at}' names a declaration of a kind that slot does not ` +
        "accept, which is already reported there."
      );
  }
}

/**
 * What a peer rule's `peers:` pointer names in the kind its `referrer:` filters
 * to — the strict half's question, answered where the binding vocabulary lives
 * so the checker and the binder read one reach.
 *
 * - `unknown` — the referrer kind is not resolvable here; say nothing.
 * - `absent` — the kind declares no such collection.
 * - `plain` — a collection of plain data: nothing in it resolves, so the rule
 *   would never see a declaration.
 * - `ok` — a collection whose items are, or contain, a reference.
 */
export type PeersTarget = "unknown" | "absent" | "plain" | "ok";

/**
 * The binder for one analysis run.
 *
 * ONE per run: it caches each referrer's resolved collection, which is what
 * keeps a rule over an n-entry collection from re-resolving that collection once
 * per entry — and both the evaluation and the exercised check ask for it.
 *
 * Built here rather than assembled at the analysis site, the
 * `analyzerContractScope` precedent: both halves are the binding's own rule
 * expressed against the analyzer's registry, and inline they were 40 lines of a
 * 2700-line pass, using two different field-map accessors for one question.
 */
export function analyzerPeerBinder(
  registry: PeerBinderRegistry,
  aliases: PeerAliasScope,
  requests: DeclarationRequests,
  /** The Liskov acceptance rule at a kind constraint — `kindSatisfies` over the
   *  concrete registry, supplied by the caller because the relations it reads
   *  and the leniency rule live there. Omitted, a slot refuses nothing. */
  slotAccepts?: (slotKinds: readonly string[], declarationKind: string) => boolean,
  /** How a bound declaration is read (`RuleDeclarationViews.of`). */
  viewOf?: (declaration: ResourceManifest) => ResourceManifest,
  /** Where a dependency's declaration reads the references it writes. Omitted,
   *  every reference is read in the analysed modules' scope. */
  writing?: WritingModules,
  /** What a `reachable:` walk reads beyond a binding. Omitted, a rule
   *  declaring one reports as unbound. */
  reach?: ReachEnv,
  /** A bound declaration's canonical kind (`PeerBinderEnv.kindOf`). */
  kindOf?: (declaration: ResourceManifest) => string | undefined,
): PeerBinder {
  const names = requests.names;

  /**
   * A named shape is read as the shape it IS: its `extends` parents folded into
   * its `schema`, as every other reader of a shape sees it. A rule reading the
   * declaration as written would miss every inherited property.
   */
  const reading = namedShapeReading(requests);
  const effective = (declaration: ResourceManifest | undefined): ResourceManifest | undefined =>
    declaration && reading(declaration);

  /**
   * An alias RESOLVES OR NOTHING DOES. Resource names are module-scoped, so two
   * libraries each exporting a `users` share one name; falling
   * back to it when the alias names a module this analysis cannot resolve would
   * compare against a declaration from somewhere else entirely — a confident
   * wrong verdict, which is worse than the reported skip an absent binding
   * produces.
   */
  const declarationOf: DeclarationLookup = (ref, from) => {
    const writer = from?.referrer;
    const writerModule = (writer?.metadata as { module?: unknown } | undefined)?.module;
    // A binding names the declaration wherever the reference is read.
    const lookup = referenceLookup(ref, undefined, () => undefined);
    if (lookup?.by === "bound") {
      const { module, importPath, within } = lookup;
      if (within) return effective(names.resolve(ref.name, module, within));
      return effective(
        module !== undefined && writing?.isDependency(module)
          ? writing.declaredIn(module, ref.name, importPath)
          : names.inModule(ref.name, module, importPath),
      );
    }
    if (writing && typeof writerModule === "string" && writing.isDependency(writerModule)) {
      return effective(dependencyDeclaration(writing, ref, writer!, writerModule, from!.path));
    }
    if (ref.alias && ref.alias !== "Self") {
      const module = aliases.moduleForAlias(ref.alias);
      return module
        ? effective(names.inModule(ref.name, module, importPathThrough(from?.referrer, ref.alias)))
        : undefined;
    }
    // Read where it is written: a scope member's references name its scope's
    // members first, then the module that wrote the reference, before any other.
    return effective(
      names.resolve(
        ref.name,
        (from?.referrer.metadata as { module?: string } | undefined)?.module,
        from && scopeReadAt(from.referrer, from.path),
      ),
    );
  };

  /**
   * A reference a dependency's declaration writes: a scope member first, then
   * the writing module's own declaration of the name — never another module's
   * that shares it, and never nothing merely because the module does not export
   * it. Through an alias, the declaration of the module that alias imports there.
   */
  const dependencyDeclaration = (
    scope: WritingModules,
    ref: ReferenceValue,
    writer: ResourceManifest,
    module: string,
    path: string,
  ): ResourceManifest | undefined => {
    if (ref.alias && ref.alias !== "Self") {
      const target = scope.moduleForAlias(module, ref.alias);
      return target === undefined
        ? undefined
        : scope.declaredIn(target, ref.name, importPathThrough(writer, ref.alias));
    }
    const within = scopeReadAt(writer, path);
    return (within && names.scopeMember(ref.name, within)) ?? scope.declaredIn(module, ref.name, importPathOf(writer));
  };

  /**
   * Which paths of a referrer hold references — the kind's reach, which is the
   * authority. A binder that sniffed for `{kind, name}` instead would resolve
   * author data carrying those two keys to an unrelated manifest.
   */
  const refSlotsOf = (kind: string): string[] | undefined =>
    registry.declaredReachOf({ kind }, aliases)?.references.map((reference) => reference.path);
  const refSitesByKind = new WeakMap<ResourceManifest, Map<string, Map<string, RefSite> | undefined>>();
  /** The reference sites of `manifest`, by place, read as `kind`, built once for the binder's
   *  life, as what it resolves in a collection is. */
  const refSitesOf = (manifest: ResourceManifest, kind: string): Map<string, RefSite> | undefined => {
    let byKind = refSitesByKind.get(manifest);
    if (!byKind) refSitesByKind.set(manifest, (byKind = new Map()));
    if (!byKind.has(kind)) byKind.set(kind, readRefSites(manifest, kind));
    return byKind.get(kind);
  };
  const readRefSites = (manifest: ResourceManifest, kind: string): Map<string, RefSite> | undefined => {
    const view = manifest.kind === kind ? manifest : ({ ...manifest, kind } as ResourceManifest);
    if (!registry.declaredReachOf(view, aliases)) return undefined;
    const sites = new Map<string, RefSite>();
    for (const site of registry.referenceSites(view, aliases)) {
      if (site.refs.length === 0) continue;
      // Every kind the site accepts, across its slots: a value satisfying any
      // one of them is accepted there, exactly as the reference check reads it.
      const kinds: string[] = [];
      for (const ref of site.refs) {
        for (const accepted of ref.slot.kinds) {
          if (!kinds.includes(accepted)) kinds.push(accepted);
        }
      }
      const uses: RefUse[] = [];
      for (const ref of site.refs) {
        for (const use of resolveSlotUseAt(ref.slot, view, ref, site.path).use) {
          if (!uses.includes(use)) uses.push(use);
        }
      }
      sites.set(site.path, { shape: site.refs[0]!.fieldPath, kinds, uses });
    }
    return sites;
  };

  return new PeerBinder({
    declarationOf,
    refSlotsOf,
    refSitesOf,
    ...(slotAccepts ? { slotAccepts } : {}),
    ...(viewOf ? { viewOf } : {}),
    inlineOf: (declaration, module) => reading(declaration, module),
    ...(reach ? { reach } : {}),
    ...(kindOf ? { kindOf } : {}),
  });
}

/**
 * The {@link WritingModules} of one analysis: every module but `rootModules` is
 * a dependency; its aliases are its own table; its declarations are those the
 * analysis holds by module, then the library documents the host collected
 * (`libraryDeclarations`), which carry what the library does not export.
 */
export function analyzerWritingModules(
  rootModules: ReadonlySet<string>,
  aliasesByModule: ReadonlyMap<string, Pick<PeerAliasScope, "moduleForAlias">>,
  names: Pick<NameRequests, "inModule">,
  libraries: Pick<LibraryDeclarations, "declaration"> | undefined,
): WritingModules {
  return {
    isDependency: (module) => !rootModules.has(module),
    moduleForAlias: (module, alias) => aliasesByModule.get(module)?.moduleForAlias(alias),
    declaredIn: (module, name, instance) =>
      names.inModule(name, module, instance) ?? libraries?.declaration(module, name),
  };
}

/**
 * The strict half's resolver for a `peers:` pointer.
 *
 * Liskov in BOTH directions, which is what the check has to be: the filter is
 * usually an abstract (`Acme.Schema`, so one rule serves every backend) while the
 * collection is declared by the backends that implement it, so a pointer
 * resolving on any candidate resolves the rule. Reported only when NO candidate
 * declares it, or when every candidate that does holds plain data — the two
 * shapes where the rule would see no declaration at all.
 *
 * Takes only the registry: it is answered after the registration loop and before
 * the manifest list exists, which is also why it is a separate function rather
 * than a method on one environment object.
 */
export function analyzerPeersTarget(
  registry: PeerBinderRegistry,
): (referrerKind: string, pointer: string) => PeersTarget {
  return (referrerKind, pointer) => {
    const implementations = implementationsOf(registry, referrerKind);
    const candidates = [referrerKind, ...implementations];
    const path = pointerToPath(pointer);
    let sawSchema = false;
    let sawCollection = false;
    for (const kind of candidates) {
      const schema = registry.effectiveSchema(kind);
      if (!schema) continue;
      sawSchema = true;
      const node = schemaAtPointer(schema, pointer);
      if (node === undefined || !isIterableSchema(node)) continue;
      sawCollection = true;
      const declared = registry.declaredReachOf({ kind });
      if (!declared) continue;
      for (const { path: fieldPath } of declared.references) {
        if (
          [fieldPathOf([...(parseFieldPath(path) ?? []), { wildcard: "[]" }]), fieldPathOf([...(parseFieldPath(path) ?? []), { wildcard: "{}" }])].some(
            (entry) => fieldPath === entry || concretePathBelow(fieldPath, entry) !== undefined,
          )
        ) {
          return "ok";
        }
      }
    }
    if (!sawSchema) return "unknown";
    // An ABSTRACT filter with no implementations in this analysis says nothing:
    // the abstract declares the collection structurally and each backend
    // restates the entry as a reference to its OWN kind, so checking a library
    // on its own would report every such rule as pointing at plain data. The
    // consumer's app analysis holds the backends and answers properly there.
    const filter = registry.resolve(referrerKind);
    if (implementations.length === 0 && filter?.kind === "Telo.Abstract") return "unknown";
    return sawCollection ? "plain" : "absent";
  };
}

/**
 * Whether a referrer rule's `coReferrers:` pointer names a single reference slot
 * of its `referrer:` kind — the slot through which a referrer reaches `self`.
 * Liskov in both directions, as {@link analyzerPeersTarget}: `ok` when the kind
 * or any implementation declares the slot, `absent` when none does, `unknown`
 * when no schema of the kind is in reach — an abstract filter with no
 * implementations in this analysis included.
 */
export function analyzerReferrerSlot(
  registry: PeerBinderRegistry,
): (referrerKind: string, pointer: string) => "ok" | "absent" | "unknown" {
  return (referrerKind, pointer) => {
    const implementations = implementationsOf(registry, referrerKind);
    const path = pointerToPath(pointer);
    let sawSchema = false;
    for (const kind of [referrerKind, ...implementations]) {
      if (!registry.effectiveSchema(kind)) continue;
      sawSchema = true;
      const declared = registry.declaredReachOf({ kind });
      if (declared?.references.some((reference) => reference.path === path)) return "ok";
    }
    if (!sawSchema) return "unknown";
    const filter = registry.resolve(referrerKind);
    if (implementations.length === 0 && filter?.kind === "Telo.Abstract") return "unknown";
    return "absent";
  };
}

/**
 * Whether a referrer rule's `resolve:` pointer names a field of its `referrer:`
 * kind: `ok` when the kind or any implementation of it declares the field,
 * `absent` when none does, `unknown` when no schema of the kind is in reach — an
 * abstract filter with no implementations in this analysis included, since its
 * backends declare the slots.
 */
export function analyzerReferrerDeclares(
  registry: PeerBinderRegistry,
  shapes?: RuleShapeLookup,
): (referrerKind: string, pointer: string) => RulePointerVerdict {
  return (referrerKind, pointer) => {
    const implementations = implementationsOf(registry, referrerKind);
    let sawSchema = false;
    let unknown = false;
    const kindSchemas = analyzerKindSchemas(registry);
    for (const kind of [referrerKind, ...implementations]) {
      const schema = registry.effectiveSchema(kind);
      if (!schema) continue;
      sawSchema = true;
      const verdict = rulePointerReaches(schema, pointer, kindSchemas, {
        module: registry.resolve(kind)?.metadata?.module,
        shapes,
      });
      if (verdict === "ok" || verdict === "repeats-over-reference") return verdict;
      if (verdict === "unknown") unknown = true;
    }
    if (!sawSchema || unknown) return "unknown";
    const filter = registry.resolve(referrerKind);
    if (implementations.length === 0 && filter?.kind === "Telo.Abstract") return "unknown";
    return "absent";
  };
}

/** The schemas a kind constraint may hold — the kind's own and each
 *  implementation's — for a rule pointer continuing past a reference slot. */
export function analyzerKindSchemas(registry: PeerBinderRegistry): KindSchemas {
  return (kind) => {
    const kinds = [kind, ...implementationsOf(registry, kind)];
    return kinds.flatMap((k) => {
      const schema = registry.effectiveSchema(k);
      return schema && typeof schema === "object"
        ? [{ schema, module: registry.resolve(k)?.metadata?.module }]
        : [];
    });
  };
}

/** The kinds assignable to `kind` other than `kind` itself, canonical. */
function implementationsOf(registry: PeerBinderRegistry, kind: string): string[] {
  return registry
    .assignableKinds(kind)
    .map((d) => (d.metadata.module ? `${d.metadata.module}.${d.metadata.name}` : String(d.metadata.name)))
    .filter((each) => each !== kind);
}

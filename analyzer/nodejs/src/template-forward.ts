import { appendConcreteKey, joinConcretePath } from "@telorun/sdk";
import type { ResourceDefinition, ResourceManifest } from "@telorun/sdk";
import { declareInScopeOf } from "./scope-members.js";
import { CEL_ENGINE, isRefSentinel, isTaggedSentinel, makeTaggedSentinel, type TaggedSentinel } from "@telorun/templating";
import { moduleScopedDefResolver, type AliasResolver } from "./alias-resolver.js";
import {
  Alternatives,
  EVERYWHERE,
  expandUnion,
  completeNode,
  isEverywhere,
  heldNode,
  holdingOf,
  isAlternatives,
  meet,
  type AlternativeOption,
  type BodyDispatch,
  type ConditionedDeclaration,
  type ConditionedExpansion,
  type Holding,
  type PlaceMap,
  type PlaceMapping,
  NoWrittenPlace,
  type ViewBody,
} from "./conditioned-expansion.js";
import { declarationOf, resolveReferenceOutcome, type NameResolution } from "./reference-resolution.js";
import type { DeclarationRequests } from "./declaration-requests.js";
import type { DefinitionRegistry } from "./definition-registry.js";
import { celEvalModeAt, kindCelEvalSites, NO_CEL_EVAL_SITES, type CelEvalSites } from "./eval-paths.js";
import {
  controllerBearingAncestor,
  hasOwnControllerOrTemplate,
  holdsMappingResources,
  MAPPING_ROOT,
  mappingPlaceOf,
  type DefResolver,
} from "./extends-resolution.js";
import { reachesCall, type HeldEntryCall } from "./entry-call.js";
import { mappingDefinitions } from "./mapping-body.js";
import { isEntryOwned } from "./entry-ownership.js";
import { isForwardedDeclaration } from "./forwarded-declaration.js";
import { definitionInScope, moduleAliasScope } from "./module-alias-scope.js";
import { isModuleKind } from "./module-kinds.js";
import { isKindDocumentOrImport } from "./system-kinds.js";
import { namedShapeReading } from "./named-shape-reading.js";
import { referenceValueOf } from "./peer-binding.js";
import { withNamedInlineEntries, type HeldBodyEntry } from "./named-inline-declarations.js";
import { recordsBeneath, type NestedCandidate } from "./nested-declarations.js";
import { cloneForMutation, normalizeInlineResources } from "./normalize-inline-resources.js";
import { ConditionSpace, FALSE, TRUE } from "./presence-condition.js";
import { isInjectedDeclaration } from "./resource-input.js";
import type { ScopeSite } from "./scope-address.js";
import { declaringScopeOf } from "./scope-members.js";
import { entryPointOf } from "./role-roster.js";
import { bodyDispatches } from "./template-dispatches.js";
import { hoistedTemplateBody, isConsumerForward, parseKeys, type ConsumerForward } from "./template-expansion.js";
import { refSentinelTarget } from "./ref-sentinel-target.js";
import { carryAuthoredSchemaRef, withCanonicalBodySchemaIds } from "./resolve-schema-type-refs.js";
import { inheritSchemaPlace } from "./schema-provenance.js";
import { finishedFill, schemaDefaults, type SchemaDefaults } from "./schema-defaults.js";
import { schemaIfJudgement, shapeNodeValidator } from "./schema-if-judgement.js";
import type { NamedShapeLookup } from "./schema-reference.js";
import { boundReference, isResolvedReference, resolvedReference, type ReferenceBinding, type ResolvedReference } from "./resolved-reference.js";
import { definitionAtInstance } from "./declarer-instance.js";
import { importPathOf, importPathThrough } from "./scoped-name-resolver.js";
import { printedKindFor } from "./kind-spelling.js";
import { selfExpressionSource, templateExpression } from "./template-expression.js";
import { plainSelfPath } from "./template-self-forward.js";
import type { AnalysisDiagnostic } from "./types.js";
import type { ViewBinding } from "./view-binding.js";

/**
 * A VALUE A TEMPLATE BODY FORWARDS IS CHECKED AS THE ENTRY KIND'S OWN FIELD.
 *
 * A `resources:` entry holding a bare `!cel "self.<path>"` receives the
 * instance's value verbatim — the kernel navigates it, live references and
 * unevaluated CEL included — so what the consumer wrote there is, at boot, a
 * field of a resource of the ENTRY's kind: validated against its schema, its
 * reference slots injected, its expressions evaluated in its contexts. Only the
 * enclosing kind's own `schema:` used to be checked, so a route forwarded into a
 * router passed `telo check` with a status that is not an integer and failed at
 * boot with the router's own `ERR_INVALID_VALUE`.
 *
 * Each consumer gets a VIEW of every entry: the entry as that consumer
 * instantiates it — the forwarded values placed over the body's literals, every
 * other body expression as written (the definition's own check types it), and
 * every reference to a sibling entry aimed at that sibling's view — added to
 * the analysis beside the manifests so the whole per-resource pipeline —
 * schema, `x-telo-schema-from`, reference slots and their `inputs:` pointers,
 * CEL contexts, rules — runs on it unchanged. The view is declared
 * in the CONSUMER's module, because every forwarded value was written there: its
 * references were resolved in the consumer's scope and its CEL is typed against
 * the consumer's globals. Only its kind is the defining module's, written in
 * canonical form so no alias scope is needed to resolve it.
 *
 * ONE builder makes every view ({@link buildForwardViews}): over the union of
 * every configuration it is lifted — each forwarded value enters behind an
 * option node MOVED to where the consumer wrote it, keeping the options a choice
 * gives it in place; a body choice deciding on a read some configurations vary
 * is an option node; a view holds where its consumer and the body options it is
 * built through hold — and over one configuration's declarations (a union of no
 * choice) it is that configuration's ({@link buildTemplateForwardViews}).
 *
 * Where a finding about a view is reported is its projection's PLACE MAP: a
 * path inside a forwarded value moves to where the consumer wrote it, in the
 * consumer's file (`routes[0].returns[0].status` → `workflows[0].returns[0].status`),
 * a message quoting places rendered from where they now stand; a path the map
 * does not move is a place the body wrote — the definition's when its own check
 * makes the same finding there, and otherwise reported at the consumer, naming
 * the entry and the field. A forward that also
 * violates a constraint the enclosing kind restates is reported ONCE — the
 * consumer's own diagnostic at that path and code wins.
 *
 * A CEL expression belongs to the one resource that evaluates it. The enclosing
 * kind evaluates a forwarded value only where its own schema marks the path
 * compile-eval (the kernel expands those at `create()`, so the value forwarded is
 * already data); everywhere else the kernel leaves the expression compiled and
 * the entry's controller evaluates it. So the consumer's check at a forwarded
 * path defers to the view, and the view skips what its consumer evaluates.
 *
 * Views are built for the entry's own modules' declarations only, like every
 * other declaration check — one written inside another, inline or as a scope
 * member, included, reported where it is written there — and nest: an entry
 * whose kind is itself templated is a consumer in turn. Browser-safe.
 */

type Segment = string | number;

/** The option taken at one depth of a forward's place, where a lifted body
 *  choice decides it. */
export interface ForwardRoute {
  readonly depth: number;
  readonly index: number;
}

/** One forward inside a template body entry. */
export interface TemplateForward {
  /** Where it sits in the entry (`routes`, `openapi.info.title`, `mounts[0].mount`). */
  readonly at: readonly Segment[];
  /** The `self` path it forwards (`["workflows"]`); an index a loop's binding
   *  read is the key or index it read. */
  readonly self: readonly Segment[];
  /** A loop binding's forward, as one consumer's expansion resolved it: what
   *  the consumer wrote at these keys. */
  readonly consumer?: ConsumerForward["__templateForward"];
  /** The options of a lifted body taken on the way, outermost first. */
  readonly route: readonly ForwardRoute[];
  readonly options: readonly AlternativeOption[];
}

/** The `self` path a value forwards verbatim, indexing nothing, in any
 *  spelling a `!cel` arrives in, or undefined when it is anything else. The
 *  reading is the kernel's. */
export function selfForwardPath(value: unknown): string[] | undefined {
  const source = celSource(value);
  return source === undefined ? undefined : plainSelfPath(source);
}

/** Every bare `self.<path>` forward in a body entry, outside its `kind` and
 *  `metadata`. A forward is a leaf: nothing below one is written. A place a
 *  lifted body choice decides is read in each of its options. */
export function templateForwardsOf(entry: unknown): TemplateForward[] {
  const out: TemplateForward[] = [];
  const visit = (value: unknown, at: Segment[], route: ForwardRoute[], options: readonly AlternativeOption[]): void => {
    if (isAlternatives(value)) {
      value.options.forEach((option, index) => {
        if (option.present) visit(option.value, at, [...route, { depth: at.length, index }], [...options, option]);
      });
      return;
    }
    if (at.length > 0 && isConsumerForward(value)) {
      const forward = value.__templateForward;
      out.push(forward.self ? { at, self: forward.keys, route, options } : { at, self: [], consumer: forward, route, options });
      return;
    }
    const self = at.length > 0 ? selfForwardPath(value) : undefined;
    if (self) {
      out.push({ at, self, route, options });
      return;
    }
    if (isOpaque(value)) return;
    if (Array.isArray(value)) {
      value.forEach((item, i) => visit(item, [...at, i], route, options));
      return;
    }
    if (!value || typeof value !== "object") return;
    for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
      if (at.length === 0 && (key === "kind" || key === "metadata")) continue;
      visit(child, [...at, key], route, options);
    }
  };
  visit(entry, [], [], []);
  return out;
}

/** `["routes", 0, "returns"]` → `routes[0].returns` — the spelling CEL sites,
 *  schema issues and position lookups share. */
export function formatPath(segments: readonly Segment[]): string {
  let out = "";
  for (const segment of segments) {
    if (typeof segment === "number") out += `[${segment}]`;
    else out = appendConcreteKey(out, segment);
  }
  return out;
}

/** One view of a configuration's analysis, as the analysis holds it. */
export interface ForwardedEntry {
  readonly view: ResourceManifest;
  /** The entry's kind as its consumer's file spells it. */
  readonly entryKind: string;
  readonly entryName: string;
  /** The declaration whose value this view holds — the consumer, or a view one
   *  template further out. */
  readonly upstream: ResourceManifest;
  /** Into `upstream`'s paths. */
  readonly links: readonly ForwardLink[];
  /** The consumer a diagnostic is reported at, as the analysis names it. */
  readonly root: ResourceManifest;
  /** Where each of the view's places is written in its root's document. */
  readonly places: PlaceMap;
  /** The identity a finding is reported under, where it is not the root's
   *  own: a whole document a tag declares is reported under the tag. */
  readonly reportedAs?: { readonly kind: string; readonly name: string };
  /** Where the root's projected positions are written, where a forward's place
   *  is written rather than projected: a message names a forwarded place as it
   *  stands in the root. */
  readonly rootPlaces?: PlaceMap;
  /** What the view holds of the body itself. */
  readonly body: ViewBody;
  /** Where the body dispatches the entry. */
  readonly dispatches: readonly BodyDispatch[];
  /** Set for an entry whose kind is entered only by being called. */
  readonly invoked?: true;
  /** The call handing the entry what its upstream was called with, if any is. */
  readonly call?: HeldEntryCall;
  /** For what a `base:` mapping wrote inline, which goes by its place
   *  ({@link entryName}): that mapping's definition, and the name the entry is
   *  created under. */
  readonly mapped?: MappedEntry;
}

/** What a `base:` mapping wrote inline, as a body entry. */
export interface MappedEntry {
  readonly mapper: ResourceDefinition;
  readonly name: string;
}

const NO_PLACES: ReadonlySet<string> = new Set();

/** The views a configuration's analysis carries, and the questions asked of
 *  them. */
export class TemplateForwardViews {
  /** Every view. */
  readonly manifests: ResourceManifest[] = [];
  /** What the views' own slots extracted — a view's diagnostics reach it
   *  through `xTeloOrigin`, like any extraction's. */
  readonly extractions: ResourceManifest[] = [];
  private readonly byView = new Map<ResourceManifest, ForwardedEntry>();
  private readonly byName = new Map<string, ForwardedEntry>();
  /** Each extraction and the consumer its view was built for. */
  readonly drawnFor = new Map<ResourceManifest, ResourceManifest>();
  private readonly outgoing = new Map<ResourceManifest, ForwardedEntry[]>();
  private readonly sites = new Map<ResourceManifest, CelEvalSites>();
  /** The first {@link drawnNamed} extractions, by name. */
  private readonly drawnByName = new Map<string, ResourceManifest[]>();
  private drawnNamed = 0;
  /** Where each view's declarations were drawn out, of the first `count` extractions. */
  private drawnPlaces: { readonly count: number; readonly places: ReadonlyMap<ResourceManifest, ReadonlySet<string>> } | undefined;
  /** Each holder with a view, and the definition whose body it expands — its
   *  own, or the controller-bearing ancestor's it runs. */
  private readonly runners = new Map<ResourceManifest, ResourceDefinition>();

  /** Everything to analyze beside the manifests the views were built from. */
  get analyzed(): ResourceManifest[] {
    return [...this.manifests, ...this.extractions];
  }

  addHolder(manifest: ResourceManifest, sites: CelEvalSites): void {
    this.sites.set(manifest, sites);
  }

  addRunner(holder: ResourceManifest, runner: ResourceDefinition): void {
    this.runners.set(holder, runner);
  }

  /** Every declaration a view was built for, with the definition whose body
   *  holds the entries it forwards into. */
  holders(): IterableIterator<[ResourceManifest, ResourceDefinition]> {
    return this.runners.entries();
  }

  /** The consumer `declaration` was built for: a view's, or that of the view
   *  whose slot drew it out; undefined for any other declaration. */
  rootOf(declaration: ResourceManifest): ResourceManifest | undefined {
    return this.byView.get(declaration)?.root ?? this.drawnFor.get(declaration);
  }

  /** The view of every body entry `holder` forwards into. */
  entriesOf(holder: ResourceManifest): readonly ForwardedEntry[] {
    return this.outgoing.get(holder) ?? [];
  }

  /** Each view with the consumer its diagnostics are reported at. */
  consumers(): Array<readonly [ResourceManifest, ResourceManifest]> {
    return [...this.byView].map(([view, entry]) => [view, entry.root] as const);
  }

  /** The view of the body entry named `entryName` that `holder` forwards into —
   *  of what the `base:` of `mapper` writes inline, where one is given: two
   *  mappings of one chain, and the body beneath them, each name their own. */
  viewFor(holder: ResourceManifest, entryName: string, mapper?: ResourceDefinition): ResourceManifest | undefined {
    const writer = mapper && canonicalKindOf(mapper);
    return this.outgoing.get(holder)?.find(
      ({ mapped, entryName: shown }) =>
        (mapped?.name ?? shown) === entryName && (mapped && canonicalKindOf(mapped.mapper)) === writer,
    )?.view;
  }

  /** What `view` is a view of: undefined for any other declaration. */
  entryOf(view: ResourceManifest): ForwardedEntry | undefined {
    return this.byView.get(view);
  }

  /** Whether anything ever calls `view` ({@link reachesCall}). */
  isCalled(view: ResourceManifest): boolean {
    let known = this.called.get(view);
    if (known === undefined) {
      known = reachesCall(view, (each) => {
        const entry = this.byView.get(each);
        if (!entry?.invoked) return "called";
        return [...(entry.call || entry.dispatches.length > 0 ? [entry.upstream] : []), ...this.viewsReferencing(each)];
      });
      this.called.set(view, known);
    }
    return known;
  }

  private readonly called = new WeakMap<ResourceManifest, boolean>();
  private referencing: { readonly count: number; readonly byName: ReadonlyMap<string, ReadonlySet<ResourceManifest>> } | undefined;

  /** The views holding a reference to `view`, in themselves or in what was drawn out of them. */
  private viewsReferencing(view: ResourceManifest): Iterable<ResourceManifest> {
    const count = this.manifests.length + this.extractions.length;
    if (this.referencing?.count !== count) {
      const byName = new Map<string, Set<ResourceManifest>>();
      const visit = (value: unknown, holder: ResourceManifest): void => {
        if (value === null || typeof value !== "object") return;
        if (isResolvedReference(value)) {
          const known = byName.get(value.name);
          if (known) known.add(holder);
          else byName.set(value.name, new Set([holder]));
        } else for (const each of Object.values(value)) visit(each, holder);
      };
      for (const each of this.manifests) visit(each, each);
      for (const each of this.extractions) {
        const holder = this.viewHolding(each)?.view;
        if (holder) visit(each, holder);
      }
      this.referencing = { count, byName };
    }
    return this.referencing.byName.get(view.metadata!.name as string) ?? [];
  }

  /** Where the declaration a view was built from writes the value at `path` of
   *  `m`: the view, or a declaration drawn out of it. For a value that came to
   *  the view inside the declaration a body further out wrote around it, where
   *  that body's own consumer writes it (`DeclarationRequests.forwardedFrom`). */
  forwardedFrom(m: ResourceManifest, path: string): { manifest: ResourceManifest; path: string } | undefined {
    return this.forwardedAround(m, path, []);
  }

  /** {@link forwardedFrom} of the value at `path` of `m`, held by the
   *  declaration at `within` of it. */
  private forwardedAround(m: ResourceManifest, path: string, within: readonly Segment[]): { manifest: ResourceManifest; path: string } | undefined {
    const holding = this.viewHolding(m);
    const entry = holding && this.byView.get(holding.view);
    if (!entry) return undefined;
    const at = formatPath([...holding.at, ...parseKeys(path)]);
    const inline = formatPath([...holding.at, ...within]);
    const from = upstreamPathOf(entry.links, at, inline);
    if (from !== undefined) return { manifest: entry.upstream, path: from };
    const moved = movedWith(entry.links, at, inline);
    return moved && this.forwardedAround(entry.upstream, moved.path, parseKeys(moved.within));
  }

  /** The view `m` is, or was drawn out of, and where in it. */
  private viewHolding(m: ResourceManifest): { readonly view: ResourceManifest; readonly at: readonly Segment[] } | undefined {
    const at: Segment[] = [];
    let holder = m;
    while (!this.byView.has(holder)) {
      if (!this.drawnFor.has(holder)) return undefined;
      const origin = (holder.metadata as { xTeloOrigin?: { parentName?: string; keysFromParent?: Segment[] } } | undefined)?.xTeloOrigin;
      const parent = origin?.parentName === undefined ? undefined : this.drawnIn(origin.parentName, holder);
      if (!parent) return undefined;
      at.unshift(...(origin!.keysFromParent ?? []));
      holder = parent;
    }
    return { view: holder, at };
  }

  /** The view, or the declaration drawn out of the same consumer's, named `name`. */
  private drawnIn(name: string, drawn: ResourceManifest): ResourceManifest | undefined {
    const root = this.drawnFor.get(drawn);
    const known = this.byName.get(name);
    if (known) return known.view;
    for (; this.drawnNamed < this.extractions.length; this.drawnNamed++) {
      const each = this.extractions[this.drawnNamed]!;
      const named = String(each.metadata?.name);
      const list = this.drawnByName.get(named);
      if (list) list.push(each);
      else this.drawnByName.set(named, [each]);
    }
    return this.drawnByName.get(name)?.find((m) => this.drawnFor.get(m) === root);
  }

  /** The definition whose body wrote the value `view` holds at `path` — none
   *  for a place its consumer's forward moves there, or for no view. */
  bodyWriterAt(view: ResourceManifest, path: string): ResourceManifest | undefined {
    const entry = this.byView.get(view);
    if (!entry || forwardPointOf(entry.places, path)) return undefined;
    return (entry.mapped?.mapper ?? this.runners.get(entry.upstream)) as unknown as ResourceManifest | undefined;
  }

  /** True when the body wrote the value `view` holds at `path` whole — no
   *  forward moves a place at, above or beneath it — so the definition's own
   *  check judges it exactly as the view would. */
  bodyWroteWhole(view: ResourceManifest, path: string): boolean {
    const entry = this.byView.get(view);
    if (!entry) return false;
    const keys = parseKeys(path);
    return !entry.places.mappings.some((mapping) => {
      const shared = Math.min(mapping.from.length, keys.length);
      for (let i = 0; i < shared; i++) if (String(mapping.from[i]) !== String(keys[i])) return false;
      return true;
    });
  }

  /** True when `view` holds, at `path`, a body reference aimed at a sibling
   *  entry's view. */
  holdsSiblingReference(view: ResourceManifest, path: string): boolean {
    return this.byView.get(view)?.body.siblings.includes(path) ?? false;
  }

  /** True when the value a view holds at `path` was evaluated before it was
   *  forwarded: a consumer up the chain marks the path it came from
   *  compile-eval, so the entry receives the result. */
  evaluatedBefore(view: ResourceManifest, path: string): boolean {
    const entry = this.byView.get(view);
    return entry ? this.evaluatedUpstream(entry, path) : false;
  }

  addEntry(entry: ForwardedEntry): void {
    this.manifests.push(entry.view);
    this.byView.set(entry.view, entry);
    this.byName.set(entry.view.metadata!.name as string, entry);
    const list = this.outgoing.get(entry.upstream);
    if (list) list.push(entry);
    else this.outgoing.set(entry.upstream, [entry]);
  }

  /**
   * Whether the CEL at `path` on `manifest` is checked by another resource: a
   * value `manifest`'s kind forwards without evaluating (the entry evaluates it),
   * or a value a view holds that its consumer already evaluated at compile time.
   * What a view hands on inside an inline declaration is judged in the view
   * further in that draws the declaration out too, whatever evaluates it.
   */
  defersCel(manifest: ResourceManifest, path: string): boolean {
    const forwards = this.outgoing.get(manifest);
    if (
      forwards?.some((entry) => entry.links.some((link) => covers(link.from, path))) &&
      celEvalModeAt(this.sitesOf(manifest), path) !== "compile"
    ) {
      return true;
    }
    if (this.evaluatedBefore(manifest, path)) return true;
    const drawn = this.drawnFor.has(manifest) ? this.viewHolding(manifest) : undefined;
    return drawn !== undefined && drawn.at.length > 0 && this.drawnFurtherIn(drawn.view, formatPath(drawn.at));
  }

  /** Whether a view built from `view`, or from one built from it, draws out the
   *  declaration `view` holds at `at`. */
  private drawnFurtherIn(view: ResourceManifest, at: string): boolean {
    return this.entriesOf(view).some((entry) =>
      entry.links.some((link) => {
        if (link.crossed || !covers(link.from, at)) return false;
        const there = `${link.at}${at.slice(link.from.length)}`;
        return this.drawnAt(entry.view).has(there) || this.drawnFurtherIn(entry.view, there);
      }),
    );
  }

  /** Where declarations were drawn out of `view`, once every one was. */
  private drawnAt(view: ResourceManifest): ReadonlySet<string> {
    if (this.drawnPlaces?.count !== this.extractions.length) {
      const places = new Map<ResourceManifest, Set<string>>();
      for (const declared of this.extractions) {
        const found = this.viewHolding(declared);
        if (!found) continue;
        const known = places.get(found.view);
        if (known) known.add(formatPath(found.at));
        else places.set(found.view, new Set([formatPath(found.at)]));
      }
      this.drawnPlaces = { count: this.extractions.length, places };
    }
    return this.drawnPlaces.places.get(view) ?? NO_PLACES;
  }

  private evaluatedUpstream(entry: ForwardedEntry, path: string): boolean {
    const link = entry.links.find((l) => covers(l.at, path));
    if (!link) return false;
    const upstreamPath = link.from + path.slice(link.at.length);
    if (celEvalModeAt(this.sitesOf(entry.upstream), upstreamPath) === "compile") return true;
    const outer = this.byView.get(entry.upstream);
    return outer ? this.evaluatedUpstream(outer, upstreamPath) : false;
  }

  private sitesOf(manifest: ResourceManifest): CelEvalSites {
    return this.sites.get(manifest) ?? NO_CEL_EVAL_SITES;
  }

  /** The view entry a diagnostic is about, by the view's name. */
  entryAbout(d: AnalysisDiagnostic): ForwardedEntry | undefined {
    const name = (d.data as { resource?: { name?: unknown } } | undefined)?.resource?.name;
    return typeof name === "string" ? this.byName.get(name) : undefined;
  }

  /** True when the analysis holds a view at all. */
  get holdsViews(): boolean {
    return this.byName.size > 0;
  }
}

/** The forward a place map moves `path` with: the outermost moved place at or
 *  above it, or undefined when nothing moves it. */
export function forwardPointOf(places: PlaceMap, path: string): PlaceMapping | undefined {
  const keys = parseKeys(path);
  let match: PlaceMapping | undefined;
  for (const mapping of places.mappings) {
    if (mapping.from.length > keys.length || !mapping.from.every((key, i) => String(key) === String(keys[i]))) continue;
    if (!match || mapping.from.length < match.from.length) match = mapping;
  }
  return match;
}

/** The space of one configuration: no dimension, every holding everywhere. */
const ONE_CONFIGURATION = new ConditionSpace([]);

/**
 * The views of one configuration's declarations — `manifests`, whose
 * references are already resolved (after Phase 2.5), so a view holds exactly
 * what the kernel forwards: {@link buildForwardViews} over them as a union of no
 * choice, each view projected, normalized and placed by its place map.
 */
export function buildTemplateForwardViews(
  /** The declarations whose forwards are viewed. */
  manifests: readonly ResourceManifest[],
  /** What a reference a crossing reads through resolves to. */
  names: NameResolution,
  /** The declarations a named shape's `extends` parents resolve against. */
  declarations: DeclarationRequests,
  registry: DefinitionRegistry,
  aliases: AliasResolver,
  scopes: { aliasesByModule: Map<string, AliasResolver>; rootModules: ReadonlySet<string> },
  /** The body a consumer's kind runs, as that consumer expands it — a body
   *  holding an expansion construct; absent, the body as written. */
  bodyOf?: ForwardViewInput["bodyOf"],
  /** What a holder gives its runner's body: its views' binding. */
  bindingOf?: ForwardViewInput["bindingOf"],
  /** The named shapes a schema `$ref` names; the registry's when absent. */
  shapes?: NamedShapeLookup,
): TemplateForwardViews {
  const union = expandUnion([], ONE_CONFIGURATION, new Map());
  const taken = new Set<string>();
  for (const m of manifests) if (typeof m.metadata?.name === "string") taken.add(m.metadata.name);
  const built = buildForwardViews({
    union,
    consumers: manifests.map((manifest) => ({ condition: TRUE, manifest, holder: manifest, at: [], path: [] })),
    crossing: resolvedCrossing(names, declarations, registry, aliases, scopes.aliasesByModule),
    registry,
    aliases,
    scopes,
    ...(bodyOf ? { bodyOf } : {}),
    ...(bindingOf ? { bindingOf } : {}),
    ...(shapes ? { shapes } : {}),
    taken,
  });
  const views = new TemplateForwardViews();
  // A view built from a view is analysed beside the one it was built from.
  const settled = new Map<ResourceManifest, ResourceManifest>();
  for (const view of built.views) {
    const projected = union.project(view.manifest, {});
    const root = view.root.manifest;
    // An inline declaration the consumer's kind declares no slot for reaches
    // the view unextracted; the entry's slot extracts it, as a resource of
    // its own kind, exactly as it would for a top-level declaration.
    const [normalized, ...extracted] = normalizeInlineResources(
      [cloneForMutation(projected.value) as ResourceManifest],
      registry,
      aliases,
      scopes.aliasesByModule,
    );
    settled.set(view.manifest, normalized!);
    for (const declared of [normalized!, ...extracted]) declareInScopeOf(declared, root);
    views.extractions.push(...extracted);
    for (const declared of extracted) views.drawnFor.set(declared, root);
    views.addEntry({
      view: normalized!,
      entryKind: view.entryKind,
      entryName: view.entryName,
      upstream: settled.get(view.upstream) ?? view.upstream,
      links: view.links,
      root,
      places: projected.places,
      body: view.body,
      dispatches: view.dispatches,
      ...(view.invoked ? { invoked: true as const } : {}),
      ...(view.call ? { call: view.call } : {}),
      ...(view.mapped ? { mapped: view.mapped } : {}),
    });
  }
  for (const [manifest, sites] of built.sites) views.addHolder(settled.get(manifest) ?? manifest, sites);
  for (const [holder, runner] of built.runners) views.addRunner(settled.get(holder) ?? holder, runner);
  return views;
}

/**
 * Every object written beneath a declaration of the union, at any depth and in
 * every option, whose kind runs a template body of the entry's own modules —
 * each as {@link recordsBeneath} finds it. Which of them a run analyses as a
 * declaration is the run's to say; this only finds where to ask.
 */
export function nestedCandidatesOf(
  union: ConditionedExpansion,
  registry: DefinitionRegistry,
  aliases: AliasResolver,
  scopes: { aliasesByModule: Map<string, AliasResolver>; rootModules: ReadonlySet<string> },
): NestedCandidate[] {
  const { space } = union;
  const resolveDef = moduleScopedDefResolver<ResourceDefinition>(registry, aliases, scopes);
  const out: NestedCandidate[] = [];
  for (const declaration of union.declarations) {
    const m = declaration.manifest;
    if (!isConsumer(m, scopes.rootModules)) continue;
    const runsTemplate = (kind: string): boolean => {
      const definition = definitionInScope<ResourceDefinition>(registry, kind, m.metadata, aliases, scopes.aliasesByModule);
      return definition?.kind === "Telo.Definition" && templateRunnerOf(definition, resolveDef) !== undefined;
    };
    out.push(...recordsBeneath(space, declaration, (record) => typeof record.kind === "string" && runsTemplate(record.kind)));
  }
  return out;
}

/** A nested declaration as a consumer the view builder reads: its value as
 *  written, under the name the runs give it, declared in the module of the
 *  declaration holding it. */
export function nestedConsumerManifest(value: Record<string, unknown>, holding: ResourceManifest, name: string): ResourceManifest {
  const holderMeta = { ...(holding.metadata as Record<string, unknown>) };
  delete holderMeta.xTeloOrigin;
  delete holderMeta.xTeloInvocationContext;
  delete holderMeta.xTeloChoice;
  const own = value.metadata && typeof value.metadata === "object" ? (value.metadata as Record<string, unknown>) : {};
  return { ...value, metadata: { ...holderMeta, ...own, name } } as unknown as ResourceManifest;
}

/**
 * The placement of views a key holds as regions of the union, each normalized
 * on its own: a finding about one is placed by the place map of the view's
 * projection and reported at its consumer, or dropped where the map moves
 * nothing.
 */
export function placedViews(
  entries: readonly {
    /** The view as normalized, then what extraction drew out of it. */
    readonly manifests: readonly ResourceManifest[];
    readonly entryKind: string;
    readonly entryName: string;
    readonly root: ResourceManifest;
    readonly reportedAs?: { readonly kind: string; readonly name: string };
    readonly places: PlaceMap;
    readonly rootPlaces: PlaceMap;
    readonly body?: ViewBody;
  }[],
): TemplateForwardViews {
  const views = new TemplateForwardViews();
  for (const entry of entries) {
    if (!entry.body) {
      throw new Error(`internal: the forward view of the body entry '${entry.entryName}' holds nothing of its body.`);
    }
    const [view, ...drawn] = entry.manifests;
    views.extractions.push(...drawn);
    views.addEntry({
      view: view!,
      entryKind: entry.entryKind,
      entryName: entry.entryName,
      upstream: entry.root,
      links: [],
      root: entry.root,
      places: entry.places,
      rootPlaces: entry.rootPlaces,
      ...(entry.reportedAs ? { reportedAs: entry.reportedAs } : {}),
      body: entry.body,
      dispatches: [],
    });
  }
  return views;
}

/** A configuration's references: resolved, each naming one declaration. */
function resolvedCrossing(
  names: NameResolution,
  declarations: DeclarationRequests,
  registry: DefinitionRegistry,
  aliases: AliasResolver,
  aliasesByModule: Map<string, AliasResolver>,
): ForwardCrossing {
  const siteSets = new WeakMap<ResourceManifest, Set<string>>();
  return {
    read: namedShapeReading(declarations),
    isSite: (holder, keys) => {
      let sites = siteSets.get(holder);
      if (!sites) {
        const scope = moduleAliasScope(holder.metadata, aliases, aliasesByModule);
        sites = new Set(
          registry
            .referenceSites(holder, scope, aliasesByModule)
            .filter((site) => site.refs.length > 0)
            .map((site) => site.path),
        );
        siteSets.set(holder, sites);
      }
      return sites.has(formatPath(keys));
    },
    targets: (value, holder) => {
      const reference = referenceValueOf(value);
      if (!reference) return undefined;
      const scope = moduleAliasScope(holder.metadata, aliases, aliasesByModule);
      // A scope member's own fields read its scope's names first.
      const declaration = declarationOf(
        resolveReferenceOutcome(
          names,
          reference,
          moduleOf(holder),
          (alias) => scope?.moduleForAlias(alias),
          declaringScopeOf(holder),
          holder,
        ),
      );
      return [{ declaration, holding: EVERYWHERE }];
    },
  };
}

/** True when `path` is `prefix` or lies below it. */
function covers(prefix: string, path: string): boolean {
  return path === prefix || path.startsWith(`${prefix}.`) || path.startsWith(`${prefix}[`);
}

/** A node the view holds at `at` is what its upstream declaration wrote at
 *  `from` — the CEL deferral reads these, in the upstream's own paths. */
export interface ForwardLink {
  readonly at: string;
  readonly from: string;
  /** Set where the forward read on across the reference at `from`. */
  readonly crossed?: true;
  /** Where the body's choices place it at `at`: two branches may hand
   *  different values on to one place. Absent, wherever the view holds. */
  readonly holding?: Holding;
}

/** The links of `links` holding where `held` says. */
export function linksWhere(links: readonly ForwardLink[], held: (holding: Holding) => boolean): readonly ForwardLink[] {
  return links.some((link) => link.holding) ? links.filter((link) => !link.holding || held(link.holding)) : links;
}

/** The upstream path of the value at `path` of a view: through the innermost
 *  link leading to it, the reference itself where that link crosses one. None
 *  for a value the body wrote, or one forwarded with the declaration at
 *  `within`. */
export function upstreamPathOf(links: readonly ForwardLink[], path: string, within: string): string | undefined {
  let found: ForwardLink | undefined;
  for (const link of links) {
    if (!covers(link.at, path) || (within !== "" && covers(link.at, within))) continue;
    if (!found || link.at.length > found.at.length) found = link;
  }
  if (!found) return undefined;
  if (found.crossed) return found.from;
  const rest = path.slice(found.at.length);
  return found.from === "" ? rest.replace(/^\./, "") : found.at === "" && rest !== "" && !rest.startsWith("[") ? `${found.from}.${rest}` : found.from + rest;
}

/** Where the upstream holds the value at `path` of a view, and the declaration
 *  at `within` a link moved there around it: none for one the body wrote. */
export function movedWith(links: readonly ForwardLink[], path: string, within: string): { readonly path: string; readonly within: string } | undefined {
  if (within === "") return undefined;
  const from = upstreamPathOf(links, path, "");
  const holder = upstreamPathOf(links, within, "");
  return from === undefined || holder === undefined ? undefined : { path: from, within: holder };
}

/** What a template body wrote, as its own check finds it. */
export interface WrittenInBody {
  /** The definition whose body, or `base:` mapping, wrote it. */
  readonly writtenBy: { readonly name: unknown; readonly source: unknown };
  /** Where, from the entry the body names, or from its `base:`. */
  readonly place: string;
  /** What the consumer gives that definition's own dimensions. */
  readonly binding?: ViewBinding;
  /** The definition is a dependency's: its own check judges what it wrote. */
  readonly dependency: boolean;
  /** Read in an entry that goes by its place: one the body, or a mapping, wrote
   *  inline under no name. */
  readonly byPlace: boolean;
}

/** Who wrote the places of a view its consumer wrote none of: the body holding
 *  the entry, or one further out that forwarded the value into it. */
export class ViewWriter {
  constructor(
    private readonly own: Omit<WrittenInBody, "place"> & { readonly entry: string },
    private readonly links: readonly ForwardLink[],
    private readonly upstream: ViewWriter | undefined,
  ) {}

  get byPlace(): boolean {
    return this.own.byPlace;
  }

  /** Whether the body, or the mapping, holding the view's entry is `definition`'s. */
  isOf(definition: ResourceManifest): boolean {
    const { name, source } = this.own.writtenBy;
    return definition.metadata?.name === name && (definition.metadata as { source?: unknown } | undefined)?.source === source;
  }

  /** What wrote the value the view holds at `path`. */
  at(path: string): WrittenInBody {
    const from = upstreamPathOf(this.links, path, "");
    if (from !== undefined && this.upstream) return { ...this.upstream.at(from), byPlace: this.own.byPlace };
    // One the consumer's own value leads to is no dependency's.
    return { ...this.here(path), ...(from === undefined ? {} : { dependency: false }) };
  }

  /** The view's own entry at `path`, whatever wrote the value it holds there. */
  here(path: string): WrittenInBody {
    const { entry, ...own } = this.own;
    return { ...own, place: joinConcretePath(entry, path) };
  }
}

/** A reference a forward read across: where it stands in the declaration
 *  holding it (a choice node transparent), and the path read on in each
 *  declaration it names. */
export interface ForwardCrossed {
  readonly holder: ResourceManifest;
  readonly at: readonly Segment[];
  readonly rest: readonly Segment[];
}

/** One view as the builder made it. */
export interface BuiltView {
  /** The view — over every configuration at once, every value a consumer
   *  wrote that a choice decides an option node; the forwarded values behind
   *  option nodes MOVED to where the consumer wrote them, so a projection's
   *  place map is where each finding is reported. */
  readonly manifest: ResourceManifest;
  /** Where it holds: its consumer's holding AND the body options it is built
   *  through. */
  readonly holding: Holding;
  /** The declaration of the input whose values it holds — a view built from a
   *  view holds its root consumer's. */
  readonly root: ConditionedDeclaration;
  /** The declaration this view was built from: the root, or a view. */
  readonly upstream: ResourceManifest;
  readonly entryKind: string;
  readonly entryName: string;
  /** Into `upstream`'s paths. */
  readonly links: readonly ForwardLink[];
  /** Every reference its forwards read across. */
  readonly crossed: readonly ForwardCrossed[];
  readonly definition: ResourceDefinition;
  /** What it holds of the body itself. */
  readonly body: ViewBody;
  /** Where the body dispatches the entry. */
  readonly dispatches: readonly BodyDispatch[];
  /** Set for an entry whose kind is entered only by being called. */
  readonly invoked?: true;
  /** The call handing the entry what its upstream was called with, if any is. */
  readonly call?: HeldEntryCall;
  /** Set on what a `base:` mapping wrote inline. */
  readonly mapped?: MappedEntry;
}

/** What one build read and made. */
export interface BuiltViews {
  readonly views: readonly BuiltView[];
  /** Each holder with a view, and the definition whose body it expands. */
  readonly runners: ReadonlyMap<ResourceManifest, ResourceDefinition>;
  /** Where each holder's own kind evaluates CEL. */
  readonly sites: ReadonlyMap<ResourceManifest, CelEvalSites>;
}

/** What decides where a declaration holds a reference, and what one names. */
export interface ForwardCrossing {
  /** Whether `keys` of `holder` is one of its reference sites where `holding`
   *  holds. */
  isSite(holder: ResourceManifest, keys: readonly Segment[], holding: Holding): boolean;
  /** Every declaration the reference `value` names, read by `holder`, each
   *  where it names it, with the module declaring it where its own metadata
   *  does not say (a scope member as written, its scope holder's); undefined
   *  when `value` is no reference. */
  targets(
    value: unknown,
    holder: ResourceManifest,
    holding: Holding,
  ):
    | readonly { readonly declaration: ResourceManifest | undefined; readonly holding: Holding; readonly module?: string }[]
    | undefined;
  /** A declaration a crossing reached, as it is read past the reference: a
   *  named shape with its `extends` parents folded (`namedShapeReading`), as
   *  the kernel reads it. */
  read(declaration: ResourceManifest): ResourceManifest;
}

/** A body as one consumer expands it, and whether the expansion refused a
 *  choice or a repeat in it — leaving it incomplete. */
export interface ConsumerBody {
  readonly definition: ResourceManifest;
  readonly refused: boolean;
  /** Where each item a repeat emitted stands in it. */
  readonly emitted: readonly (readonly Segment[])[];
}

/** What the one view builder reads: the declarations whose forwards are
 *  viewed, in the union holding them — a projection of each view is read
 *  through it. A configuration's own declarations are a union of no choice. */
export interface ForwardViewInput {
  readonly union: ConditionedExpansion;
  readonly consumers: readonly ConditionedDeclaration[];
  readonly crossing: ForwardCrossing;
  readonly registry: DefinitionRegistry;
  /** The named shapes a schema `$ref` names; the registry's when absent. */
  readonly shapes?: NamedShapeLookup;
  readonly aliases: AliasResolver;
  readonly scopes: { aliasesByModule: Map<string, AliasResolver>; rootModules: ReadonlySet<string> };
  /** The body a consumer's kind runs, as that consumer expands it — a body
   *  holding an expansion construct; absent, the body as written. `standing`
   *  is, for a view, the entry it stands for as its body writes it. */
  readonly bodyOf?: (consumer: ResourceManifest, runner: ResourceDefinition, standing?: ResourceManifest) => ConsumerBody | undefined;
  /** What a holder — a consumer, or a view one template further out — gives
   *  the expressions its runner's body reads: its views' binding. */
  readonly bindingOf?: (holder: ResourceManifest, runner: ResourceDefinition, standing?: ResourceManifest) => ViewBinding;
  /** Names a view may not take. */
  readonly taken: ReadonlySet<string>;
}

/** A declaration a view is built for, and where its value came from. */
interface Holder {
  readonly manifest: ResourceManifest;
  readonly definition: ResourceDefinition;
  readonly root: ConditionedDeclaration;
  readonly holding: Holding;
  /** True for a view built from a view: its moved values carry their root
   *  consumer's places, everything else is written nowhere. */
  readonly isView: boolean;
  /** For a view written by a body whose expansion refused a choice or repeat:
   *  what its own bodies hold is that refusal's consequence too. */
  readonly incomplete?: true;
  /** The templated definitions already expanded above this one — a body whose
   *  entry is a kind on this chain would expand forever. */
  readonly chain: ReadonlySet<ResourceDefinition>;
  /** The definition whose `base:` mapping reads this declaration's `self`,
   *  where its views are of what that mapping writes inline. */
  readonly mapper?: ResourceDefinition;
  /** The views of what the mappings read so far write inline. */
  readonly drawn?: DrawnEntries;
  /** For a view, who wrote what it holds. */
  readonly writer?: ViewWriter;
  /** For a view, the entry it stands for: its kind as the body writes it, in
   *  the instance of the body's module its holder reaches. */
  readonly standing?: ResourceManifest;
}

/** A reference to the view of each declaration a holder's `base:` mappings
 *  write inline, by the mapping and the name it is created under. */
class DrawnEntries {
  private readonly views = new Map<ResourceDefinition, Map<string, ResolvedReference>>();
  /** The mapping holding each reference left where a declaration stood. */
  private readonly writers = new Map<ResolvedReference, ResourceDefinition>();

  constructor(mappers: readonly ResourceDefinition[]) {
    for (const mapper of mappers) {
      if (!holdsMappingResources(mapper)) continue;
      readBaseMapping((mapper as { base?: unknown }).base, {
        forward: () => undefined,
        opaque: () => undefined,
        drawn: (reference) => void this.writers.set(reference, mapper),
      });
    }
  }

  set(mapper: ResourceDefinition, name: string, view: ResolvedReference): void {
    const held = this.views.get(mapper);
    if (held) held.set(name, view);
    else this.views.set(mapper, new Map([[name, view]]));
  }

  /** The view of what stood at `reference` of a mapping. */
  at(reference: ResolvedReference): ResolvedReference | undefined {
    const mapper = this.writers.get(reference);
    return mapper && this.views.get(mapper)?.get(reference.name);
  }
}

/** A body a holder's instance creates the entries of. */
interface HeldBody {
  readonly holder: Holder;
  readonly runner: ResourceDefinition;
  readonly body: ResourceManifest;
  /** The mapping between the holder's own values and the body's `self`. */
  readonly base: unknown;
  readonly emitted: ConsumerBody["emitted"];
  readonly incomplete: boolean;
}

/** A forwarded value placed in a view: its node, and the links into its
 *  upstream's own paths. */
interface Sourced {
  readonly node: Alternatives;
  readonly links: readonly { at: Segment[]; from: Segment[]; crossed?: true }[];
  readonly crossed?: readonly ForwardCrossed[];
}

/**
 * THE view builder: the views of every forward made by `input.consumers`,
 * nested templates included. Over a union of every configuration it is lifted
 * — a forwarded value keeps its options in place behind a node moved to where
 * the consumer wrote it, a body choice deciding on a read some configurations
 * vary is an option node, and a view holds where its consumer and the body
 * options it is built through hold; over one configuration's declarations
 * (a union of no choice) the same build is that configuration's.
 */
export function buildForwardViews(input: ForwardViewInput): BuiltViews {
  const { union, registry, aliases, scopes } = input;
  const { space } = union;
  const resolveDef = moduleScopedDefResolver<ResourceDefinition>(registry, aliases, scopes);
  const views: BuiltView[] = [];
  const runners = new Map<ResourceManifest, ResourceDefinition>();
  const sites = new Map<ResourceManifest, CelEvalSites>();
  const named = new Map<string, Holding[]>();
  /** A view's name: its holder's, then its entry's — numbered where a view
   *  holding together with it already took the name. */
  const nameFor = (base: string, holding: Holding): string => {
    for (let n = 1; ; n++) {
      const name = n === 1 ? base : `${base}#${n}`;
      if (input.taken.has(name)) continue;
      const users = named.get(name) ?? [];
      if (users.some((other) => space.and(other.condition, holding.condition) !== FALSE)) continue;
      named.set(name, [...users, holding]);
      return name;
    }
  };

  const queue: Holder[] = [];
  for (const consumer of input.consumers) {
    const m = consumer.manifest;
    if (!isConsumer(m, scopes.rootModules)) continue;
    const definition = definitionInScope<ResourceDefinition>(registry, m.kind, m.metadata, aliases, scopes.aliasesByModule);
    if (!definition || definition.kind !== "Telo.Definition") continue;
    queue.push({
      manifest: m,
      definition,
      root: consumer,
      holding: { condition: consumer.condition, path: consumer.path },
      isView: false,
      chain: new Set([definition]),
    });
  }

  for (let i = 0; i < queue.length; i++) {
    for (const held of bodiesOf(queue[i]!)) viewsOf(held);
  }
  return { views, runners, sites };

  /** What each `base:` mapping between `holder` and the kind it runs writes
   *  inline — read over what the mappings before it build — and that kind's body. */
  function bodiesOf(holder: Holder): HeldBody[] {
    const out: HeldBody[] = [];
    const scope = { defs: registry, aliases, aliasesByModule: scopes.aliasesByModule };
    const mappers = mappingDefinitions(holder.definition, resolveDef, scope);
    const drawn = new DrawnEntries(mappers);
    let above: unknown;
    for (const mapper of mappers) {
      if (holdsMappingResources(mapper)) {
        out.push({ holder: { ...holder, mapper, drawn }, runner: mapper, body: mapper as unknown as ResourceManifest, base: above, emitted: [], incomplete: holder.incomplete === true });
      }
      const { base } = mapper as { base?: unknown };
      above = above === undefined ? base : composedBase(above, base);
    }
    const runner = templateRunnerOf(holder.definition, resolveDef);
    if (runner) {
      const own = out.length > 0 ? above : (holder.definition as { base?: unknown }).base;
      const mapped = runner !== holder.definition && own != null;
      const expanded = mapped ? undefined : input.bodyOf?.(holder.manifest, runner, holder.standing);
      out.push({
        holder: { ...holder, drawn },
        runner,
        body: expanded?.definition ?? hoistedTemplateBody(runner as unknown as ResourceManifest),
        base: runner === holder.definition ? undefined : own,
        emitted: expanded?.emitted ?? [],
        incomplete: holder.incomplete === true || expanded?.refused === true,
      });
    }
    return out;
  }

  function viewsOf({ holder, runner, body, base, emitted, incomplete }: HeldBody): void {
    const entries = forwardedEntries(holder, runner, input, body, emitted, base);
    if (entries.length === 0) return;
    const dispatches = bodyDispatches(body as unknown as Record<string, unknown>, space);
    if (!holder.mapper) runners.set(holder.manifest, runner);
    sites.set(holder.manifest, kindCelEvalSites(holder.definition, registry, registry.shapeLookup));
    /** What calls `entry` with what the holder was called with. */
    const callOf = (entry: BuiltEntry): { call?: HeldEntryCall } => {
      if (holder.mapper) return entry.shown === MAPPING_ROOT ? { call: { definition: runner } } : {};
      const calls = (dispatches.get(entry.name) ?? []).filter(({ key }) => key === "invoke");
      return calls.length === 0 ? {} : { call: { definition: runner, dispatches: calls, inputs: (body as { inputs?: unknown }).inputs } };
    };
    const binding = holder.mapper ? undefined : input.bindingOf?.(holder.manifest, runner, holder.standing);
    const { metadata: writtenIn } = definitionAtInstance(
      runner as unknown as ResourceManifest, holder.standing ?? holder.manifest, scopes.rootModules, registry, { aliases, aliasesByModule: scopes.aliasesByModule },
    );
    const instances = entries.flatMap((entry) => {
      const holding = meet(space, holder.holding, entry.holding);
      if (holding.condition === FALSE && !holder.root.unreachable) return [];
      return [{ entry, holding, name: nameFor(`${holder.manifest.metadata!.name as string}→${entry.shown}`, holding) }];
    });
    // A reference to a sibling names that sibling's view for the same consumer,
    // where both hold.
    for (const { entry, holding } of instances) {
      for (const reference of entry.siblings) {
        const candidates = instances.filter((other) => other.entry.name === reference.sibling);
        const held = space.and(holding.condition, reference.holding.condition);
        const target = candidates.find((other) => space.and(other.holding.condition, held) !== FALSE) ?? candidates[0];
        if (target) reference.aim(canonicalKindOf(target.entry.definition), target.name);
        else reference.keep();
      }
    }
    for (const { entry, holding, name } of instances) {
      if (holder.mapper) holder.drawn?.set(holder.mapper, entry.name, resolvedReference(canonicalKindOf(entry.definition), name));
      const view = { ...entry.body, metadata: viewMetadata(holder.root.manifest, name) } as unknown as ResourceManifest;
      union.hold(view as unknown as object);
      const writtenBy = { name: runner.metadata?.name, source: (runner.metadata as { source?: unknown } | undefined)?.source };
      const writer = new ViewWriter(
        {
          writtenBy,
          entry: entry.shown,
          ...(binding ? { binding } : {}),
          dependency: !isEntryOwned(runner, scopes.rootModules),
          byPlace: entry.byPlace || holder.mapper !== undefined || holder.writer?.byPlace === true,
        },
        entry.links,
        holder.writer,
      );
      views.push({
        manifest: view,
        holding,
        root: holder.root,
        upstream: holder.manifest,
        entryKind: entry.printedKind,
        entryName: entry.shown,
        links: entry.links,
        crossed: entry.crossed,
        definition: entry.definition,
        body: {
          holderKind: holder.manifest.kind,
          writer,
          incomplete,
          noPlace: new NoWrittenPlace(entry.expressions, entry.references),
          siblings: entry.siblings.map((reference) => reference.at),
        },
        dispatches: dispatches.get(entry.name) ?? [],
        ...(entryPointOf(registry.effectiveKindOf(entry.definition)?.role) === "invoke" ? { invoked: true as const } : {}),
        ...callOf(entry),
        ...(holder.mapper ? { mapped: { mapper: holder.mapper, name: entry.name } } : {}),
      });
      sites.set(view, kindCelEvalSites(entry.definition, registry, registry.shapeLookup));
      if (!holder.chain.has(entry.definition)) {
        queue.push({
          manifest: view,
          definition: entry.definition,
          root: holder.root,
          holding,
          isView: true,
          ...(incomplete ? { incomplete: true as const } : {}),
          writer,
          standing: { kind: entry.writtenKind, metadata: writtenIn } as ResourceManifest,
          chain: new Set([...holder.chain, entry.definition]),
        });
      }
    }
  }
}

/** A resource of the entry's own modules, as the per-resource checks select one. */
function isConsumer(m: ResourceManifest, rootModules: ReadonlySet<string>): boolean {
  if (typeof m.kind !== "string" || typeof m.metadata?.name !== "string") return false;
  if (isModuleKind(m.kind) || isKindDocumentOrImport(m)) return false;
  if (isForwardedDeclaration(m) || isInjectedDeclaration(m)) return false;
  const module = (m.metadata as { module?: unknown }).module;
  return typeof module !== "string" || rootModules.has(module);
}

interface BuiltEntry {
  readonly body: Record<string, unknown>;
  readonly definition: ResourceDefinition;
  readonly writtenKind: string;
  /** The kind as the consumer's file reads it, for a message. */
  readonly printedKind: string;
  readonly name: string;
  /** How a message names it: its name, or where a `base:` mapping holds it. */
  readonly shown: string;
  /** It goes by its place: the body wrote it inline, under no name. */
  readonly byPlace: boolean;
  readonly links: ForwardLink[];
  readonly crossed: ForwardCrossed[];
  /** Where the body declares the entry. */
  readonly holding: Holding;
  /** The view's places holding a body expression, by union keys. */
  readonly expressions: string[];
  /** The view's places holding a body reference to no sibling, by union keys. */
  readonly references: string[];
  /** Each reference to a sibling entry the view holds, aimed at that
   *  sibling's view once every view of the holder is named. */
  readonly siblings: SiblingReference[];
}

/** A body reference to anything but a sibling, as written, and where the
 *  view holds it. */
interface ForeignReference {
  readonly value: unknown;
  set(value: unknown): void;
}

/** A reference to a sibling entry, as a view holds it. */
interface SiblingReference {
  readonly sibling: string;
  /** Where the view holds it, by union keys. */
  readonly at: string;
  /** Where the body's choices write it there. */
  readonly holding: Holding;
  /** Aim it at the view `name` of `kind`. */
  aim(kind: string, name: string): void;
  /** No sibling has a view: the reference as written. */
  keep(): void;
}

/** The definition whose body an instance of `definition` runs: its own, or —
 *  for an `extends` child with no body of its own — its controller-bearing
 *  ancestor's, handed its own config or, with `base:`, the mapping over it. */
export function templateRunnerOf(
  definition: ResourceDefinition,
  resolveDef: DefResolver,
): ResourceDefinition | undefined {
  return hasOwnControllerOrTemplate(definition)
    ? definition
    : controllerBearingAncestor(definition, resolveDef);
}

const bodyReadHolders = new WeakMap<object, boolean>();

/** Whether `value` holds an expression or a reference at any depth, in any
 *  option: what a body placing it reads. */
function holdsBodyRead(value: unknown): boolean {
  if (!value || typeof value !== "object") return false;
  const known = bodyReadHolders.get(value);
  if (known !== undefined) return known;
  const holds = isAlternatives(value)
    ? value.options.some((option) => option.present && holdsBodyRead(option.value))
    : isTaggedSentinel(value) || Boolean((value as { __compiled?: unknown }).__compiled) || isResolvedReference(value) || Object.values(value).some(holdsBodyRead);
  bodyReadHolders.set(value, holds);
  return holds;
}

/** Whether what is written in `record`, a declaration a body writes inline, is
 *  read where a body or a `base:` mapping of its kind places it. */
function handsOn(record: Readonly<Record<string, unknown>>, writtenIn: { readonly module: string | undefined }, input: ForwardViewInput): boolean {
  const { registry, aliases, scopes } = input;
  if (typeof record.kind !== "string") return false;
  const definition = definitionInScope<ResourceDefinition>(registry, record.kind, writtenIn, aliases, scopes.aliasesByModule);
  if (definition?.kind !== "Telo.Definition") return false;
  const resolveDef = moduleScopedDefResolver<ResourceDefinition>(registry, aliases, scopes);
  const holdsEntries = (each: ResourceDefinition | undefined) => Array.isArray((each as { resources?: unknown } | undefined)?.resources);
  return (
    (holdsEntries(templateRunnerOf(definition, resolveDef)) ||
      mappingDefinitions(definition, resolveDef, { defs: registry, aliases, aliasesByModule: scopes.aliasesByModule }).some(holdsMappingResources)) &&
    holdsBodyRead(record)
  );
}

/** Every `resources:` entry of `body`, each where the body declares it: an
 *  entry a lifted choice decides is one per option. */
export function bodyEntriesOf(body: Readonly<Record<string, unknown>>, space: ConditionSpace): HeldBodyEntry[] {
  if (body.kind !== "Telo.Definition") return [];
  const resources = body.resources;
  if (!Array.isArray(resources)) return [];
  const out: HeldBodyEntry[] = [];
  const visit = (value: unknown, index: number, holding: Holding) => {
    if (isAlternatives(value)) {
      for (const option of value.options) {
        if (option.present) visit(option.value, index, meet(space, holding, holdingOf(option)));
      }
      return;
    }
    if (!value || typeof value !== "object" || Array.isArray(value)) return;
    if (typeof (value as { kind?: unknown }).kind !== "string") return;
    out.push({ manifest: value as ResourceManifest, index, holding });
  };
  resources.forEach((value, index) => visit(value, index, EVERYWHERE));
  return out;
}

function forwardedEntries(
  holder: Holder,
  runner: ResourceDefinition,
  input: ForwardViewInput,
  /** The runner's body as this consumer expands it. */
  body: ResourceManifest,
  /** Where each item a repeat of the body emitted stands in it. */
  emitted: ConsumerBody["emitted"],
  /** The mapping between the holder's own values and the body's `self`. */
  base: unknown,
): BuiltEntry[] {
  const { registry, aliases, scopes, union } = input;
  const runnerScope = moduleAliasScope(runner.metadata, aliases, scopes.aliasesByModule);
  const canonicalInRunner = (kind: string): string => runnerScope?.resolveKind(kind) ?? kind;
  // A nested kind is written through the alias scope of the module that
  // declared the definition.
  const bodyScope = moduleAliasScope(body.metadata, aliases, scopes.aliasesByModule);
  const definingModule = (body.metadata as { module?: string } | undefined)?.module;
  const out: BuiltEntry[] = [];
  // Each entry's schema ids are minted where the body is written, never where
  // the consumer stands.
  const entries = withNamedInlineEntries(union.space, bodyEntriesOf(body, union.space), definingModule, {
    defs: registry,
    aliases,
    aliasesByModule: scopes.aliasesByModule,
  }, emitted, (record) => handsOn(record, { module: definingModule }, input)).map((entry) => ({
    ...entry,
    manifest: withCanonicalBodySchemaIds(entry.manifest, definingModule, bodyScope),
  }));
  const siblingNames = new Set(
    entries.flatMap((entry) => (typeof entry.manifest.metadata?.name === "string" ? [entry.manifest.metadata.name] : [])),
  );
  for (const entry of entries) {
    const written = entry.manifest.kind;
    const canonical = bodyScope?.resolveKind(written);
    const entryDefinition = registry.resolve(written) ?? (canonical ? registry.resolve(canonical) : undefined);
    if (!entryDefinition) continue;
    const kind = canonicalKindOf(entryDefinition);
    if (registry.resolve(kind) !== entryDefinition) continue;
    // The entry as this consumer instantiates it: what the body writes, each
    // forward then placed over it.
    const { view, expressions, references, foreign, siblings } = instantiatedEntry(
      entry.manifest,
      kind,
      siblingNames,
      (k) => bodyScope?.resolveKind(k) ?? k,
      union,
      definingModule,
      // Through a `base:` mapping `self` is what the mapping builds.
      base == null ? input.bindingOf?.(holder.manifest, runner) : undefined,
    );
    for (const reference of foreign) {
      reference.set(boundInDefiningModule(reference.value, entry.manifest, body, entry.holding, input));
    }
    const links: ForwardLink[] = [];
    const crossed: ForwardCrossed[] = [];
    for (const forward of templateForwardsOf(entry.manifest)) {
      const source = forward.consumer
        ? fromConsumer(holder, forward.consumer, input, base)
        : base == null
          ? fromSelf(holder, forward.self, input)
          : throughBase(base, forward.self, holder, input);
      if (source === ABSENT || (!source && forward.consumer)) {
        // The consumer holds nothing there, so the entry receives nothing — and
        // a loop binding's marker stands for nothing the view can hold.
        unset(view, forward.at, forward.route);
        const at = formatPath(forward.at);
        const kept = expressions.indexOf(at);
        if (kept >= 0) expressions.splice(kept, 1);
        continue;
      }
      // Unknown here: the expression stays, the definition's to judge.
      if (!source) continue;
      place(view, entry.manifest, forward.at, forward.route, source.node, canonicalInRunner, union);
      const at = formatPath(forward.at);
      const kept = expressions.indexOf(at);
      if (kept >= 0) expressions.splice(kept, 1);
      crossed.push(...(source.crossed ?? []));
      const holding = forward.options.reduce((held, option) => meet(union.space, held, holdingOf(option)), EVERYWHERE);
      for (const link of source.links) {
        links.push({
          at: formatPath([...forward.at, ...link.at]),
          from: formatPath(link.from),
          ...(link.crossed ? { crossed: true as const } : {}),
          ...(isEverywhere(holding) ? {} : { holding }),
        });
      }
    }
    const entryName = entry.manifest.metadata?.name;
    const name = typeof entryName === "string" ? entryName : `resources[${entry.index}]`;
    out.push({
      body: view,
      definition: entryDefinition,
      writtenKind: written,
      printedKind: printedKindFor(holder.root.manifest, { kind: written, metadata: body.metadata }),
      name,
      shown: mappingPlaceOf(entry.manifest) ?? name,
      byPlace: entry.place !== undefined,
      links,
      crossed,
      holding: entry.holding,
      expressions,
      references,
      siblings,
    });
  }
  return out;
}

/**
 * A body entry as one consumer instantiates it, before its forwards are
 * placed: every literal as written (an inline declaration's kind canonical),
 * every expression as written beside what it evaluates to for the consumer
 * (its place recorded — the definition's check types it), and every reference to a
 * sibling entry left to be aimed at that sibling's view. A reference to
 * anything else stays as written. Each container is held by the union as
 * written nowhere, so a place inside it moves nowhere.
 */
function instantiatedEntry(
  entry: ResourceManifest,
  kind: string,
  siblingNames: ReadonlySet<string>,
  /** A kind as the body writes it, in canonical form. */
  canonicalKind: (kind: string) => string,
  union: ConditionedExpansion,
  definingModule: string | undefined,
  binding: ViewBinding | undefined,
): {
  view: Record<string, unknown>;
  expressions: string[];
  references: string[];
  foreign: ForeignReference[];
  siblings: SiblingReference[];
} {
  const expressions: string[] = [];
  const references: string[] = [];
  const foreign: ForeignReference[] = [];
  const siblings: SiblingReference[] = [];
  const siblingOf = (value: unknown): string | undefined => {
    if (isRefSentinel(value)) {
      const target = refSentinelTarget(value);
      return target && target.indexes.length === 0 && (target.alias === undefined || target.alias === "Self") && siblingNames.has(target.name)
        ? target.name
        : undefined;
    }
    return isResolvedReference(value) && value.alias === undefined && siblingNames.has(value.name) ? value.name : undefined;
  };
  const copy = (value: unknown, keys: readonly Segment[], set: (v: unknown) => void, holding: Holding): unknown => {
    const sibling = siblingOf(value);
    if (sibling !== undefined) {
      const reference = resolvedReference("", "");
      siblings.push({
        sibling,
        at: formatPath(keys),
        holding,
        aim: (k, name) => {
          reference.kind = k;
          reference.name = name;
        },
        keep: () => set(value),
      });
      return reference;
    }
    if (isAlternatives(value)) {
      const options = value.options.map((option) => {
        const own = { ...option } as { present: boolean; value?: unknown };
        if (option.present) own.value = copy(option.value, keys, (v) => (own.value = v), meet(union.space, holding, holdingOf(option)));
        return own as AlternativeOption;
      });
      return new Alternatives(options);
    }
    if (isConsumerForward(value)) {
      // An indexed `self` forward stays the expression it was written as until
      // the forward is placed over it.
      if (!value.__templateForward.self) return value;
      expressions.push(formatPath(keys));
      return value.__templateForward.self.source;
    }
    if (isRefSentinel(value) || isResolvedReference(value)) {
      references.push(formatPath(keys));
      foreign.push({ value, set });
      return value;
    }
    if (isOpaque(value)) {
      expressions.push(formatPath(keys));
      return isTaggedSentinel(value) ? computedFor(value, definingModule, binding, union.space) : value;
    }
    if (Array.isArray(value)) {
      const items: unknown[] = [];
      value.forEach((item, i) => (items[i] = copy(item, [...keys, i], (v) => (items[i] = v), holding)));
      union.hold(items);
      return inheritSchemaPlace(items, value);
    }
    if (isLiteralRecord(value)) {
      const record: Record<string, unknown> = {};
      for (const [key, field] of Object.entries(value as Record<string, unknown>)) {
        record[key] = copy(field, [...keys, key], (v) => (record[key] = v), holding);
      }
      // An inline declaration's kind is written through the defining module's
      // aliases; the view is read in the consumer's.
      if (typeof record.kind === "string") record.kind = canonicalKind(record.kind);
      carryAuthoredSchemaRef(value as object, record);
      union.hold(record);
      return inheritSchemaPlace(record, value as object);
    }
    return value;
  };
  const view: Record<string, unknown> = { kind };
  for (const [key, field] of Object.entries(entry as unknown as Record<string, unknown>)) {
    if (key === "kind" || key === "metadata") continue;
    view[key] = copy(field, [key], (v) => (view[key] = v), EVERYWHERE);
  }
  union.hold(view);
  return { view, expressions, references, foreign, siblings };
}

/** A body's expression as the view holds it: with what it evaluates to for the
 *  view's consumer, an option per value where a configuration decides it. */
function computedFor(
  expression: TaggedSentinel,
  module: string | undefined,
  binding: ViewBinding | undefined,
  space: ConditionSpace,
): unknown {
  // A bare forward is placed over the view itself.
  const source = selfForwardPath(expression) ? undefined : selfExpressionSource(expression);
  const outcomes = source === undefined ? [] : (binding?.outcomesOf(source) ?? []);
  const held = outcomes.map((outcome) => templateExpression(expression, module, "open" in outcome ? undefined : { value: outcome.value }));
  if (held.length === 0) return templateExpression(expression, module);
  if (held.length === 1 && outcomes[0]!.condition === TRUE) return held[0];
  return completeNode(
    outcomes.map(({ condition, path }, i) => ({ condition, taken: condition, path, present: true, value: held[i], at: [], moved: false })),
    EVERYWHERE,
    space,
  );
}

/**
 * A body reference to anything but a sibling, as the view holds it: BOUND to the
 * declaration it names where the body wrote it — a resource of the defining
 * module, or what an import of it reaches — so every reader resolves it there,
 * never in the consumer's scope, where the body's names may mean nothing or
 * another resource. A declaration this analysis does not hold is bound where
 * the body's spelling reaches, and resolves to nothing.
 */
function boundInDefiningModule(
  value: unknown,
  entry: ResourceManifest,
  body: ResourceManifest,
  holding: Holding,
  input: ForwardViewInput,
): unknown {
  const reference = referenceValueOf(value);
  if (!reference) return value;
  const { crossing, aliases, scopes } = input;
  const definingModule = moduleOf(body);
  const writtenHere = (bound: ResolvedReference): ResolvedReference =>
    definingModule === undefined ? bound : { ...bound, writtenIn: definingModule };
  const reader = { ...entry, metadata: { ...(entry.metadata ?? {}), module: definingModule } } as ResourceManifest;
  const aliased = reference.alias !== undefined && reference.alias !== "Self";
  const reached = aliased
    ? moduleAliasScope(reader.metadata, aliases, scopes.aliasesByModule)?.moduleForAlias(reference.alias!)
    : definingModule;
  const found = crossing.targets(value, reader, holding)?.map((target) => target.declaration);
  // Only a declaration of the module the spelling reaches: a bare name falls
  // back to a name declared once anywhere, which may be the consumer's own.
  const declaration = found?.length === 1 && found[0] && moduleOf(found[0]) === reached ? found[0] : undefined;
  if (!declaration || typeof declaration.metadata?.name !== "string" || typeof declaration.kind !== "string") {
    // An alias the defining module does not import reaches no module: the name
    // as written, which no declaration can carry, in the defining module.
    return reached === undefined
      ? writtenHere(boundReference("", `${reference.alias}.${reference.name}`, bindingIn(definingModule)))
      : writtenHere(boundReference("", reference.name, bindingIn(reached, aliased ? importPathThrough(reader, reference.alias!) : undefined)));
  }
  return writtenHere(referenceBoundTo(declaration as ResourceManifest & { metadata: { name: string } }, aliases, scopes.aliasesByModule));
}

/** A reference bound to `declaration`, wherever it is read: its kind canonical
 *  in the module declaring it, its binding that module's instance — inside its
 *  scope for a scope member. */
export function referenceBoundTo(
  declaration: ResourceManifest & { metadata: { name: string } },
  aliases: AliasResolver,
  aliasesByModule: Map<string, AliasResolver>,
): ResolvedReference {
  const module = moduleOf(declaration);
  const written = declaration.kind;
  const kind = written.startsWith("Self.") && module
    ? `${module}.${written.slice("Self.".length)}`
    : (moduleAliasScope(declaration.metadata, aliases, aliasesByModule)?.resolveKind(written) ?? written);
  const scope = declaringScopeOf(declaration);
  return boundReference(kind, declaration.metadata.name, bindingIn(module, importPathOf(declaration), scope));
}

/** The binding of a declaration of `module` — of the instance at `importPath`,
 *  inside `scope` for a scope member. */
function bindingIn(module: string | undefined, importPath?: readonly string[], scope?: ScopeSite): ReferenceBinding {
  return {
    ...(module !== undefined ? { module } : {}),
    ...(importPath !== undefined ? { importPath: [...importPath] } : {}),
    ...(scope !== undefined ? { scope } : {}),
  };
}

/** A plain mapping a manifest holds — never a value of another domain. */
function isLiteralRecord(value: unknown): boolean {
  if (!value || typeof value !== "object") return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

/** Remove what the view holds at `at`, through the options `route` takes. */
function unset(view: Record<string, unknown>, at: readonly Segment[], route: readonly ForwardRoute[]): void {
  let node: unknown = view;
  let r = 0;
  for (let i = 0; i < at.length; i++) {
    const container = node as Record<string | number, unknown>;
    const segment = at[i]!;
    if (i === at.length - 1 && !(route[r]?.depth === i + 1)) {
      if (Array.isArray(container)) container[segment as number] = {};
      else delete container[segment];
      return;
    }
    node = container?.[segment];
    while (route[r]?.depth === i + 1 && isAlternatives(node)) {
      const option = node.options[route[r]!.index] as { present: boolean; value?: unknown };
      r++;
      if (i === at.length - 1) {
        option.present = false;
        delete option.value;
        return;
      }
      node = option.value;
    }
    if (!node || typeof node !== "object") return;
  }
}

function canonicalKindOf(definition: ResourceDefinition): string {
  const { name, module } = definition.metadata;
  return module ? `${module}.${name}` : name;
}

const moduleOf = (manifest: ResourceManifest): string | undefined => {
  const module = (manifest.metadata as { module?: unknown } | undefined)?.module;
  return typeof module === "string" ? module : undefined;
};

/** A forward reaching nothing the consumer holds: the entry receives nothing. */
const ABSENT = Symbol("absent");

/** One way a forward reads its holder: what it reaches, where that is
 *  written, and where it holds. */
interface Reached {
  /** Nothing is there where it holds: the entry receives nothing. */
  readonly absent?: true;
  readonly node: unknown;
  /** Where the value is written in the root consumer's document; undefined
   *  for a place written nowhere (a view's own). */
  readonly written: readonly Segment[] | undefined;
  /** Every place inside it is reported at {@link written}. */
  readonly exact: boolean;
  readonly holding: Holding;
}

/** Where `holder`'s own root is written. */
function rootWritten(holder: Holder, union: ConditionedExpansion): readonly Segment[] | undefined {
  return holder.isView ? undefined : [...union.placeOf(holder.manifest).at];
}

/** `reached` as one node moved to where each is written: a value a choice
 *  decides keeps its options, each moved to its own place. */
function forwardNode(reached: readonly Reached[], space: ConditionSpace): Alternatives | undefined {
  const options: AlternativeOption[] = [];
  const add = (r: Reached, value: unknown, holding: Holding, written: readonly Segment[] | undefined, exact: boolean) => {
    if (isAlternatives(value)) {
      for (const option of value.options) {
        if (!option.present) continue;
        const h = meet(space, holding, holdingOf(option));
        if (h.condition === FALSE && holding.condition !== FALSE && !option.unreachable) continue;
        // Beneath a moved option the place is the option's; an exact one
        // keeps reporting at the reference.
        add(r, option.value, h, exact ? written : option.moved ? option.at : written, exact || !!option.exact);
      }
      return;
    }
    if (value === undefined) {
      if (r.absent) options.push({ condition: holding.condition, taken: holding.condition, path: holding.path, present: false, at: [], moved: false });
      return;
    }
    options.push({
      condition: holding.condition,
      taken: holding.condition,
      path: holding.path,
      present: true,
      value,
      at: written ?? [],
      moved: written !== undefined,
      ...(exact && written !== undefined ? { exact: true as const } : {}),
      // A branch no configuration takes, kept so a witness forcing it holds it.
      ...(holding.condition === FALSE ? { unreachable: true as const } : {}),
    });
  };
  for (const r of reached) add(r, r.node, r.holding, r.written, r.exact);
  return options.some((option) => option.present) ? completeNode(options, EVERYWHERE, space) : undefined;
}

/**
 * `self` is the declaration's own configuration. A path that continues past one
 * of the declaration's reference sites continues in the declaration that site
 * names, as the kernel reads it — only within the consumer's own module, since
 * the view resolves every name it holds there. What is reported about such a
 * value is reported at the reference the consumer wrote.
 */
function fromSelf(
  holder: Holder,
  self: readonly Segment[],
  input: ForwardViewInput,
  mapped: SelfMapping = UNMAPPED,
): Sourced | typeof ABSENT | undefined {
  const { union, crossing } = input;
  const { space } = union;
  const reached: Reached[] = [];
  // Whether the path met a value the view cannot read on: what the entry
  // receives there is unknown, rather than nothing.
  let unknown = false;
  let crossedAt: Segment[] | undefined;
  const crossed = new Map<ResourceManifest, Map<string, ForwardCrossed>>();
  const defaults = selfDefaults(holder, input, mapped !== UNMAPPED);
  const runnerKeys = (keys: readonly Segment[]): Segment[] =>
    keys.length <= mapped.from ? [...mapped.at] : [...mapped.at, ...keys.slice(mapped.from)];
  // What `self` holds above a place: the mapping builds what lies above
  // `mapped.at`, so that is not known here.
  const runnerPath = (values: readonly unknown[]): unknown[] => [
    ...mapped.at.map(() => undefined),
    ...values.slice(mapped.from),
  ];
  const optionsOf = (
    node: Alternatives,
    written: readonly Segment[] | undefined,
    exact: boolean,
    holding: Holding,
    each: (value: unknown, written: readonly Segment[] | undefined, exact: boolean, holding: Holding) => void,
  ) => {
    for (const option of node.options) {
      const h = meet(space, holding, holdingOf(option));
      if (h.condition === FALSE && holding.condition !== FALSE && !option.unreachable) continue;
      each(option.present ? option.value : undefined, exact ? written : option.moved ? option.at : written, exact || !!option.exact, h);
    }
  };
  /** Nothing at `within`, `i` the path's next segment: `self` holds the
   *  schema's default where the instance leaves a field out, else the entry
   *  receives nothing there. A declaration read past a reference is read as
   *  written. */
  const unset = (declaration: ResourceManifest, within: Segment[], values: readonly unknown[], holding: Holding): void => {
    let filled: unknown;
    if (declaration === holder.manifest) {
      const missing = runnerKeys(within);
      filled = defaults.missingAt(missing, runnerKeys([...self]).slice(missing.length), runnerPath(values));
      if (holdsHeld(filled)) {
        unknown = true;
        return;
      }
    }
    reached.push(
      filled !== undefined
        ? { node: structuredClone(filled), written: undefined, exact: false, holding }
        : { absent: true, node: undefined, written: undefined, exact: false, holding },
    );
  };
  /** `node`, at segment `i` of the path, read on; `values` what the
   *  declaration holds at each prefix of `within`. */
  const walk = (
    node: unknown,
    declaration: ResourceManifest,
    within: Segment[],
    values: readonly unknown[],
    i: number,
    written: readonly Segment[] | undefined,
    exact: boolean,
    holding: Holding,
  ): void => {
    if (isAlternatives(node)) {
      optionsOf(node, written, exact, holding, (value, w, e, h) => walk(value, declaration, within, values, i, w, e, h));
      return;
    }
    if (node === undefined) {
      unset(declaration, within, values, holding);
      return;
    }
    if (i === self.length) {
      const filled =
        declaration === holder.manifest && self.length > 0
          ? defaults.fill(node, runnerKeys([...self]), runnerPath(values))
          : node;
      // A default a branch nobody can decide here would fill: not known.
      if (holdsHeld(filled)) {
        unknown = true;
        return;
      }
      reached.push({ node: filled, written, exact, holding });
      return;
    }
    const segment = self[i]!;
    // A list is indexed only by a loop binding's index.
    const indexed = Array.isArray(node) && typeof segment === "number";
    if (!indexed && !isPlainObject(node)) {
      if (node !== null) unknown = true;
      return;
    }
    const next = indexed ? (node as unknown[])[segment] : (node as Record<string | number, unknown>)[segment];
    const nextWritten = written && !exact ? [...written, segment] : written;
    const nextValues = [...values, node];
    if (i === self.length - 1) walk(next, declaration, [...within, segment], nextValues, i + 1, nextWritten, exact, holding);
    else at(next, declaration, [...within, segment], nextValues, i + 1, nextWritten, exact, holding);
  };
  /** The value at `within` of `declaration` before the path ends: at one of
   *  its reference sites, the path continues in what the site names. */
  const at = (
    node: unknown,
    declaration: ResourceManifest,
    within: Segment[],
    values: readonly unknown[],
    i: number,
    written: readonly Segment[] | undefined,
    exact: boolean,
    holding: Holding,
  ): void => {
    if (isAlternatives(node)) {
      optionsOf(node, written, exact, holding, (value, w, e, h) => at(value, declaration, within, values, i, w, e, h));
      return;
    }
    if (node === undefined) {
      unset(declaration, within, values, holding);
      return;
    }
    const targets = crossing.isSite(declaration, within, holding) ? crossing.targets(node, declaration, holding) : undefined;
    if (!targets) {
      walk(node, declaration, within, values, i, written, exact, holding);
      return;
    }
    crossedAt ??= self.slice(0, i);
    let byPlace = crossed.get(declaration);
    if (!byPlace) crossed.set(declaration, (byPlace = new Map()));
    byPlace.set(JSON.stringify(within), { holder: declaration, at: [...within], rest: self.slice(i) });
    for (const target of targets) {
      const h = meet(space, holding, target.holding);
      if (h.condition === FALSE && holding.condition !== FALSE) continue;
      const named = target.declaration;
      if (!named || (target.module ?? moduleOf(named)) !== moduleOf(holder.manifest)) {
        unknown = true;
        continue;
      }
      walk(crossing.read(named), named, [], [], i, written, true, h);
    }
  };
  walk(holder.manifest, holder.manifest, [], [], 0, rootWritten(holder, union), false, EVERYWHERE);
  const node = forwardNode(reached, space);
  if (!node) return unknown ? undefined : ABSENT;
  return {
    node,
    links: [{ at: [], from: crossedAt ?? [...self], ...(crossedAt ? { crossed: true as const } : {}) }],
    crossed: [...crossed.values()].flatMap((byPlace) => [...byPlace.values()]),
  };
}

/** Where a path of the declaration a holder's `self` is built from stands in
 *  that `self`: its first `from` segments at `at` — a `base:` mapping's forward. */
interface SelfMapping {
  readonly at: readonly Segment[];
  readonly from: number;
}

const UNMAPPED: SelfMapping = { at: [], from: 0 };

/** A member a branch nobody can decide in the view would fill, or one whose
 *  default never ends: a value the analysis cannot know, as a compile-eval
 *  expression the consumer wrote is. */
const HELD = Object.freeze({ heldByAnUndecidedBranch: true });

/** True when `value` holds {@link HELD} at any depth. */
function holdsHeld(value: unknown): boolean {
  if (value === HELD) return true;
  if (isAlternatives(value)) return value.options.some((option) => option.present && holdsHeld(option.value));
  if (!value || typeof value !== "object" || isOpaque(value)) return false;
  return Object.values(value).some(holdsHeld);
}

/** Each view input's readers, by the definition holding the body and whether
 *  `self` is that holder's own configuration or a `base:` mapping over it. */
const selfDefaultReaders = new WeakMap<ForwardViewInput, Map<ResourceDefinition, Map<ResourceDefinition | undefined, { own?: SchemaDefaults; mapped?: SchemaDefaults }>>>();

/**
 * What fills `self` with the `default:` values the schema of the body `holder`
 * runs declares, as the kernel fills it before expanding a body: the one default
 * rule over the inheritance-resolved schema of the definition holding the body.
 * A default is read as written, as every literal of the view is. An `if` is
 * judged by the analyzer's node validator over the view's named shapes; where a
 * value it rests on is known once the resource is created — a value the
 * consumer's kind evaluates at creation, a choice, or anything a `base:`
 * mapping (`mapped`) builds — each member a branch would fill is {@link HELD}.
 */
function selfDefaults(holder: Holder, input: ForwardViewInput, mapped = false): SchemaDefaults {
  let byDefinition = selfDefaultReaders.get(input);
  if (!byDefinition) selfDefaultReaders.set(input, (byDefinition = new Map()));
  let byMapper = byDefinition.get(holder.definition);
  if (!byMapper) byDefinition.set(holder.definition, (byMapper = new Map()));
  let readers = byMapper.get(holder.mapper);
  if (!readers) byMapper.set(holder.mapper, (readers = {}));
  const known = mapped ? readers.mapped : readers.own;
  if (known) return known;
  const resolveDef = moduleScopedDefResolver<ResourceDefinition>(input.registry, input.aliases, input.scopes);
  const runner = holder.mapper ?? templateRunnerOf(holder.definition, resolveDef);
  const schema = (input.registry.effectiveSchemaOf(runner) ?? {}) as Record<string, any>;
  const external = input.shapes ?? input.registry.shapeLookup;
  let sites: CelEvalSites | undefined;
  const evaluatedAtCreation = (keys: readonly (string | number)[]): boolean =>
    celEvalModeAt((sites ??= kindCelEvalSites(holder.definition, input.registry, input.registry.shapeLookup)), formatPath(keys)) === "compile";
  const filling = schemaDefaults(schema, {
    external,
    read: (part) => structuredClone(part.schema.default),
    leaf: (value) => isOpaque(value) || isConsumerForward(value),
    decide: schemaIfJudgement(shapeNodeValidator(external), {
      unknown: (value) => isAlternatives(value) || value === HELD || isConsumerForward(value),
      knownAtCreation: (keys, value) => mapped || isAlternatives(value) || value === HELD || evaluatedAtCreation(keys),
    }),
    held: HELD,
    other: (value, fill, missing) => {
      if (!isAlternatives(value)) return value;
      let changed = false;
      const options = value.options.map((option): AlternativeOption => {
        const held = option.present ? fill(option.value) : missing();
        if (held === undefined || (option.present && held === option.value)) return option;
        changed = true;
        return { ...option, present: true, value: held };
      });
      return changed ? new Alternatives(options) : value;
    },
    copied: (copy, original) => input.union.holdCopy(copy, original),
  });
  const reader: SchemaDefaults = {
    get fillsAny() {
      return filling.fillsAny;
    },
    fill: (value, keys, path) => finishedFill(() => filling.fill(value, keys, path), HELD),
    missingAt: (missing, rest, path) => finishedFill(() => filling.missingAt(missing, rest, path), HELD),
  };
  if (mapped) readers.mapped = reader;
  else readers.own = reader;
  return reader;
}

/** What `holder` holds at each prefix of `keys`, outermost first: what the
 *  one default rule decides an `if` above the place by. */
function valuesAlong(holder: unknown, keys: readonly (string | number)[]): unknown[] {
  const values: unknown[] = [];
  let node = holder;
  for (const key of keys) {
    values.push(node);
    node = isPlainObject(node) || Array.isArray(node) ? (node as Record<string | number, unknown>)[key] : undefined;
  }
  return values;
}

/** Where a holder path a `base:` mapping forwards verbatim stands in the
 *  runner's `self`: the longest forward whose path leads to it. */
function runnerKeysThroughBase(base: unknown, keys: readonly (string | number)[]): (string | number)[] | undefined {
  let best: { at: Segment[]; from: number } | undefined;
  readBaseMapping(base, {
    forward: (path, at) => {
      const leads = path.length <= keys.length && path.every((segment, i) => String(segment) === String(keys[i]));
      if (leads && (!best || path.length > best.from)) best = { at, from: path.length };
      return undefined;
    },
    opaque: () => undefined,
  });
  return best ? [...best.at, ...keys.slice(best.from)] : undefined;
}

/** What a loop binding forwarded: the value the consumer wrote at the element,
 *  reported where it wrote it. A value taken across a reference into another
 *  declaration has no path of the consumer's own, so it makes no view. */
function fromConsumer(
  holder: Holder,
  forward: ConsumerForward["__templateForward"],
  input: ForwardViewInput,
  /** The `base:` mapping between the holder's values and its `self`, if any. */
  base: unknown,
): Sourced | undefined {
  const { space } = input.union;
  // The element as the kernel's loop reads it: of `self`, its defaults filled —
  // through a `base:` mapping, where the mapping forwards it verbatim.
  const filled = (node: unknown, keys: readonly (string | number)[]): unknown => {
    if (keys.length === 0) return node;
    let out: unknown;
    if (base == null) out = selfDefaults(holder, input).fill(node, keys, valuesAlong(holder.manifest, keys));
    else {
      const runnerKeys = runnerKeysThroughBase(base, keys);
      out = runnerKeys ? selfDefaults(holder, input, true).fill(node, runnerKeys) : node;
    }
    // A member a branch nobody can decide here would fill stays out.
    return holdsHeld(out) ? node : out;
  };
  if (forward.outcomes) {
    const reached: Reached[] = forward.outcomes
      .filter((o) => o.holder === holder.manifest)
      .map((o) => ({ node: filled(o.value, o.keys), written: o.written, exact: false, holding: o.holding }));
    const node = forwardNode(reached, space);
    return node && { node, links: [{ at: [], from: [...forward.keys] }] };
  }
  if (forward.holder !== holder.manifest) return undefined;
  let node: unknown = holder.manifest;
  for (const key of forward.keys) {
    if (!node || typeof node !== "object" || isOpaque(node)) return undefined;
    node = (node as Record<string | number, unknown>)[key];
  }
  if (node === undefined) return undefined;
  const written = holder.isView ? undefined : forward.keys;
  // A list index stays a number, so the consumer's path reads `jobs[0]`.
  const built = forwardNode([{ node: filled(node, forward.keys), written, exact: false, holding: EVERYWHERE }], space);
  return built && { node: built, links: [{ at: [], from: [...forward.keys] }] };
}

/**
 * `self` is the `base:` mapping evaluated over the declaration. What the mapping
 * forwards verbatim is the consumer's; what it computes is data the consumer did
 * not write at any one place, and its literal content is the defining module's —
 * neither has a consumer path to be reported at, so both stay out of the view.
 */
function throughBase(
  base: unknown,
  self: readonly Segment[],
  holder: Holder,
  input: ForwardViewInput,
): Sourced | typeof ABSENT | undefined {
  const { union } = input;
  let node: unknown = base;
  for (let i = 0; i < self.length; i++) {
    const forwarded = selfForwardPath(node);
    if (forwarded) return fromSelf(holder, [...forwarded, ...self.slice(i)], input, { at: self.slice(0, i), from: forwarded.length });
    if (!isPlainObject(node) || isResolvedReference(node)) return undefined;
    node = (node as Record<string, unknown>)[self[i]!];
    if (node === undefined) return undefined;
  }
  const forwarded = selfForwardPath(node);
  if (forwarded) return fromSelf(holder, forwarded, input, { at: self, from: forwarded.length });
  let drawn = false;
  /** The view of a declaration the mapping writes inline. */
  const drawnAt = (value: ResolvedReference): ResolvedReference | undefined => {
    const view = holder.drawn?.at(value);
    if (view) drawn = true;
    return view;
  };
  const links: { at: Segment[]; from: Segment[] }[] = [];
  const value = readBaseMapping(node, {
    forward: (path, at) => {
      const reached = reachedPlainly(holder, path, union);
      if (reached.length === 0) return undefined;
      // A forward reaching nothing the consumer holds still forwards: the
      // mapping hands its controller nothing there.
      links.push({ at, from: path });
      return forwardNode(reached, union.space);
    },
    opaque: () => undefined,
    drawn: drawnAt,
    hold: (container) => union.hold(container),
  });
  if (links.length === 0 && !drawn) return undefined;
  // What the mapping builds is the body's `self`, its defaults filled.
  const filled = self.length > 0 ? selfDefaults(holder, input, true).fill(value, self) : value;
  if (holdsHeld(filled)) return undefined;
  return { node: heldNode(filled, EVERYWHERE, [], false), links };
}

/** How {@link readBaseMapping} reads each kind of node a mapping writes. */
export interface BaseMappingReading {
  /** What a bare `self.<path>` forward stands for, at `at` of the mapping. */
  forward(path: string[], at: Segment[]): unknown;
  /** What an expression, a reference or an embed stands for. */
  opaque(value: unknown, at: Segment[]): unknown;
  /** What the reference left where the mapping writes a declaration inline
   *  stands for, in a mapping read with them drawn out. */
  drawn?(value: ResolvedReference): unknown;
  /** Each list and map the reading builds. */
  hold?(container: object): void;
}

/**
 * The configuration a `base:` mapping hands its inherited controller, read
 * statically: every verbatim `self.<path>` forward replaced by what `forward`
 * answers there, every expression, reference or embed by what `opaque` answers,
 * and the literals the mapping writes kept. The one reading of a mapping both
 * template forward views and the throws walk take. An entry answered
 * `undefined` is left out of a map and is an empty map in a list.
 */
export function readBaseMapping(node: unknown, reading: BaseMappingReading, at: Segment[] = []): unknown {
  const path = selfForwardPath(node);
  if (path) return reading.forward(path, at);
  if (reading.drawn && isResolvedReference(node)) return reading.drawn(node);
  if (isOpaque(node)) return reading.opaque(node, at);
  if (Array.isArray(node)) {
    const items = node.map((item, i) => readBaseMapping(item, reading, [...at, i]) ?? {});
    reading.hold?.(items);
    return items;
  }
  if (isPlainObject(node)) {
    const out: Record<string, unknown> = {};
    for (const [key, child] of Object.entries(node as Record<string, unknown>)) {
      const read = readBaseMapping(child, reading, [...at, key]);
      if (read !== undefined) out[key] = read;
    }
    reading.hold?.(out);
    return out;
  }
  return node;
}

/** What `inner` maps, where the `self` it reads is what `outer` builds: each
 *  verbatim forward replaced by what `outer` writes there, one member of a
 *  forward of its own included. What `outer` writes nothing at stays absent. */
function composedBase(outer: unknown, inner: unknown): unknown {
  return readBaseMapping(inner, {
    forward: (path) => {
      let node = outer;
      for (let i = 0; i < path.length; i++) {
        const forwarded = selfForwardPath(node);
        if (forwarded) return makeTaggedSentinel(CEL_ENGINE, ["self", ...forwarded, ...path.slice(i)].join("."));
        if (!isPlainObject(node)) return undefined;
        node = (node as Record<string, unknown>)[path[i]!];
      }
      return node;
    },
    opaque: (value) => value,
    drawn: (value) => value,
  });
}

/** `path` read down `holder` with no reference followed, each way a choice
 *  on the way decides it. */
function reachedPlainly(holder: Holder, path: readonly string[], union: ConditionedExpansion): Reached[] {
  const out: Reached[] = [];
  const walk = (node: unknown, i: number, written: readonly Segment[] | undefined, exact: boolean, holding: Holding) => {
    if (isAlternatives(node)) {
      for (const option of node.options) {
        const h = meet(union.space, holding, holdingOf(option));
        if (h.condition === FALSE && holding.condition !== FALSE && !option.unreachable) continue;
        walk(option.present ? option.value : undefined, i, exact ? written : option.moved ? option.at : written, exact || !!option.exact, h);
      }
      return;
    }
    // Nothing there: the entry receives nothing where it holds.
    if (node === undefined) {
      out.push({ absent: true, node, written: undefined, exact: false, holding });
      return;
    }
    if (i === path.length) {
      out.push({ node, written, exact, holding });
      return;
    }
    if (!isPlainObject(node)) return;
    walk((node as Record<string, unknown>)[path[i]!], i + 1, written && !exact ? [...written, path[i]!] : written, exact, holding);
  };
  walk(holder.manifest, 0, rootWritten(holder, union), false, EVERYWHERE);
  return out;
}

/**
 * Set `value` at `at` in the view, creating what lies above it. A container on
 * the way that the entry writes as an inline declaration keeps its kind, in
 * canonical form, so the value below it is still checked against that kind. A
 * place a lifted body choice decides (`route`: the option taken at each depth)
 * is an option node in the view too, mirroring the body's; a list gap the body
 * holds such a node at is filled only where the body's item is there.
 */
function place(
  view: Record<string, unknown>,
  entry: unknown,
  at: readonly Segment[],
  route: readonly ForwardRoute[],
  value: unknown,
  canonicalKind: (kind: string) => string,
  union: ConditionedExpansion,
): void {
  union.hold(view);
  type Slot = { get(): unknown; set(value: unknown): void };
  let slot: Slot = { get: () => view, set: () => {} };
  let literal: unknown = entry;
  let r = 0;
  for (let i = 0; i < at.length; i++) {
    const segment = at[i]!;
    const container = slot.get() as Record<string | number, unknown>;
    const parent = literal;
    literal = isPlainContainer(literal) ? (literal as Record<string | number, unknown>)[segment] : undefined;
    slot = {
      get: () => container[segment],
      set: (v) => {
        fillGaps(container, segment, Array.isArray(parent) ? parent : undefined);
        container[segment] = v;
      },
    };
    while (route[r]?.depth === i + 1 && isAlternatives(literal)) {
      const body = literal;
      let node = slot.get();
      if (!isAlternatives(node)) {
        node = new Alternatives(body.options.map((option) => mirrored(option, false, undefined)));
        slot.set(node);
      }
      const option = (node as Alternatives).options[route[r]!.index] as { present: boolean; value?: unknown };
      literal = body.options[route[r]!.index]!.value;
      slot = {
        get: () => (option.present ? option.value : undefined),
        set: (v) => {
          option.present = true;
          option.value = v;
        },
      };
      r++;
    }
    if (i === at.length - 1) {
      slot.set(value);
      return;
    }
    const child = slot.get();
    if (!child || typeof child !== "object") slot.set(containerFor(at[i + 1]!, literal, canonicalKind, union));
  }
}

/** A body option as the view mirrors it: where it holds, holding `value`, its
 *  place no place of the consumer's. */
function mirrored(option: AlternativeOption, present: boolean, value: unknown): AlternativeOption {
  return {
    condition: option.condition,
    taken: option.taken,
    path: option.path,
    present,
    ...(present ? { value } : {}),
    at: option.at,
    moved: false,
  };
}

/** A container the view creates on the way to a forward, written nowhere. */
function containerFor(next: Segment, literal: unknown, canonicalKind: (kind: string) => string, union: ConditionedExpansion): object {
  const child: Record<string, unknown> | unknown[] = typeof next === "number" ? [] : {};
  const declared = isPlainObject(literal) ? (literal as { kind?: unknown }).kind : undefined;
  if (typeof declared === "string" && !Array.isArray(child)) child.kind = canonicalKind(declared);
  union.hold(child);
  return child;
}

/** An array gap is filled with an empty object, whose own issues sit at a path
 *  no forward covers — where the body holds an item a lifted choice decides,
 *  only where that item is there. */
function fillGaps(container: unknown, segment: Segment, literalItems: readonly unknown[] | undefined): void {
  if (!Array.isArray(container) || typeof segment !== "number") return;
  for (let j = container.length; j < segment; j++) {
    const item = literalItems?.[j];
    container[j] = isAlternatives(item)
      ? new Alternatives(item.options.map((option) => mirrored(option, option.present, {})))
      : {};
  }
}

function isPlainContainer(value: unknown): boolean {
  return !!value && typeof value === "object" && !isAlternatives(value) && !isOpaque(value);
}

function viewMetadata(root: ResourceManifest, name: string): Record<string, unknown> {
  const metadata: Record<string, unknown> = { ...(root.metadata as Record<string, unknown>) };
  // Where the consumer was extracted from, and the slot context it was extracted
  // under, describe the consumer — never a resource of the entry's kind.
  delete metadata.xTeloOrigin;
  delete metadata.xTeloInvocationContext;
  metadata.name = name;
  return metadata;
}

function celSource(value: unknown): string | undefined {
  if (isTaggedSentinel(value)) return value.engine === CEL_ENGINE ? value.source : undefined;
  if (isCompiled(value)) {
    const source = (value as { source?: unknown }).source;
    return typeof source === "string" ? source : undefined;
  }
  return undefined;
}

function isCompiled(value: unknown): boolean {
  return !!value && typeof value === "object" && !!(value as { __compiled?: unknown }).__compiled;
}

/** A leaf no forward can sit below: an expression, a reference, an embed. */
function isOpaque(value: unknown): boolean {
  return (
    isTaggedSentinel(value) ||
    isRefSentinel(value) ||
    isCompiled(value)
  );
}

function isPlainObject(value: unknown): boolean {
  return !!value && typeof value === "object" && !Array.isArray(value) && !isOpaque(value) && !isAlternatives(value);
}

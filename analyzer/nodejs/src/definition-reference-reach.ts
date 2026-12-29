/**
 * Reference reach: where a resource's kind reaches (reference sites and positions,
 * decided and conditioned reach) and the `x-telo-schema-from` anchors.
 * `DefinitionRegistry` delegates to it.
 */
import type { NamedShapeLookup } from "./eval-paths.js";
import type { ResourceDefinition, ResourceManifest } from "@telorun/sdk";
import { parseCanonicalTypeSchemaId } from "@telorun/sdk";
import type { AliasResolver } from "./alias-resolver.js";
import { moduleAliasScope, type KindResolver } from "./module-alias-scope.js";
import { type ResolvedSchemaNode, type SchemaFromResolver, type ShapeResolver, type VaryingShapes } from "./reference-reach.js";
import { declaredReach, type DeclaredReach } from "./declared-reach.js";
import { reachPositions, shownReachSites, withoutShallowSites, type ConditionedReachSite, type ReachPosition, type ReachSite } from "./reach-sites.js";
import { conditionedReachSites, decidedReachSites } from "./conditioned-reach-sites.js";
import { navigateJsonPointer } from "./schema-compat.js";
import { readSchemaFrom } from "./schema-from-sites.js";
import type { DefinitionAncestry } from "./definition-ancestry.js";
import type { DefinitionKindMap } from "./definition-kind-map.js";
import type { DefinitionSchemaStore, ShapeChange } from "./definition-schema-store.js";
import { shapeId } from "./definition-schema-store.js";
/** A kind's reach as one owner scope reads it: the inheritance-resolved schema,
 *  the resolver expanding its static `x-telo-schema-from` slots, and the
 *  declared view, built once. */
interface KindReach {
  schema: Record<string, any>;
  schemaFrom: SchemaFromResolver;
  shapes: ShapeResolver;
  /** The id of the shape a `$ref` written in `document` names; `enter` makes
   *  a class of a varying one a document whose own references resolve in its
   *  module. */
  shapeIdIn(ref: string, document: Record<string, any>): string | undefined;
  enter(shape: Record<string, any>, id: string): void;
  declared?: DeclaredReach;
}

/**
 * The named shapes some configuration varies, as the named-shape reader holds
 * them: each id's classes, and the condition algebra their conditions live
 * in. What a conditioned reference reach reads instead of any copy of a
 * varying shape the registry holds.
 */
export interface VaryingShapeClasses<C = unknown> {
  classesOf(id: string): readonly { readonly schema: Record<string, any>; readonly condition: C }[] | undefined;
  readonly always: C;
  and(a: C, b: C): C;
  or(a: C, b: C): C;
  isNever(condition: C): boolean;
}

/** How a reach decided over varying shapes keeps each item of a conditioned
 *  site: where the item holds, the site, and the resource enumerated. */
export type ReachDecision<C = unknown> = (condition: C, site: ConditionedReachSite<C>, resource: ResourceManifest) => boolean;

/** The reach in force while one is decided ({@link DefinitionRegistry.withDecidedReach}). */
interface DecidedReach {
  readonly varying: VaryingShapeClasses;
  /** Each item kept where it decides; absent while the reach is read over
   *  the classes ({@link DefinitionRegistry.withConditionedReach}). */
  readonly decide?: ReachDecision;
  /** What a read of a kind's patterns or positions — no site to decide —
   *  answers a varying shape with: the class `holds` takes, or every class
   *  as alternatives where none is given. */
  readonly lookup: NamedShapeLookup;
}

let varyingCopyRead: ((id: string) => void) | undefined;

/** Observe, until the returned function is called, every read of a named
 *  shape some configuration varies that the named-shape reader did not answer:
 *  a copy read by id where no key's layer answers it — inside a layer holding
 *  none of its own, or outside every layer — and a reading cached in one layer
 *  served in another ({@link reportVaryingShapeCopyRead}).
 *  A reach decided over the varying shapes' classes (`withDecidedReach`) reads
 *  none: it answers each through its classes. */
export function observeVaryingShapeCopyReads(listener: (id: string) => void): () => void {
  varyingCopyRead = listener;
  return () => {
    if (varyingCopyRead === listener) varyingCopyRead = undefined;
  };
}

let siteEnumerationObserver: ((sites: number) => void) | undefined;

/** Observe, until the returned function is called, every enumeration of a
 *  resource's reference reach a cache does not answer, by the sites it finds. */
export function observeReachSiteEnumerations(listener: (sites: number) => void): () => void {
  siteEnumerationObserver = listener;
  return () => {
    if (siteEnumerationObserver === listener) siteEnumerationObserver = undefined;
  };
}

let siteReadObserver: ((sites: number) => void) | undefined;

/** Observe, until the returned function is called, how many sites each ask for a
 *  resource's reference reach looks at: those it lists, or those listed before
 *  that it checks still stand. */
export function observeReachSiteReads(listener: (sites: number) => void): () => void {
  siteReadObserver = listener;
  return () => {
    if (siteReadObserver === listener) siteReadObserver = undefined;
  };
}

/** Report a read of the varying named shape `id` the reader did not answer. */
export function reportVaryingShapeCopyRead(id: string): void {
  varyingCopyRead?.(id);
}

/** The reaches read in one shape state. */
interface SavedReaches {
  readonly kindReaches: Map<string, WeakMap<object, KindReach>>;
  readonly configuredReaches: WeakMap<NamedShapeLookup, Map<string, WeakMap<object, KindReach>>>;
  readonly configuredReads: WeakMap<NamedShapeLookup, Map<string, WeakMap<object, boolean>>>;
}

/** A resource's concrete sites as last enumerated, with what they were read over. */
interface CachedSites {
  reach: KindReach;
  data: unknown;
  sites: ReachSite[];
  /** `sites` and those whose value a region shows shallow. */
  shown: ReachSite[];
  /** The root's member each of `shown` was reached through, as {@link rootContainer} reads it. */
  containers: unknown[];
}

/** The member of `data` a site lies in. */
function rootContainer(data: unknown, site: ReachSite): unknown {
  const [key] = site.keys;
  return key === undefined ? data : (data as Record<string | number, unknown>)[key];
}

/** The canonical id of the named shape a non-local `$ref` names: the id itself
 *  once canonical, and the authored `telo://<authority>/<Type>` resolved in the

/** `sites` as `decided` decides them for `resource`: each item kept where it holds. */
function decidedSites(decided: DecidedReach, resource: ResourceManifest, sites: ConditionedReachSite<any>[] = []): ReachSite[] {
  const { decide } = decided;
  return decide ? decidedReachSites(sites, (site, condition) => decide(condition, site, resource)) : sites;
}

/** The owner-scope key when no alias table is in play. */
const CANONICAL_SCOPE = {};

export class DefinitionReferenceReach {
  /** Per kind key, per owner alias scope — cleared with `effectiveKinds`. */
  private kindReaches = new Map<string, WeakMap<object, KindReach>>();
  /** The reaches read in each shape state left — outside every layer, or in
   *  a layer — by that state, for its next opening while it is unchanged. */
  private savedReaches = new WeakMap<object, SavedReaches>();
  /** The reaches read through a configuration's own named shapes, by lookup. */
  private configuredReaches = new WeakMap<NamedShapeLookup, Map<string, WeakMap<object, KindReach>>>();
  /** Whether a kind reads a shape a configuration's lookup answers apart from
   *  the registry, by lookup. */
  private configuredReads = new WeakMap<NamedShapeLookup, Map<string, WeakMap<object, boolean>>>();
  /** Per resource, per reach: a configuration view and the registry read one
   *  resource through different reaches, and neither evicts the other's. */
  private readonly resourceSites = new WeakMap<object, Map<KindReach, CachedSites>>();
  private readonly conditionedSites = new WeakMap<
    object,
    Map<VaryingShapeClasses<any>, { reach: KindReach; data: unknown; sites: ConditionedReachSite<any>[]; shown: ConditionedReachSite<any>[] }>
  >();
  private decided: DecidedReach | undefined;

  constructor(
    private readonly kinds: DefinitionKindMap,
    private readonly ancestry: DefinitionAncestry,
    private readonly schemas: DefinitionSchemaStore,
  ) {}

  /** Drops every cached reach, a configuration view's included: what a reach
   *  is built from has changed. */
  clearReaches(): void {
    this.freshReaches();
    this.savedReaches = new WeakMap();
  }

  /** Follows a change of what a reach is built from: a shared one drops every
   *  reach, a layer's own those read in it, and a layer opened or closed
   *  saves the reaches of the state left and restores those of the state
   *  entered. */
  shapesChanged(change: ShapeChange): void {
    if (change.kind === "shared") return this.clearReaches();
    if (change.kind === "layer") return this.freshReaches();
    this.savedReaches.set(change.from, {
      kindReaches: this.kindReaches,
      configuredReaches: this.configuredReaches,
      configuredReads: this.configuredReads,
    });
    const saved = this.savedReaches.get(change.to);
    if (!saved) return this.freshReaches();
    this.kindReaches = saved.kindReaches;
    this.configuredReaches = saved.configuredReaches;
    this.configuredReads = saved.configuredReads;
  }

  private freshReaches(): void {
    this.kindReaches = new Map();
    this.configuredReaches = new WeakMap();
    this.configuredReads = new WeakMap();
  }

  /**
   * Where a resource's kind reaches (`reference-reach.ts`): the kind's
   * inheritance-resolved schema, and the resolver that expands its static
   * `x-telo-schema-from` slots. The kind resolves in the alias scope of the
   * module that DECLARED the resource; an anchor in the scope of the module that
   * declared the definition writing it — the resource's kind first, then each
   * anchor definition for the anchors nested in its own schema. Without
   * `aliases`, a kind and an anchor are read as canonical. Memoized per kind and
   * owner scope, anchors per document.
   */
  private reachOf(
    resource: { kind: string; metadata?: { module?: unknown } },
    aliases?: KindResolver,
    aliasesByModule?: ReadonlyMap<string, KindResolver>,
    configured?: NamedShapeLookup,
  ): KindReach | undefined {
    const moduleScope = aliases
      ? moduleAliasScope(resource.metadata, aliases, aliasesByModule)
      : undefined;
    const key = this.kinds.kindKeyOf(String(resource.kind), moduleScope);
    if (!key) return undefined;
    const def = this.kinds.defs.get(key)!;
    const ownerScope = aliases ? moduleAliasScope(def.metadata, aliases, aliasesByModule) : undefined;
    // A kind reading no named shape `configured` answers apart from the
    // registry reaches as the registry's reach does, and is that reach.
    if (configured && !this.readsConfiguredShape(key, def, ownerScope, configured, aliases, aliasesByModule)) {
      configured = undefined;
    }
    let reaches = this.kindReaches;
    if (configured) {
      reaches = this.configuredReaches.get(configured) ?? new Map();
      this.configuredReaches.set(configured, reaches);
    }
    let byScope = reaches.get(key);
    if (!byScope) reaches.set(key, (byScope = new WeakMap()));
    const cached = byScope.get(ownerScope ?? CANONICAL_SCOPE);
    if (cached) return cached;

    const schema = (this.ancestry.effectiveSchema(key) ?? {}) as Record<string, any>;
    const scopes = new WeakMap<object, KindResolver | undefined>([[schema, ownerScope]]);
    // The module each document was declared in — what `telo://Self/<Type>`
    // written there names.
    const modules = new WeakMap<object, string | undefined>([
      [schema, (def.metadata as { module?: string }).module],
    ]);
    const shapes: ShapeResolver = (ref, document) => {
      const id = shapeId(ref, modules.get(document), scopes.get(document));
      // A reach decided over varying shapes reads each through its classes; a
      // read no class covers — a sibling slot's declaration read beside a slot —
      // is answered as a kind's positions are, never by a copy.
      const decided = id !== undefined && !configured && this.decided?.varying.classesOf(id) ? this.decided : undefined;
      const shape = id === undefined ? undefined : decided ? decided.lookup(id) : (configured?.(id) ?? this.schemas.namedShapeFor(id));
      if (shape && !modules.has(shape)) {
        const module = parseCanonicalTypeSchemaId(id)!.moduleName;
        modules.set(shape, module);
        scopes.set(
          shape,
          aliases ? moduleAliasScope({ module }, aliases, aliasesByModule) : undefined,
        );
      }
      return shape;
    };
    const anchors = new WeakMap<object, Map<string, ResolvedSchemaNode | null>>();
    const schemaFrom: SchemaFromResolver = (expression, document) => {
      let byExpression = anchors.get(document);
      if (!byExpression) anchors.set(document, (byExpression = new Map()));
      const known = byExpression.get(expression);
      if (known !== undefined) return known ?? undefined;
      const anchor = this.resolveSchemaFromAnchor(expression, scopes.get(document));
      byExpression.set(expression, anchor ? { document: anchor.document, node: anchor.node } : null);
      if (!anchor) return undefined;
      if (!scopes.has(anchor.document)) {
        modules.set(anchor.document, (anchor.definition.metadata as { module?: string }).module);
        scopes.set(
          anchor.document,
          aliases ? moduleAliasScope(anchor.definition.metadata, aliases, aliasesByModule) : undefined,
        );
      }
      return { document: anchor.document, node: anchor.node };
    };
    const reach: KindReach = {
      schema,
      schemaFrom,
      shapes,
      shapeIdIn: (ref, document) => shapeId(ref, modules.get(document), scopes.get(document)),
      enter: (shape, id) => {
        if (modules.has(shape)) return;
        const module = parseCanonicalTypeSchemaId(id)!.moduleName;
        modules.set(shape, module);
        scopes.set(shape, aliases ? moduleAliasScope({ module }, aliases, aliasesByModule) : undefined);
      },
    };
    byScope.set(ownerScope ?? CANONICAL_SCOPE, reach);
    return reach;
  }

  /** Whether `resource`'s kind reaches a named shape `configured` answers
   *  apart from the registry: where it does not, a read through `configured`
   *  is the registry's own. */
  kindReadsConfiguredShape(
    resource: { kind: string; metadata?: { module?: unknown } },
    aliases: KindResolver | undefined,
    aliasesByModule: ReadonlyMap<string, KindResolver> | undefined,
    configured: NamedShapeLookup,
  ): boolean {
    const moduleScope = aliases ? moduleAliasScope(resource.metadata, aliases, aliasesByModule) : undefined;
    const key = this.kinds.kindKeyOf(String(resource.kind), moduleScope);
    if (!key) return false;
    const def = this.kinds.defs.get(key)!;
    const ownerScope = aliases ? moduleAliasScope(def.metadata, aliases, aliasesByModule) : undefined;
    return this.readsConfiguredShape(key, def, ownerScope, configured, aliases, aliasesByModule);
  }

  /** Whether kind `key`, read in `ownerScope`, reaches a named shape — through
   *  its schema and every shape that names in turn — that `configured`
   *  answers with other content than the registry holds; a kind reading an
   *  `x-telo-schema-from` anchor is taken to. Memoized per lookup, kind and
   *  scope. */
  private readsConfiguredShape(
    key: string,
    def: { metadata?: unknown },
    ownerScope: KindResolver | undefined,
    configured: NamedShapeLookup,
    aliases: KindResolver | undefined,
    aliasesByModule: ReadonlyMap<string, KindResolver> | undefined,
  ): boolean {
    let byKind = this.configuredReads.get(configured);
    if (!byKind) this.configuredReads.set(configured, (byKind = new Map()));
    let byScope = byKind.get(key);
    if (!byScope) byKind.set(key, (byScope = new WeakMap()));
    const known = byScope.get(ownerScope ?? CANONICAL_SCOPE);
    if (known !== undefined) return known;
    const schema = (this.ancestry.effectiveSchema(key) ?? {}) as Record<string, any>;
    const pending: { node: unknown; module: string | undefined; scope: KindResolver | undefined }[] = [
      { node: schema, module: (def.metadata as { module?: string } | undefined)?.module, scope: ownerScope },
    ];
    const seen = new Set<string>();
    let reads = false;
    while (pending.length > 0 && !reads) {
      const { node, module, scope } = pending.pop()!;
      const visit = (value: unknown): void => {
        if (reads || value === null || typeof value !== "object") return;
        if (Array.isArray(value)) {
          for (const item of value) visit(item);
          return;
        }
        const record = value as Record<string, unknown>;
        if (Object.hasOwn(record, "x-telo-schema-from")) {
          reads = true;
          return;
        }
        if (typeof record.$ref === "string") {
          const id = shapeId(record.$ref, module, scope);
          if (id !== undefined && !seen.has(id)) {
            seen.add(id);
            const answered = configured(id);
            if (answered !== this.schemas.namedShapeFor(id)) {
              reads = true;
              return;
            }
            if (answered) {
              const owner = parseCanonicalTypeSchemaId(id)!.moduleName;
              pending.push({
                node: answered,
                module: owner,
                scope: aliases ? moduleAliasScope({ module: owner }, aliases, aliasesByModule) : undefined,
              });
            }
          }
        }
        for (const field of Object.values(record)) visit(field);
      };
      visit(node);
    }
    byScope.set(ownerScope ?? CANONICAL_SCOPE, reads);
    return reads;
  }

  /**
   * Every concrete reference, step, scope and schema-from site of `data` (the
   * resource itself by default), schema-from slots expanded — the one
   * enumeration Phase-5 injection, scope creation and every analyzer pass read.
   * Empty when the kind resolves to no definition.
   *
   * Memoized per resource object and reach. A cached list stands while every site still
   * holds the value it was enumerated over: the passes that rewrite a manifest
   * (inline extraction, `!ref` resolution, Phase-5 substitution, scope handles)
   * each replace the value at a site, which is what invalidates it; one that writes
   * on copies of the containers above a site replaces the root's member.
   */
  referenceSites(
    resource: ResourceManifest,
    aliases?: KindResolver,
    aliasesByModule?: ReadonlyMap<string, KindResolver>,
    data: unknown = resource,
    configured?: NamedShapeLookup,
  ): ReachSite[] {
    const decided = this.decided;
    if (decided && !configured) {
      return decidedSites(decided, resource, this.conditionedSitesOf(resource, decided.varying, aliases, aliasesByModule, data)?.sites);
    }
    return this.sitesOf(resource, aliases, aliasesByModule, data, configured)?.sites ?? [];
  }

  /** {@link referenceSites} with the sites whose value a region shows shallow
   *  kept: a slot is still where its value is read, whatever a region holds of
   *  it. */
  shownReferenceSites(
    resource: ResourceManifest,
    aliases?: KindResolver,
    aliasesByModule?: ReadonlyMap<string, KindResolver>,
  ): ReachSite[] {
    const decided = this.decided;
    if (decided) {
      return decidedSites(decided, resource, this.conditionedSitesOf(resource, decided.varying, aliases, aliasesByModule, resource)?.shown);
    }
    return this.sitesOf(resource, aliases, aliasesByModule, resource)?.shown ?? [];
  }

  /** The sites of `data` in `resource`'s reach, as last enumerated while they
   *  stand. Undefined when the kind resolves to no definition. */
  private sitesOf(
    resource: ResourceManifest,
    aliases: KindResolver | undefined,
    aliasesByModule: ReadonlyMap<string, KindResolver> | undefined,
    data: unknown,
    configured?: NamedShapeLookup,
  ): CachedSites | undefined {
    const reach = this.reachOf(resource, aliases, aliasesByModule, configured);
    if (!reach) return undefined;
    let byReach = this.resourceSites.get(resource);
    const cached = byReach?.get(reach);
    if (cached) siteReadObserver?.(cached.shown.length);
    if (
      cached &&
      cached.data === data &&
      cached.shown.every(
        (site, i) =>
          site.holder === undefined ||
          ((site.holder as Record<string | number, unknown>)[site.key!] === site.data &&
            rootContainer(data, site) === cached.containers[i]),
      )
    ) {
      return cached;
    }
    const shown = shownReachSites(reach.schema, data, reach.schemaFrom, true, reach.shapes);
    const sites = withoutShallowSites(shown);
    siteEnumerationObserver?.(sites.length);
    siteReadObserver?.(shown.length);
    if (!byReach) this.resourceSites.set(resource, (byReach = new Map()));
    const held: CachedSites = { reach, data, sites, shown, containers: shown.map((site) => rootContainer(data, site)) };
    byReach.set(reach, held);
    return held;
  }

  /**
   * The CONDITIONED reference reach of `data` (the resource itself by
   * default): every site any configuration's named shapes put there, each
   * item with the condition it holds under — a shape `varying` answers read
   * as its classes, each class's condition joined with where it is reached,
   * OR over the classes declaring the item. Memoized per resource, data and
   * `varying` while every site still holds the value it was read over.
   */
  conditionedReferenceSites<C>(
    resource: ResourceManifest,
    varying: VaryingShapeClasses<C>,
    aliases?: KindResolver,
    aliasesByModule?: ReadonlyMap<string, KindResolver>,
    data: unknown = resource,
  ): ConditionedReachSite<C>[] {
    return this.conditionedSitesOf(resource, varying, aliases, aliasesByModule, data)?.sites ?? [];
  }

  private conditionedSitesOf<C>(
    resource: ResourceManifest,
    varying: VaryingShapeClasses<C>,
    aliases: KindResolver | undefined,
    aliasesByModule: ReadonlyMap<string, KindResolver> | undefined,
    data: unknown,
  ): { sites: ConditionedReachSite<C>[]; shown: ConditionedReachSite<C>[] } | undefined {
    const reach = this.reachOf(resource, aliases, aliasesByModule);
    if (!reach) return undefined;
    let byVarying = this.conditionedSites.get(resource);
    if (!byVarying) this.conditionedSites.set(resource, (byVarying = new Map()));
    const cached = byVarying.get(varying);
    if (
      cached &&
      cached.reach === reach &&
      cached.data === data &&
      cached.shown.every(
        (site) => site.holder === undefined || (site.holder as Record<string | number, unknown>)[site.key!] === site.data,
      )
    ) {
      return cached;
    }
    const classed: VaryingShapes<C> = {
      classesOf: (ref, document) => {
        const id = reach.shapeIdIn(ref, document);
        const classes = id === undefined ? undefined : varying.classesOf(id);
        if (!classes) return undefined;
        for (const each of classes) reach.enter(each.schema, id!);
        return classes;
      },
      always: varying.always,
      and: varying.and,
      or: varying.or,
      isNever: varying.isNever,
    };
    const shown = conditionedReachSites(reach.schema, data, classed, reach.schemaFrom, true, reach.shapes);
    const sites = withoutShallowSites(shown);
    siteEnumerationObserver?.(sites.length);
    const held = { reach, data, sites, shown };
    byVarying.set(varying, held);
    return held;
  }

  /**
   * `body` with every reference reach read through {@link referenceSites}
   * DECIDED from the conditioned reach over `varying`: each item kept where
   * `decide` holds it. While it runs, no copy of a varying shape the registry
   * holds — announced, registered in a layer, or every option kept — is an
   * input to a reach.
   */
  withDecidedReach<T, C>(varying: VaryingShapeClasses<C>, decide: ReachDecision<C>, body: () => T, holds?: (condition: C) => boolean): T {
    const before = this.decided;
    const lookup: NamedShapeLookup = (id) => {
      const classes = varying.classesOf(id);
      if (!classes) return this.schemas.namedShapeFor(id);
      if (holds) return classes.find((each) => holds(each.condition))?.schema;
      return { anyOf: classes.map((each) => each.schema) };
    };
    this.decided = { varying: varying as VaryingShapeClasses, decide: decide as ReachDecision, lookup };
    try {
      return body();
    } finally {
      this.decided = before;
    }
  }

  /**
   * `body` with every reference reach read through {@link referenceSites}
   * over the classes of `varying`: every site any class puts there, each item
   * with where it holds ({@link conditionedReferenceSites}) — what a
   * normalization written once for every way its cut points are decided
   * reads. A read of a kind's patterns or positions answers a varying shape
   * with every class as alternatives. No copy of a varying shape the registry
   * holds is an input to a reach while it runs.
   */
  withConditionedReach<T, C>(varying: VaryingShapeClasses<C>, body: () => T): T {
    const before = this.decided;
    const lookup: NamedShapeLookup = (id) => {
      const classes = varying.classesOf(id);
      if (!classes) return this.schemas.namedShapeFor(id);
      return { anyOf: classes.map((each) => each.schema) };
    };
    this.decided = { varying: varying as VaryingShapeClasses, lookup };
    try {
      return body();
    } finally {
      this.decided = before;
    }
  }

  /** Every concrete position of `data` at or above one of its reference slots
   *  (`reachPositions`), schema-from slots expanded. Empty when the kind
   *  resolves to no definition. */
  referencePositions(
    resource: ResourceManifest,
    aliases?: KindResolver,
    aliasesByModule?: ReadonlyMap<string, KindResolver>,
    data: unknown = resource,
    configured?: NamedShapeLookup,
  ): ReachPosition[] {
    const reach = this.reachOf(resource, aliases, aliasesByModule, configured ?? this.decided?.lookup);
    return reach ? reachPositions(reach.schema, data, reach.schemaFrom, reach.shapes) : [];
  }

  /** The patterns a resource's kind declares, schema-from slots expanded, or
   *  undefined when the kind resolves to no definition. */
  declaredReachOf(
    resource: { kind: string; metadata?: { module?: unknown } },
    aliases?: KindResolver,
    aliasesByModule?: ReadonlyMap<string, KindResolver>,
    configured?: NamedShapeLookup,
  ): DeclaredReach | undefined {
    const reach = this.reachOf(resource, aliases, aliasesByModule, configured ?? this.decided?.lookup);
    if (!reach) return undefined;
    return (reach.declared ??= declaredReach(reach.schema, reach.schemaFrom, reach.shapes));
  }

  /**
   * The schema an `x-telo-schema-from` slot derives its shape from.
   *
   * Only the STATIC form resolves: an anchor that is a dotted alias-qualified
   * kind (`Acme.Request/$defs/Matcher`). The polymorphic forms — a
   * relative anchor, or a single-segment absolute one — name a sibling property
   * whose value is known per resource, so a definition-level lookup would be
   * guessing at one instance's shape.
   *
   * Its own method because a schema-from slot is otherwise INVISIBLE to anything
   * reading `properties`: the reach needs the nested ref slots, and an IDE
   * needs the very same node to offer a key or describe one. Two resolutions of
   * one annotation would eventually disagree about which anchors are static.
   */
  resolveSchemaFromNode(
    schemaFrom: string,
    ownerScope: AliasResolver,
  ): Record<string, any> | undefined {
    return this.resolveSchemaFromAnchor(schemaFrom, ownerScope)?.node;
  }

  /** {@link resolveSchemaFromNode}, with the anchor definition and its whole
   *  schema — the document the anchor's own local `$ref`s resolve against. */
  private resolveSchemaFromAnchor(
    schemaFrom: string,
    ownerScope: KindResolver | undefined,
  ):
    | { node: Record<string, any>; document: Record<string, any>; definition: ResourceDefinition }
    | undefined {
    const read = readSchemaFrom(schemaFrom);
    if (!read?.anchor.includes(".")) return undefined;
    const { anchor: anchorName, pointer: jsonPointer } = read;

    const targetKind = ownerScope ? ownerScope.resolveKind(anchorName) : anchorName;
    if (!targetKind) return undefined;
    const targetDef = this.kinds.resolve(targetKind);
    const document = this.ancestry.effectiveSchemaOf(targetDef) as Record<string, any> | undefined;
    if (!targetDef || !document) return undefined;
    const subSchema = navigateJsonPointer(document, jsonPointer);
    if (!subSchema || typeof subSchema !== "object") return undefined;
    return { node: subSchema as Record<string, any>, document, definition: targetDef };
  }
}

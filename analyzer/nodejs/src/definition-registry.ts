import type { NamedShapeLookup } from "./eval-paths.js";
import { InPlaceCycleGuard } from "./schema-in-place-cycle.js";
import type { ResourceDefinition, ResourceManifest } from "@telorun/sdk";
import { schemaWithTagsAsText } from "./schema-tag-text.js";
import { canonicalTypeSchemaId, parseCanonicalTypeSchemaId, parseTeloTypeRef } from "@telorun/sdk";
import type { AliasResolver } from "./alias-resolver.js";
import { KERNEL_BUILTINS } from "./builtins.js";
import type { CelEnvironmentShape } from "./cel-environment-document.js";
import { frozenSchemaCopy, isFrozenSchema } from "./frozen-kind-schema.js";
import { sourceDocumentOf } from "./schema-provenance.js";
import { isCapabilityRole } from "./capability-roster.js";
import { moduleAliasScope, type KindResolver } from "./module-alias-scope.js";
import {
  declaredReach,
  conditionedReachSites,
  decidedReachSites,
  reachPositions,
  reachSites,
  type ConditionedReachSite,
  type DeclaredReach,
  type ReachPosition,
  type ReachSite,
  type ResolvedSchemaNode,
  type SchemaFromResolver,
  type ShapeResolver,
  type VaryingShapes,
} from "./reference-reach.js";
import { navigateJsonPointer } from "./schema-compat.js";
import { schemaAtPointer } from "./schema-at-pointer.js";
import {
  createAjv,
  finishedValidation,
  returnBlankAjv,
  takeBlankAjv,
  withinValueDepth,
  type SchemaValidationOutcome,
} from "./schema-validation.js";
import { SchemaNodeValidator } from "./schema-node-validator.js";
import { judgeSchemaFindings, type UnionPlan } from "./schema-findings-judge.js";
import type { StandIns } from "./stand-in-findings.js";
import {
  explainFormatErrors,
  formatSingleError,
  schemaIssues,
  withEnumValues,
  type AjvErrorLike,
  type SchemaIssue,
} from "./schema-error-report.js";
import {
  authorSchemaChain,
  effectiveAuthorSchema,
  effectiveStatusSchema,
  inheritedCapability,
  publishedOwnFields,
  type DefResolver,
} from "./extends-resolution.js";
import { withReachedFragmentDefs } from "./pointer-base-fragments.js";
import { kindProjectionDeclarer } from "./schema-projection.js";
import {
  declaredDisplayMessageEntries,
  effectiveThrows,
  type DeclaredDisplayMessageEntry,
  type ThrowsBlock,
} from "./throws-ceiling.js";
import {
  carveReadingSchema,
  carveSummaryAt,
  currentCarveContext,
  isRecordingCarveFocus,
  observeCarveJudgement,
  registerSchemaCarveKeyword,
  withCarveOffset,
} from "./schema-carve.js";
import type { OwnValuePositions } from "./value-depth.js";

/**
 * Everything a kind means once its `extends` chain is folded, as one answer —
 * the definition itself stays as its author wrote it. Each field is the same
 * object on every read until a registration changes what it is built from.
 */
export interface EffectiveKind {
  /** The author-facing schema: a merge-form child's parent's merged with its
   *  own, a `base:` child's own. Undefined when nothing folded declares one. */
  readonly schema: Record<string, any> | undefined;
  /** The observed state the kind reports, `status:` folded along `extends`. */
  readonly status: Record<string, any> | undefined;
  /** The `throws:` block governing the kind, nearest along `extends`. */
  readonly throws: ThrowsBlock | undefined;
  /** The fields a merge-form delegating child publishes over its parent's reading. */
  readonly publishedOwnFields: readonly string[];
  /** Per code, the display message the nearest declaration gives it. */
  readonly displayMessages: Readonly<Record<string, DeclaredDisplayMessageEntry>>;
  /** The capability, the kind's own or the nearest along `extends`. */
  readonly capability: string | undefined;
  /** The definition declaring the kind's projection (`x-telo-schema-projection`
   *  or `-from`), nearest along merge-form `extends`; undefined for none. */
  readonly projectionDeclarer: ResourceDefinition | undefined;
}

/** Pure kind → ResourceDefinition map. No controller loading, no lifecycle. */
/** What `ajv.compile` hands back: a predicate carrying its own `errors`. */
type CompiledValidator = ((data: unknown) => boolean) & { errors?: any[] | null };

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

/** Observe, until the returned function is called, every read of a registry
 *  copy of a named shape some configuration varies — announced, registered in
 *  a layer, or with every option kept — by a reach while one is decided over
 *  the varying shapes' classes (`withDecidedReach`). */
export function observeVaryingShapeCopyReads(listener: (id: string) => void): () => void {
  varyingCopyRead = listener;
  return () => {
    if (varyingCopyRead === listener) varyingCopyRead = undefined;
  };
}

/** A resource's concrete sites as last enumerated, with what they were read over. */
interface CachedSites {
  reach: KindReach;
  data: unknown;
  sites: ReachSite[];
}

/** The canonical id of the named shape a non-local `$ref` names: the id itself
 *  once canonical, and the authored `telo://<authority>/<Type>` resolved in the
 *  module that wrote it. Undefined for anything else. */
function shapeId(
  ref: string,
  module: string | undefined,
  scope: KindResolver | undefined,
): string | undefined {
  if (parseCanonicalTypeSchemaId(ref)) return ref;
  const authored = parseTeloTypeRef(ref);
  if (!authored) return undefined;
  const owner = authored.authority === "Self" ? module : scope?.moduleForAlias?.(authored.authority);
  return owner === undefined ? undefined : canonicalTypeSchemaId(owner, authored.typeName);
}

/** The schema a failed compile could not resolve a reference to — AJV's
 *  missing-reference error names it. */
function missingSchemaOf(err: unknown): string | undefined {
  const missing = (err as { missingSchema?: unknown } | null)?.missingSchema;
  return typeof missing === "string" && missing.length > 0 ? missing : undefined;
}

/** The owner-scope key when no alias table is in play. */
const CANONICAL_SCOPE = {};

/** An AJV instance with what was compiled on it. */
interface SchemaStore {
  readonly ajv: ReturnType<typeof createAjv>;
  readonly compiled: WeakMap<Record<string, any>, CompiledValidator>;
  nodes?: { ajv: ReturnType<typeof createAjv>; validator: SchemaNodeValidator };
  /** Which schemas reach an in-place cycle, read through this store. */
  cycles?: InPlaceCycleGuard;
}

/**
 * The named shapes one analysis run reads and nothing else reads — every shape
 * the shared registry may not hold, which is one some configuration varies.
 * Dropped when the run ends, with everything compiled while it was open.
 */
interface ShapeLayer {
  /** Whether a shape belongs to the shared registry. */
  readonly shared: (id: string) => boolean;
  /** Every shape the run announced or registered, by id. */
  readonly shapes: Map<string, Record<string, any>>;
  /** Every shape the run registered, by id. */
  readonly registered: Map<string, Record<string, any>>;
  /** Its own instance, the shared registrations and its own — made with the
   *  first shape it registers, or when it opens for an analysis that withholds
   *  shapes. */
  store?: SchemaStore;
}

export class DefinitionRegistry {
  private readonly environmentsByName = new Map<string, CelEnvironmentShape>();

  constructor() {
    // The built-ins are this package's own constants, meta-validated once by
    // their test rather than on every registry, where validating them was a
    // third of a registry's cost.
    for (const def of KERNEL_BUILTINS) this.add(def, true);
  }

  /** Per-instance AJV for cross-module $ref resolution. Isolated so each registry
   *  (and thus each AnalysisContext) has its own schema store — no stale schemas
   *  across analyze() calls and no unbounded growth across the process lifetime. */
  private sharedStore: SchemaStore = { ajv: createAjv(), compiled: new WeakMap() };
  /** Each kind's claimed `telo://<module>/<Kind>` id, by kind key. */
  private readonly kindIdByKey = new Map<string, string>();
  /** Claimed kind ids not yet registered, with the kind each addresses. */
  private readonly pendingKindIds = new Map<string, string>();
  /** Registered kind ids, with whether AJV accepted the schema. */
  private readonly materializedKindIds = new Map<string, boolean>();
  /** The built-in kinds, whose schemas are not meta-validated. */
  private readonly trustedKinds = new Set<string>();
  /** The run's named-shape layer, while one is open. */
  private layer: ShapeLayer | undefined;
  /** How the unions of a value judged in parts are decided, while a judgement
   *  of one is open. */
  private unionPlan: UnionPlan | undefined;
  /** The named shapes some configuration varies: never shared, so read outside
   *  a run they are refused rather than answered from some configuration. */
  private readonly withheld = new Set<string>();
  private readonly registeredSchemaIds = new Set<string>();
  /** Every schema `ajv` holds by id, as registered — what {@link nodeValidator}'s
   *  instance is given, so a reference resolves there as it does here. */
  private readonly registeredSchemas: Array<{ schema: object; id: string }> = [];

  /** The store answering now: an open layer's once it has one. */
  private get store(): SchemaStore {
    return this.layer?.store ?? this.sharedStore;
  }

  private get ajv(): ReturnType<typeof createAjv> {
    return this.store.ajv;
  }
  /** The subset of `registeredSchemaIds` claimed by a kind's schema. Kinds and
   *  named `Telo.Type`s share one `telo://<module>/<Name>` id space, so this is
   *  what lets a colliding type name be reported instead of silently dropped. */
  private readonly definitionSchemaIds = new Set<string>();
  /** Each named `Telo.Type`'s schema as its resource holds it, by canonical id —
   *  the document the reference reach walks where a kind's schema `$ref`s it. */
  private readonly namedShapes = new Map<string, Record<string, any>>();

  private readonly defs = new Map<string, ResourceDefinition>();
  /** Reverse inheritance index: parent kind → direct child kinds. */
  private readonly extendedBy = new Map<string, string[]>();
  /** Each kind's {@link EffectiveKind}, until a registration. */
  private readonly effectiveKinds = new Map<string, EffectiveKind>();
  /** Per kind key, per owner alias scope — cleared with `effectiveKinds`. */
  private readonly kindReaches = new Map<string, WeakMap<object, KindReach>>();
  /** The reaches read through a configuration's own named shapes, by lookup. */
  private configuredReaches = new WeakMap<NamedShapeLookup, Map<string, WeakMap<object, KindReach>>>();
  /** Per resource, per reach: a configuration view and the registry read one
   *  resource through different reaches, and neither evicts the other's. */
  private readonly resourceSites = new WeakMap<object, Map<KindReach, CachedSites>>();
  private readonly conditionedSites = new WeakMap<
    object,
    Map<VaryingShapeClasses<any>, { reach: KindReach; data: unknown; sites: ConditionedReachSite<any>[] }>
  >();
  private decided: DecidedReach | undefined;
  /** DEPRECATED module identity table: identity string → canonical module name
   *  ("std/pipeline" → "pipeline"). Serves only the legacy
   *  `<namespace>/<module>#<Kind>` form of `x-telo-ref`, kept resolvable for
   *  module versions published before constraints named their target by import
   *  alias. Fed by `metadata.namespace`, which nothing else reads. */
  private readonly identityMap = new Map<string, string>();

  /** Drops every cached reach, a configuration view's included: what a reach
   *  is built from has changed. */
  private clearReaches(): void {
    this.kindReaches.clear();
    this.configuredReaches = new WeakMap();
  }

  /** `written` is the document `definition` was derived from, and `kinds` the
   *  step of that derivation holding only its annotation kinds canonical
   *  (`AnalysisRegistry.registerDefinition`). */
  register(definition: ResourceDefinition, written?: object, kinds?: ResourceDefinition): void {
    this.add(definition, false);
    if (written) this.registeredFrom.set(definition, written);
    const key = registryKeyOf(definition);
    if (written && kinds && kinds !== written) {
      this.canonicalKindCopies.set(written, kinds);
      this.canonicalKindsByKey.set(key, kinds);
    } else {
      this.canonicalKindsByKey.delete(key);
    }
  }

  /** The kind document `written` with the kinds its annotations name canonical
   *  in its declaring module and every other node as written — what a reader
   *  judging the document's annotations compares — or `written` itself when it
   *  names none to change. */
  withCanonicalKinds<T extends { metadata?: unknown }>(written: T): T {
    const known = this.canonicalKindCopies.get(written) as T | undefined;
    if (known) return known;
    // A projection of the document (an expansion's, a pass's clone) reads the
    // form its written document registered.
    const metadata = written.metadata as { name?: unknown; module?: unknown } | undefined;
    if (typeof metadata?.name !== "string") return written;
    const key = typeof metadata.module === "string" && metadata.module ? `${metadata.module}.${metadata.name}` : metadata.name;
    return (this.canonicalKindsByKey.get(key) as T | undefined) ?? written;
  }
  private readonly canonicalKindCopies = new WeakMap<object, ResourceDefinition>();
  /** The document each registered definition was derived from. */
  private readonly registeredFrom = new WeakMap<ResourceDefinition, object>();

  /** The frozen canonical schema registered for the kind `kind` declares, when
   *  `kind` — or the document it was copied from — is the document registered
   *  for that kind; the passes judging a kind document read it rather than a
   *  copy of their own. */
  registeredSchemaOf(kind: { metadata?: unknown }): Record<string, any> | undefined {
    const metadata = kind.metadata as { name?: unknown; module?: unknown } | undefined;
    if (typeof metadata?.name !== "string") return undefined;
    const key = typeof metadata.module === "string" && metadata.module ? `${metadata.module}.${metadata.name}` : metadata.name;
    const definition = this.defs.get(key);
    const written = definition && this.registeredFrom.get(definition);
    if (!written || (kind !== written && sourceDocumentOf(kind) !== written)) return undefined;
    const schema = definition.schema;
    return isFrozenSchema(schema) ? (schema as Record<string, any>) : undefined;
  }
  private readonly canonicalKindsByKey = new Map<string, ResourceDefinition>();


  /** Bumped by every registration, a re-registration of a kind included: what
   *  a reader memoizing over the registered definitions keys on. */
  get generation(): number {
    return this.registrations;
  }
  private registrations = 0;

  /** `trustedSchema` skips meta-validating the schema — only for the built-ins,
   *  whose validity a test asserts once. */
  private add(definition: ResourceDefinition, trustedSchema: boolean): void {
    const { name, module: mod } = definition.metadata;
    const key = registryKeyOf(definition);
    this.defs.set(key, definition);
    this.registrations++;
    // What a kind means along `extends` depends on its parent — possibly
    // registered after this child — so it recomputes lazily against the
    // now-larger def set.
    this.effectiveKinds.clear();
    this.clearReaches();
    // ROLE MEMBERSHIP, not inheritance: a kind playing `Telo.Invocable` is accepted
    // wherever the role's abstract is, and transitively wherever its parent is
    // (`Telo.Executable`). Only a roster role is indexed — `capability:` names
    // nothing else, and a role abstract naming itself adds no edge.
    if (
      typeof definition.capability === "string" &&
      definition.capability !== key &&
      isCapabilityRole(definition.capability)
    ) {
      this.addExtendedBy(definition.capability, key);
    }
    // `extends` — first-class "implements-this-abstract" edge. Alias-form resolution
    // happens in the analyzer before register() is called (analyzer.ts pre-resolves
    // via aliases.resolveKind), so the value here is already the canonical kind string
    // (e.g. "workflow.Backend"). If the analyzer could not resolve the alias (partial
    // context, or the declaring file doesn't import the target's alias), the value
    // stays as the original alias-prefixed form; validateExtends emits EXTENDS_MALFORMED
    // or EXTENDS_UNKNOWN_TARGET depending on the case.
    if (definition.extends) {
      this.addExtendedBy(definition.extends, key);
    }
    // Auto-register the legacy telo identity when any Telo built-in is registered,
    // so an already-published `x-telo-ref: "telo#Invocable"` still resolves.
    if (definition.kind === "Telo.Abstract" && mod === "Telo") {
      this.identityMap.set("telo", "Telo");
    }
    if (trustedSchema) this.trustedKinds.add(key);
    else this.trustedKinds.delete(key);
    // A kind's id addresses what its descendants mean as much as itself.
    let replaced = false;
    for (const affected of [key, ...this.descendantKeys(key)]) {
      const id = this.kindIdByKey.get(affected);
      if (id !== undefined && this.dematerializeKindSchema(id, affected)) replaced = true;
    }
    if (replaced) this.rebuildStores();
    if (mod && (definition.schema || definition.extends)) this.claimKindSchemaId(mod, name as string, key);
  }

  /** The keys of every kind extending `key`, to any depth. */
  private descendantKeys(key: string): string[] {
    const out: string[] = [];
    const queue = [key];
    const seen = new Set(queue);
    while (queue.length > 0) {
      for (const child of this.extendedBy.get(queue.shift()!) ?? []) {
        if (seen.has(child)) continue;
        seen.add(child);
        out.push(child);
        queue.push(child);
      }
    }
    return out;
  }

  private addExtendedBy(parent: string, child: string): void {
    const children = this.extendedBy.get(parent);
    if (children) {
      if (!children.includes(child)) children.push(child);
    } else {
      this.extendedBy.set(parent, [child]);
    }
  }

  /** DEPRECATED. Register a module identity so the legacy
   *  `<namespace>/<module>#<Kind>` form of `x-telo-ref` still resolves for module
   *  versions published before constraints named their target by import alias.
   *  New manifests declare no namespace and need no identity — their constraints
   *  are canonicalized to `<module>.<Kind>` before registration.
   *
   *  The "telo" identity is reserved for the built-in module and is populated
   *  automatically when a `Telo.Abstract` registers. A namespace-less module must
   *  not claim it: overwriting the entry would repoint every legacy `telo#…`
   *  constraint at a module that declares no such kind, and the resulting
   *  unresolvable ref reads as partial context rather than an error.
   *
   *  @param namespace  The module's `metadata.namespace`, or null when it declares none.
   *  @param moduleName The module's `metadata.name` (e.g. "pipeline", "web-server"). */
  registerModuleIdentity(namespace: string | null, moduleName: string): void {
    if (!namespace || moduleName === "Telo") return;
    this.identityMap.set(`${namespace}/${moduleName}`, moduleName);
  }

  /** Registers an evaluation environment under its canonical name. */
  registerEnvironment(environment: CelEnvironmentShape): void {
    this.environmentsByName.set(environment.name, environment);
  }

  /** The evaluation environment registered under a canonical `<Module>.<Name>`. */
  environment(name: string): CelEnvironmentShape | undefined {
    return this.environmentsByName.get(name);
  }

  /** Every evaluation environment registered, in registration order. */
  environments(): Iterable<CelEnvironmentShape> {
    return this.environmentsByName.values();
  }

  /** Registers a named `Telo.Type` resource's schema under its canonical
   *  module-scoped URI `$id` (`telo://<module>/<name>`), so a sibling schema's
   *  `$ref: "telo://Self/<name>"` (rewritten to the canonical form by
   *  `resolveSchemaTypeRefs`) resolves during AJV compilation. Mirrors the
   *  kernel type controller's `registerSchema(canonicalTypeSchemaId(...))`.
   *
   *  Returns `false` when a kind schema in the same module already owns the id —
   *  a name collision between a kind and a named type. Definitions register
   *  first, so the type is the one that would be dropped, and every
   *  `$ref: "telo://<module>/<Name>"` would then silently validate against the
   *  kind's schema instead. The caller reports it; nothing is overwritten. */
  registerNamedTypeSchema(id: string, schema: Record<string, any>): boolean {
    if (this.definitionSchemaIds.has(id)) return false;
    const layer = this.layer;
    if (layer && !layer.shared(id)) {
      if (layer.registered.has(id)) return true;
      const store = this.layerStore(layer);
      const registered = schemaWithTagsAsText(this.withFragments(schema)) as object;
      try {
        store.ajv.addSchema(registered, id, undefined, true);
      } catch {
        // Unregistered, as `tryAddSchema` leaves a schema AJV refuses.
        return true;
      }
      store.nodes?.ajv.addSchema(registered, id, undefined, false);
      layer.registered.set(id, schema);
      layer.shapes.set(id, schema);
      this.clearReaches();
      return true;
    }
    if (this.registeredSchemaIds.has(id) || this.sharedStore.ajv.getSchema(id)) return true;
    if (!this.tryAddSchema(schema, id)) return true;
    this.registeredSchemaIds.add(id);
    // The registered document supersedes the one announced before the passes
    // that resolve what it holds.
    this.namedShapes.set(id, schema);
    this.clearReaches();
    return true;
  }

  /** The named shape a non-local `$ref` written in `module` names — announced
   *  or registered — with the module declaring it; `scope` resolves the
   *  authored `telo://<Alias>/<Type>` spelling. */
  namedShapeAt(
    ref: string,
    module: string | undefined,
    scope: KindResolver | undefined,
  ): { schema: Record<string, any>; module: string } | undefined {
    const id = shapeId(ref, module, scope);
    if (id === undefined) return undefined;
    const schema = this.namedShapeFor(id) ?? this.schemaForId(id);
    return schema ? { schema, module: parseCanonicalTypeSchemaId(id)!.moduleName } : undefined;
  }

  /** Whether a kind's schema claims `id`, so a named type of that id is a collision. */
  claimsSchemaId(id: string): boolean {
    return this.definitionSchemaIds.has(id);
  }

  /**
   * Announces a named `Telo.Type`'s schema to the reference reach, ahead of its
   * registration: a kind whose schema `$ref`s the shape reaches the slots it
   * declares, and the passes that resolve and extract what a resource holds at
   * those slots run before a shape can be registered — registration takes the
   * schema with its own references already resolved, which those same passes
   * produce. A shape already registered, and a kind's own id, are left alone.
   */
  announceNamedShape(id: string, schema: Record<string, any>): void {
    if (this.definitionSchemaIds.has(id) || this.registeredSchemaIds.has(id)) return;
    const layer = this.layer;
    if (layer && !layer.shared(id)) {
      if (layer.registered.has(id)) return;
      layer.shapes.set(id, schema);
    } else {
      this.namedShapes.set(id, schema);
    }
    this.clearReaches();
  }

  /** `schema` carrying the hoisted fragments of every named shape it reaches,
   *  announced or registered, which a pointer `$ref` based in it needs. */
  private withFragments(schema: Record<string, any>): Record<string, any> {
    return withReachedFragmentDefs(schema, (id) => this.namedShapeFor(id));
  }

  /** The announced or registered shape at `id`: the open layer's first. */
  private namedShapeFor(id: string): Record<string, any> | undefined {
    return this.layer?.shapes.get(id) ?? this.namedShapes.get(id);
  }

  /**
   * Opens the named-shape layer of one analysis run: every shape `shared`
   * refuses is announced and registered into it rather than the shared
   * registry, read by this run alone, and dropped by {@link closeShapeLayer}
   * with everything compiled while it was open. A shape a configuration varies
   * thus never answers another run, nor a reader outside every run.
   */
  openShapeLayer(shared: (id: string) => boolean): void {
    if (this.layer) throw new Error("internal: a named-shape layer is already open.");
    this.layer = { shared, shapes: new Map(), registered: new Map() };
    // Compiled only on the layer's own instance from the start, so nothing the
    // run compiles stays in the shared one.
    if (this.withheld.size > 0) this.layerStore(this.layer);
    this.clearReaches();
  }

  /** Closes the open layer, dropping it, and returns what it registered. */
  closeShapeLayer(): ReadonlyMap<string, Record<string, any>> {
    const layer = this.layer;
    if (!layer) throw new Error("internal: no named-shape layer is open.");
    this.layer = undefined;
    this.releaseLayerStore(layer);
    this.clearReaches();
    return layer.registered;
  }

  /** Hands a layer's instances back blank: nothing compiled for one run
   *  answers another. */
  private releaseLayerStore(layer: ShapeLayer): void {
    if (!layer.store) return;
    returnBlankAjv(layer.store.ajv);
    if (layer.store.nodes) returnBlankAjv(layer.store.nodes.ajv);
    layer.store = undefined;
  }

  /** Marks `ids` as shapes some configuration varies, until
   *  {@link releaseWithheldShapes}: outside a run, reading one is an internal
   *  error rather than an answer. */
  withholdShapes(ids: Iterable<string>): void {
    for (const id of ids) this.withheld.add(id);
  }

  releaseWithheldShapes(): void {
    this.withheld.clear();
  }

  /** The ids of the named shapes the shared registry holds. */
  sharedNamedShapeIds(): ReadonlySet<string> {
    return new Set([...this.registeredSchemaIds].filter((id) => !this.definitionSchemaIds.has(id)));
  }

  /** The open layer's instance: every shared registration, then its own. */
  private layerStore(layer: ShapeLayer): SchemaStore {
    if (!layer.store) {
      // A key's door judges on the layer, so the carves it issues answer there.
      const ajv = takeBlankAjv("layer", carvingAjv);
      for (const { schema, id } of this.registeredSchemas) ajv.addSchema(schema, id, undefined, false);
      layer.store = { ajv, compiled: new WeakMap() };
    }
    return layer.store;
  }

  /** A read outside every run of a shape some configuration varies. */
  private refuseWithheld(id: string | undefined): void {
    if (id === undefined || this.layer || !this.withheld.has(id)) return;
    throw new Error(
      `internal: the named shape '${id}' varies between configurations and was read outside every configuration's run — only a key's environment answers it.`,
    );
  }

  /**
   * Register a schema, surviving one AJV refuses.
   *
   * `addSchema` META-VALIDATES and THROWS, and a throw here escapes the whole
   * analyze pass: one author schema with `minimum: "3"` in it aborted the run
   * with AJV's own unanchored text and took every other diagnostic in the file
   * down with it — including the anchored one that says exactly which keyword is
   * wrong. Registration is a lookup table for `$ref` resolution, so failing to
   * fill one entry costs a reference that could not have resolved anyway.
   *
   * Nothing is swallowed: an unregisterable schema is invalid, and the two
   * checks that report it both run afterwards and both anchor on the offending
   * line — `SCHEMA_VIOLATION` from the `KindSchema` / `JsonSchema7` fragment the
   * slot points at, and `SCHEMA_COMPILE_ERROR` from {@link schemaCompileError},
   * which wraps `compile` for this same reason.
   */
  private tryAddSchema(schema: Record<string, any>, id: string, trusted = false): boolean {
    const registered = schemaWithTagsAsText(this.withFragments(schema)) as object;
    try {
      // `trusted` skips meta-validation; only for the built-ins, whose validity
      // their own test asserts.
      this.sharedStore.ajv.addSchema(registered, id, undefined, !trusted);
    } catch {
      return false;
    }
    this.registeredSchemas.push({ schema: registered, id });
    this.sharedStore.nodes?.ajv.addSchema(registered, id, undefined, false);
    const layered = this.layer?.store;
    layered?.ajv.addSchema(registered, id, undefined, false);
    layered?.nodes?.ajv.addSchema(registered, id, undefined, false);
    return true;
  }

  /**
   * Validates one node of a schema inside its own document, for the judge. On an
   * instance of its own: locating a finding's node needs verbose errors, and
   * verbose errors would change what every other failure reads as. Created by
   * the first failure that has a union to decide.
   */
  private nodeValidator(): SchemaNodeValidator {
    const store = this.store;
    if (!store.nodes) {
      const ajv =
        store === this.sharedStore ? createAjv("analysis-verbose") : takeBlankAjv("layer-verbose", verboseCarvingAjv);
      for (const { schema, id } of this.registeredSchemas) ajv.addSchema(schema, id, undefined, false);
      if (store !== this.sharedStore) {
        for (const [id, schema] of this.layer!.registered) {
          ajv.addSchema(schemaWithTagsAsText(this.withFragments(schema)) as object, id, undefined, false);
        }
      }
      const validator = new SchemaNodeValidator(ajv, {
        canonical: (schema) => schemaWithTagsAsText(schema) as object,
        // `tryAddSchema` mirrors only what registered; a schema `this.ajv`
        // resolves otherwise (one held though its registration was refused, an
        // `$id` a compiled schema carried) is read off it.
        resolveReference: (id) => this.schemaForId(id),
      });
      store.nodes = { ajv, validator };
    }
    return store.nodes.validator;
  }

  /** Runs `body` with `plan` deciding the unions of every value it validates
   *  (`schema-findings-judge.ts`). */
  withUnionPlan<T>(plan: UnionPlan, body: () => T): T {
    const outer = this.unionPlan;
    this.unionPlan = plan;
    try {
      return body();
    } finally {
      this.unionPlan = outer;
    }
  }

  /** `errors` judged: each union decided, and what the stand-ins in `data`
   *  excuse dropped — or that judging them could not finish. */
  private judged(
    errors: AjvErrorLike[] | null | undefined,
    data: unknown,
    schema: Record<string, any>,
    standIns: StandIns | undefined,
  ): SchemaValidationOutcome<AjvErrorLike> {
    const plan = this.unionPlan;
    const carves = currentCarveContext();
    // A carve's stand-in is read, for a union's candidates and tags, as its
    // summary's decision part where it applies.
    const reference = (node: object, ref: string, at?: string) => {
      const target = this.nodeValidator().reference(node, ref);
      const found = carves && at !== undefined ? carveSummaryAt((target as { schemaCarve?: unknown } | undefined)?.schemaCarve, at) : undefined;
      return found ? carveReadingSchema(found.summary) : target;
    };
    return judgeSchemaFindings(errors, {
      value: data,
      schema,
      ...(standIns ? { standIns } : {}),
      validate: (node, value, at) => withCarveOffset(at, () => this.nodeValidator().findingsFor(schema)(node, value)),
      reference,
      ...(plan ? { plan, unionsAt: (place: string) => this.nodeValidator().unionsAt(schema, data, place) } : {}),
      ...(carves
        ? {
            carve: (carve: string, place: string) => carves.table.get(carve)?.get(place),
            observe: (judged) =>
              observeCarveJudgement(carves, judged, errors ?? [], data, schema, reference, (ref, at) => {
                const target = this.nodeValidator().absoluteReference(ref);
                const found = carveSummaryAt((target as { schemaCarve?: unknown } | undefined)?.schemaCarve, at);
                return found ? carveReadingSchema(found.summary) : target;
              }, (finding) => schemaIssues([finding as AjvErrorLike], data)[0]?.message ?? finding.message ?? ""),
          }
        : {}),
    });
  }

  /** Whether `data` is to be judged whatever the validator says of it: a union
   *  of it is decided by the open plan. */
  private judgedWhole(data: unknown): boolean {
    return this.unionPlan?.placesIn(data) !== undefined;
  }

  /** True when a schema is registered under `id` (a canonical `telo://` type id
   *  or a definition `$id`). Used to flag schema `$ref`s that resolve to nothing. */
  hasSchemaId(id: string): boolean {
    this.refuseWithheld(id);
    this.materializeKindSchema(id);
    return (
      this.registeredSchemaIds.has(id) || !!this.layer?.registered.has(id) || this.ajv.getSchema(id) !== undefined
    );
  }

  /** The schema registered under `id`, for a structural comparison that must see
   *  THROUGH a named shape. Declaring a shape once and referencing it is the
   *  sanctioned way to reuse one, so a comparator that cannot follow the
   *  reference judges two opaque nodes and learns nothing.
   *
   *  A registered id is READ, never compiled: this is a structural lookup, and
   *  compiling a shape the registry holds but cannot compile throws out of
   *  whichever walk asked. That shape's compile failure is reported where the
   *  shape is validated, not here. */
  /** {@link schemaForId} as the named-shape lookup every eval-site walk takes. */
  readonly shapeLookup: NamedShapeLookup = (id) => this.schemaForId(id);

  schemaForId(id: string): Record<string, any> | undefined {
    this.refuseWithheld(id);
    this.materializeKindSchema(id);
    let entry = this.ajv.schemas[id] ?? this.ajv.refs[id];
    while (typeof entry === "string") entry = this.ajv.schemas[entry] ?? this.ajv.refs[entry];
    const schema = entry ? entry.schema : this.ajv.getSchema(id)?.schema;
    return schema && typeof schema === "object" ? (schema as Record<string, any>) : undefined;
  }

  /**
   * Validates a resource's configuration against its kind's schema, with the
   * offending field's path — what a `SCHEMA_VIOLATION` diagnostic is built from.
   *
   * On THIS registry's AJV, which is the point: it holds every registered
   * definition schema and every named `Telo.Type`, so a kind whose schema
   * references a shape declared elsewhere is checked rather than skipped. The
   * module-level instance this used to run on had none of them registered, so
   * such a schema failed to compile and the failure was swallowed — a resource
   * could be arbitrarily wrong and `telo check` reported nothing, while the
   * kernel (whose validator does resolve the reference) rejected it at boot.
   * Two AJVs answering one question is what made that possible; there is now
   * one, and it is the same one `schemaCompileError` reports through.
   */
  validateWithRefs(data: unknown, schema: Record<string, any>, standIns?: StandIns): SchemaValidationOutcome<string> {
    const judged = this.judgedValidation(data, schema, standIns);
    if (!judged.finished) return judged;
    return finishedValidation((withEnumValues(explainFormatErrors(judged.issues, data), data) ?? []).map(formatSingleError));
  }

  /** {@link validateWithRefs} for the node at `keys` of `document`, read where it
   *  sits there (`schemaAtPointer`), so its `#…` references name `document`'s
   *  nodes — never the node taken out of it. */
  validateAtPointer(
    data: unknown,
    document: Record<string, any>,
    keys: readonly string[],
    standIns?: StandIns,
  ): SchemaValidationOutcome<string> {
    return this.validateWithRefs(data, schemaAtPointer(document, keys), standIns);
  }

  /** {@link validateWithRefs}, with the path each issue is anchored at. */
  validateResourceConfig(
    data: unknown,
    schema: Record<string, any>,
    standIns?: StandIns,
    /** The values `data` holds that are validated on their own, each a leaf of
     *  its depth (`own-value-positions.ts`). */
    ownValues?: OwnValuePositions,
  ): SchemaValidationOutcome {
    // A carve focus being recorded reads the judgement of a valid value too.
    const judged = this.judgedValidation(data, schema, standIns, true, ownValues);
    return judged.finished ? finishedValidation(schemaIssues(judged.issues, data)) : judged;
  }

  /** `data` validated against `schema` and every finding judged — none for a
   *  schema that does not compile — or that the validation could not finish.
   *  With `carveFocus`, a valid value is judged while a carve focus records. */
  private judgedValidation(
    data: unknown,
    schema: Record<string, any>,
    standIns: StandIns | undefined,
    carveFocus = false,
    ownValues?: OwnValuePositions,
  ): SchemaValidationOutcome<AjvErrorLike> {
    const validate = this.compiledFor(schema);
    if (!validate) return finishedValidation([]);
    return withinValueDepth(data, () => {
      const valid = validate(data);
      if (valid && !this.judgedWhole(data) && !(carveFocus && isRecordingCarveFocus())) return finishedValidation([]);
      return this.judged(valid ? [] : validate.errors, data, schema, standIns);
    }, ownValues);
  }

  /** Memoized per schema OBJECT — the analyzer validates every resource of a
   *  kind against the same one, and this runs at keystroke time in an editor.
   *  A schema AJV refuses compiles to `undefined`; that is reported once,
   *  anchored on the owning definition, by `schemaCompileError`. So does one
   *  reaching an in-place cycle, reported at its declaration. */
  private compiledFor(schema: Record<string, any>): CompiledValidator | undefined {
    const store = this.store;
    const cached = store.compiled.get(schema);
    if (cached) return cached;
    try {
      const validate = this.compileResolvingKinds(() =>
        this.store.ajv.compile(schemaWithTagsAsText(this.withFragments(schema)) as object),
      );
      // A schema recursing in place never finishes validating; its declaration
      // is refused (`SCHEMA_IN_PLACE_CYCLE`), and nothing is validated against it.
      store.cycles ??= new InPlaceCycleGuard((id) => this.schemaForId(id));
      if (store.cycles.holds(schema)) return undefined;
      this.store.compiled.set(schema, validate);
      return validate;
    } catch (err) {
      this.refuseWithheld(missingSchemaOf(err));
      return undefined;
    }
  }

  /** Returns the AJV compile error for `schema`, or `undefined` when it compiles.
   *  Compiles on this registry's instance, which has every loaded module schema
   *  plus the manifest root registered, so local `#/$defs`, `telo://manifest`,
   *  and cross-module `$ref`s all resolve. Used to fail loud on a definition
   *  schema that AJV cannot compile — otherwise `validateAgainstSchema` /
   *  `validateWithRefs` would swallow the failure and silently skip every
   *  resource of that kind. */
  schemaCompileError(schema: Record<string, any>): string | undefined {
    try {
      this.compileResolvingKinds(() => this.ajv.compile(schemaWithTagsAsText(this.withFragments(schema)) as object));
      return undefined;
    } catch (err) {
      this.refuseWithheld(missingSchemaOf(err));
      return err instanceof Error ? err.message : String(err);
    }
  }

  /**
   * A compiler over this registry's registrations with each id of `standIns`
   * held by its stand-in document instead — what a schema compiles to with
   * every named shape it references read as a document that always compiles.
   * It answers the compile error of a schema, `undefined` when it compiles;
   * given `as`, the schema is compiled under that id in place of its stand-in,
   * so its own errors name it as a registered shape's do. The compiler answers
   * while `body` runs, on a blank instance handed back when it returns.
   */
  withStandInCompiler<T>(
    standIns: ReadonlyMap<string, Record<string, any>>,
    body: (compile: (schema: Record<string, any>, as?: string) => string | undefined) => T,
  ): T {
    const ajv = takeBlankAjv("stand-in", () => createAjv("analysis"));
    let open = true;
    try {
      return body(this.standInCompile(ajv, standIns, () => open));
    } finally {
      open = false;
      returnBlankAjv(ajv);
    }
  }

  private standInCompile(
    ajv: ReturnType<typeof createAjv>,
    standIns: ReadonlyMap<string, Record<string, any>>,
    isOpen: () => boolean,
  ): (schema: Record<string, any>, as?: string) => string | undefined {
    const held = new Set<string>();
    const hold = (schema: object, id: string): void => {
      if (held.has(id)) return;
      held.add(id);
      ajv.addSchema(schema, id, undefined, false);
    };
    for (const [id, document] of standIns) hold(document, id);
    for (const { schema, id } of this.registeredSchemas) if (!standIns.has(id)) hold(schema, id);
    const standInLookup: NamedShapeLookup = (id) => standIns.get(id);
    return (schema, as) => {
      if (!isOpen()) throw new Error("internal: a stand-in compile was asked for after its instance was handed back.");
      const root = schemaWithTagsAsText(withReachedFragmentDefs(schema, standInLookup)) as Record<string, any>;
      const compiled = as === undefined ? root : { ...root, $id: as };
      if (as !== undefined && held.has(as)) ajv.removeSchema(as);
      try {
        for (;;) {
          try {
            ajv.compile(compiled);
            return undefined;
          } catch (err) {
            const missing = missingSchemaOf(err);
            // A kind's id is registered on its first lookup: then held here too.
            if (missing === undefined || held.has(missing) || !this.materializeKindSchema(missing)) throw err;
            const entry = this.registeredSchemas.find((each) => each.id === missing);
            if (!entry) throw err;
            hold(entry.schema, missing);
          }
        }
      } catch (err) {
        return err instanceof Error ? err.message : String(err);
      } finally {
        if (as !== undefined) {
          ajv.removeSchema(as);
          const standIn = standIns.get(as);
          if (standIn) ajv.addSchema(standIn, as, undefined, false);
        }
      }
    };
  }

  /**
   * Claims a kind's id in the module-scoped `telo://` space a named `Telo.Type`
   * uses, so a kind schema and a type schema are addressable the same way and a
   * `$ref` between them resolves at AJV compile time. One id space per module: a
   * kind and a named type may not share a name, which `registerNamedTypeSchema`
   * reports rather than resolving silently.
   *
   * The id addresses the kind's EFFECTIVE schema, which its parent decides, so
   * it is registered on its first lookup ({@link materializeKindSchema}) rather
   * than here, where the parent may not be registered yet.
   */
  private claimKindSchemaId(moduleName: string, typeName: string, key: string): void {
    const id = canonicalTypeSchemaId(moduleName, typeName);
    this.definitionSchemaIds.add(id);
    if (this.kindIdByKey.get(key) === id && this.pendingKindIds.has(id)) return;
    // A named type registered first keeps the id; the collision is reported.
    if (this.registeredSchemaIds.has(id)) return;
    if (this.sharedStore.ajv.getSchema(id)) {
      throw new Error(`Duplicate definition schema $id: "${id}" is already registered`);
    }
    this.kindIdByKey.set(key, id);
    this.pendingKindIds.set(id, key);
  }

  /** Registers a claimed kind id's effective schema, once it is looked up. A
   *  schema AJV refuses is left unregistered rather than aborting the pass — see
   *  {@link tryAddSchema}; the id stays claimed either way. */
  private materializeKindSchema(id: string): boolean {
    const key = this.pendingKindIds.get(id);
    if (key === undefined) return false;
    this.pendingKindIds.delete(id);
    const schema = this.effectiveKind(key)?.schema;
    const added = !!schema && this.tryAddSchema(schema, id, this.trustedKinds.has(key));
    this.materializedKindIds.set(id, added);
    if (added) this.registeredSchemaIds.add(id);
    return true;
  }

  /** Returns a registered kind id to its claim, with whether AJV held it. */
  private dematerializeKindSchema(id: string, key: string): boolean {
    const added = this.materializedKindIds.get(id);
    if (added === undefined) return false;
    this.materializedKindIds.delete(id);
    this.pendingKindIds.set(id, key);
    if (!added) return false;
    this.registeredSchemaIds.delete(id);
    const at = this.registeredSchemas.findIndex((entry) => entry.id === id);
    if (at !== -1) this.registeredSchemas.splice(at, 1);
    return true;
  }

  /** Fresh AJV instances holding every registration but no compiled validator:
   *  a compiled one embeds the schemas it referenced when it was compiled. */
  private rebuildStores(): void {
    const ajv = createAjv();
    for (const { schema, id } of this.registeredSchemas) ajv.addSchema(schema, id, undefined, false);
    this.sharedStore = { ajv, compiled: new WeakMap() };
    const layer = this.layer;
    if (layer?.store) {
      this.releaseLayerStore(layer);
      const store = this.layerStore(layer);
      for (const [id, schema] of layer.registered) {
        store.ajv.addSchema(schemaWithTagsAsText(this.withFragments(schema)) as object, id, undefined, false);
      }
    }
  }

  /** `compile` over the current store, registering each claimed kind id it
   *  misses and compiling again. */
  private compileResolvingKinds<T>(compile: () => T): T {
    for (;;) {
      try {
        return compile();
      } catch (err) {
        if (!this.materializeKindSchema(missingSchemaOf(err) ?? "")) throw err;
      }
    }
  }

  /** Resolves an `x-telo-ref` constraint to a canonical registry kind key.
   *
   *  The constraint is already canonical `<module>.<Kind>`: a registered copy
   *  holds alias-form values (`Acme.Store`, `Self.Store`, `Telo.Invocable`)
   *  resolved in the declaring module's scope (`registeredDefinitionCopy`), so
   *  no module context is needed here.
   *
   *  The legacy `<namespace>/<module>#<Kind>` form still resolves through the
   *  identity table for module versions published before the alias form existed:
   *
   *    "telo#Invocable"         → "Telo.Invocable"
   *    "std/acme#Server"        → "acme.Server"
   *
   *  Returns undefined when a legacy string is malformed or its identity was
   *  never registered. */
  resolveRef(xTeloRef: string): string | undefined {
    const hash = xTeloRef.indexOf("#");
    if (hash === -1) return xTeloRef;
    if (hash === xTeloRef.length - 1) return undefined;
    const moduleName = this.identityMap.get(xTeloRef.slice(0, hash));
    if (!moduleName) return undefined;
    return `${moduleName}.${xTeloRef.slice(hash + 1)}`;
  }

  resolve(kind: string): ResourceDefinition | undefined {
    return this.defs.get(kind);
  }

  /**
   * What the registered kind means along `extends` — the one answer every
   * reader interpreting an instance, or treating the kind as a slot or a
   * target, reads. A reader judging the declaration itself reads the
   * definition as written.
   *
   * Resolved through this registry's own definitions, whose `extends` names the
   * canonical kind. Lazy, so a child registered before its parent sees the
   * inherited half once both are present; the same object until a registration.
   */
  effectiveKind(kind: string): EffectiveKind | undefined {
    const cached = this.effectiveKinds.get(kind);
    if (cached) return cached;
    const def = this.defs.get(kind);
    if (!def) return undefined;
    const resolve: DefResolver = (k) => this.defs.get(k);
    const declaresSchema = authorSchemaChain(def, resolve).some((d) => d.schema !== undefined);
    const schema = declaresSchema ? effectiveAuthorSchema(def, resolve) : undefined;
    const effective: EffectiveKind = {
      // Frozen as the kind's own schema is.
      schema: schema && frozenSchemaCopy(schema),
      status: effectiveStatusSchema(def, resolve),
      throws: effectiveThrows(def, resolve),
      publishedOwnFields: publishedOwnFields(def, resolve),
      displayMessages: declaredDisplayMessageEntries(def, resolve),
      capability: inheritedCapability(def, resolve),
      projectionDeclarer: kindProjectionDeclarer(def, (k) => this.defs.get(k)),
    };
    this.effectiveKinds.set(kind, effective);
    return effective;
  }

  /** {@link effectiveKind} for a definition, by the kind it is registered
   *  under. Undefined for one this registry does not hold. */
  effectiveKindOf(definition: ResourceDefinition | undefined): EffectiveKind | undefined {
    if (!definition) return undefined;
    const { name, module: mod } = definition.metadata;
    return this.effectiveKind(mod ? `${mod}.${name}` : name);
  }

  /** The kind's effective author schema ({@link EffectiveKind.schema}). */
  effectiveSchema(kind: string): Record<string, unknown> | undefined {
    return this.effectiveKind(kind)?.schema;
  }

  /** The effective author schema of a definition, by the kind it is registered
   *  under; for one this registry does not hold (a synthesized kind), its own. */
  effectiveSchemaOf(definition: ResourceDefinition | undefined): Record<string, unknown> | undefined {
    if (!definition) return undefined;
    const effective = this.effectiveKindOf(definition);
    return effective ? effective.schema : (definition.schema as Record<string, unknown> | undefined);
  }

  /** The registry key a resource's kind resolves to — the kind as written
   *  first, then through `scope` (the declaring module's alias table). */
  private kindKeyOf(kind: string, scope: KindResolver | undefined): string | undefined {
    if (this.defs.has(kind)) return kind;
    const resolved = scope?.resolveKind(kind);
    return resolved && this.defs.has(resolved) ? resolved : undefined;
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
    const key = this.kindKeyOf(String(resource.kind), moduleScope);
    if (!key) return undefined;
    const def = this.defs.get(key)!;
    const ownerScope = aliases ? moduleAliasScope(def.metadata, aliases, aliasesByModule) : undefined;
    let reaches = this.kindReaches;
    if (configured) {
      reaches = this.configuredReaches.get(configured) ?? new Map();
      this.configuredReaches.set(configured, reaches);
    }
    let byScope = reaches.get(key);
    if (!byScope) reaches.set(key, (byScope = new WeakMap()));
    const cached = byScope.get(ownerScope ?? CANONICAL_SCOPE);
    if (cached) return cached;

    const schema = (this.effectiveSchema(key) ?? {}) as Record<string, any>;
    const scopes = new WeakMap<object, KindResolver | undefined>([[schema, ownerScope]]);
    // The module each document was declared in — what `telo://Self/<Type>`
    // written there names.
    const modules = new WeakMap<object, string | undefined>([
      [schema, (def.metadata as { module?: string }).module],
    ]);
    const shapes: ShapeResolver = (ref, document) => {
      const id = shapeId(ref, modules.get(document), scopes.get(document));
      const shape = id === undefined ? undefined : (configured?.(id) ?? this.namedShapeFor(id));
      // A reach decided over varying shapes reads each through its classes:
      // a copy of one asked for here is a read the counter names.
      if (id !== undefined && !configured && this.decided?.varying.classesOf(id)) varyingCopyRead?.(id);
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

  /**
   * Every concrete reference, step, scope and schema-from site of `data` (the
   * resource itself by default), schema-from slots expanded — the one
   * enumeration Phase-5 injection, scope creation and every analyzer pass read.
   * Empty when the kind resolves to no definition.
   *
   * Memoized per resource object and reach. A cached list stands while every site still
   * holds the value it was enumerated over: the passes that rewrite a manifest
   * (inline extraction, `!ref` resolution, Phase-5 substitution, scope handles)
   * each replace the value at a site, which is what invalidates it.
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
      const sites = this.conditionedReferenceSites(resource, decided.varying, aliases, aliasesByModule, data);
      const decide = decided.decide;
      if (!decide) return sites;
      return decidedReachSites(sites, (site, condition) => decide(condition, site, resource));
    }
    const reach = this.reachOf(resource, aliases, aliasesByModule, configured);
    if (!reach) return [];
    let byReach = this.resourceSites.get(resource);
    const cached = byReach?.get(reach);
    if (
      cached &&
      cached.data === data &&
      cached.sites.every(
        (site) =>
          site.holder === undefined ||
          (site.holder as Record<string | number, unknown>)[site.key!] === site.data,
      )
    ) {
      return cached.sites;
    }
    const sites = reachSites(reach.schema, data, reach.schemaFrom, true, reach.shapes);
    if (!byReach) this.resourceSites.set(resource, (byReach = new Map()));
    byReach.set(reach, { reach, data, sites });
    return sites;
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
    const reach = this.reachOf(resource, aliases, aliasesByModule);
    if (!reach) return [];
    let byVarying = this.conditionedSites.get(resource);
    if (!byVarying) this.conditionedSites.set(resource, (byVarying = new Map()));
    const cached = byVarying.get(varying);
    if (
      cached &&
      cached.reach === reach &&
      cached.data === data &&
      cached.sites.every(
        (site) => site.holder === undefined || (site.holder as Record<string | number, unknown>)[site.key!] === site.data,
      )
    ) {
      return cached.sites as ConditionedReachSite<C>[];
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
    const sites = conditionedReachSites(reach.schema, data, classed, reach.schemaFrom, true, reach.shapes);
    byVarying.set(varying, { reach, data, sites });
    return sites;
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
      if (!classes) return this.namedShapeFor(id);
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
      if (!classes) return this.namedShapeFor(id);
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
    const isAbsolute = schemaFrom.startsWith("/");
    const expr = isAbsolute ? schemaFrom.slice(1) : schemaFrom;
    const slashIdx = expr.indexOf("/");
    if (slashIdx === -1) return undefined;
    const anchorName = expr.slice(0, slashIdx);
    const jsonPointer = "/" + expr.slice(slashIdx + 1);

    if (!anchorName.includes(".")) return undefined;

    const targetKind = ownerScope ? ownerScope.resolveKind(anchorName) : anchorName;
    if (!targetKind) return undefined;
    const targetDef = this.resolve(targetKind);
    const document = this.effectiveSchemaOf(targetDef) as Record<string, any> | undefined;
    if (!targetDef || !document) return undefined;
    const subSchema = navigateJsonPointer(document, jsonPointer);
    if (!subSchema || typeof subSchema !== "object") return undefined;
    return { node: subSchema as Record<string, any>, document, definition: targetDef };
  }

  /** The kinds a definition is accepted as DIRECTLY — the same two edges
   *  `register` feeds into `extendedBy`, read the other way: the role its
   *  `capability:` names and the kind its `extends:` names. A consumer walking
   *  these by hand would be a second reading of what an edge IS, and the
   *  downward index and the upward walk have to agree about that forever. */
  parentsOf(kind: string): string[] {
    const def = this.defs.get(kind);
    if (!def) return [];
    const role =
      typeof def.capability === "string" && def.capability !== kind && isCapabilityRole(def.capability)
        ? def.capability
        : undefined;
    return [role, def.extends].filter(
      (parent): parent is string => typeof parent === "string" && parent.length > 0,
    );
  }

  /** Whether every kind this one descends from is registered.
   *
   *  When it is, what the kind implements is FULLY KNOWN: a target it does not
   *  reach is one it genuinely does not implement, so a mismatch is a verdict.
   *  When a hop is missing — an unimported abstract, an alias the declaring file
   *  could not resolve — a mismatch cannot be told from a missing dependency,
   *  which is the partial context every reference check stays lenient in. */
  ancestryResolved(kind: string): boolean {
    const queue = [kind];
    const seen = new Set<string>();
    while (queue.length > 0) {
      const current = queue.shift()!;
      if (seen.has(current)) continue;
      seen.add(current);
      if (!this.defs.has(current)) return false;
      queue.push(...this.parentsOf(current));
    }
    return true;
  }

  /** Returns all definitions that transitively extend the given abstract kind,
   *  or play the role it names, to any depth (equivalent to instanceof in OOP).
   *  Definitions are included regardless of registration order. */
  getByExtends(abstractKind: string): ResourceDefinition[] {
    const result: ResourceDefinition[] = [];
    const queue = [abstractKind];
    const seen = new Set<string>(queue);
    while (queue.length > 0) {
      const parent = queue.shift()!;
      const children = this.extendedBy.get(parent);
      if (!children) continue;
      for (const child of children) {
        // A kind reached by two paths (its parent and the role it plays) is one kind.
        if (seen.has(child)) continue;
        seen.add(child);
        const def = this.defs.get(child);
        if (def) result.push(def);
        queue.push(child);
      }
    }
    return result;
  }

  kinds(): string[] {
    return Array.from(this.defs.keys());
  }
}

/** The key a definition is registered under: `<module>.<name>`, or its name. */
function registryKeyOf(definition: ResourceDefinition): string {
  const { name, module: mod } = definition.metadata;
  return mod ? `${mod}.${name}` : (name as string);
}

/** An instance a key's door judges on, which answers the carves it issues. */
function carvingAjv(): ReturnType<typeof createAjv> {
  const ajv = createAjv();
  registerSchemaCarveKeyword(ajv);
  return ajv;
}

function verboseCarvingAjv(): ReturnType<typeof createAjv> {
  const ajv = createAjv("analysis-verbose");
  registerSchemaCarveKeyword(ajv);
  return ajv;
}

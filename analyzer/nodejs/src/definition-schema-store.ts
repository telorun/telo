/**
 * Schema store: the AJV instances, named shapes and their layer, registration of
 * kind and type schemas, validation and compile.
 * `DefinitionRegistry` delegates to it.
 */
import type { NamedShapeLookup } from "./eval-paths.js";
import { InPlaceCycleGuard } from "./schema-in-place-cycle.js";
import { countValidatorCompile, dropAfterJudgement, keepsValidator } from "./validator-cache.js";
import { schemaWithTagsAsText } from "./schema-tag-text.js";
import { canonicalTypeSchemaId, opaqueSchemaView, parseCanonicalTypeSchemaId, parseTeloTypeRef } from "@telorun/sdk";
import { type KindResolver } from "./module-alias-scope.js";
import { schemaAtPointer } from "./schema-at-pointer.js";
import {
  compileErrorText,
  createAjv,
  finishedValidation,
  isValidationOverflow,
  returnBlankAjv,
  takeBlankAjv,
  withinValueDepth,
  type SchemaValidationOutcome,
} from "./schema-validation.js";
import { SchemaNodeValidator } from "./schema-node-validator.js";
import { judgeSchemaFindings, type UnionPlan } from "./schema-findings-judge.js";
import type { StandIns } from "./stand-in-findings.js";
import { explainFormatErrors, formatSingleError, schemaIssues, withEnumValues, type AjvErrorLike } from "./schema-error-report.js";
import { withReachedFragmentDefs } from "./pointer-base-fragments.js";
import { carveReadingSchema, carveSummaryAt, currentCarveContext, isRecordingCarveFocus, observeCarveJudgement, registerSchemaCarveKeyword, withCarveOffset } from "./schema-carve.js";
import type { OwnValuePositions } from "./value-depth.js";
import type { DefinitionAncestry } from "./definition-ancestry.js";
import type { DefinitionKindMap } from "./definition-kind-map.js";
import type { SharedValidators } from "./shared-validators.js";
import { reportVaryingShapeCopyRead } from "./definition-reference-reach.js";
import { assertValidationAllowed } from "./reader-extent.js";
/** What `ajv.compile` hands back: a predicate carrying its own `errors`. */
type CompiledValidator = ((data: unknown) => boolean) & { errors?: any[] | null };

/** The schema a failed compile could not resolve a reference to — AJV's
 *  missing-reference error names it. */
function missingSchemaOf(err: unknown): string | undefined {
  const missing = (err as { missingSchema?: unknown } | null)?.missingSchema;
  return typeof missing === "string" && missing.length > 0 ? missing : undefined;
}

/** The canonical id of the named shape a non-local `$ref` names: the id itself
 *  once canonical, and the authored `telo://<authority>/<Type>` resolved in the
 *  module that wrote it. Undefined for anything else. */
export function shapeId(
  ref: string,
  module: string | undefined,
  scope: KindResolver | undefined,
): string | undefined {
  if (parseCanonicalTypeSchemaId(ref)) return ref;
  const authored = parseTeloTypeRef(ref);
  if (!authored) return undefined;
  const owner = authored.authority === "Self" ? module : scope?.declaringModule?.(authored.authority, authored.typeName);
  return owner === undefined ? undefined : canonicalTypeSchemaId(owner, authored.typeName);
}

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
/** What changed what a reference reach is built from. */
export type ShapeChange =
  | { readonly kind: "shared" }
  | { readonly kind: "layer" }
  | { readonly kind: "switched"; readonly from: object; readonly to: object };

/** A layer kept closed for its next opening: what it held once prepared, and
 *  how many shared registrations its store holds. */
interface KeptLayer {
  readonly layer: ShapeLayer;
  readonly registered: number;
  readonly shapes: number;
  readonly sharedRegistrations: number;
  readonly generation: number;
}

interface ShapeLayer {
  /** Whether a shape belongs to the shared registry. */
  readonly shared: (id: string) => boolean;
  /** Every shape the run announced or registered, by id. */
  readonly shapes: Map<string, Record<string, any>>;
  /** Every shape the run registered, by id. */
  readonly registered: Map<string, Record<string, any>>;
  /** The registered shapes its instance takes only once a compile or a read
   *  reaches them, each by its prepared document: a key registers every shape
   *  some configuration varies and reaches a few. */
  readonly pending: Map<string, object>;
  /** Its own instance, the shared registrations and its own — made with the
   *  first shape it registers, or when it opens for an analysis that withholds
   *  shapes. */
  store?: SchemaStore;
}

export class DefinitionSchemaStore {
  /** Per-instance AJV for cross-module $ref resolution. Isolated so each registry
   *  (and thus each AnalysisContext) has its own schema store — no stale schemas
   *  across analyze() calls and no unbounded growth across the process lifetime. */
  private sharedStore: SchemaStore = { ajv: createAjv(), compiled: new WeakMap() };
  /** How many validators the shared store keeps — one per registry-held
   *  schema compiled, until a registration replacing a kind rebuilds it. */
  private keptValidators = 0;
  /** The run's named-shape layer, while one is open. */
  private layer: ShapeLayer | undefined;
  /** Layers kept between openings, by the token they were opened with: each
   *  holding the same registrations at every opening. */
  private readonly keptLayers = new WeakMap<object, KeptLayer>();
  /** Bumped whenever the stores are rebuilt: a kept layer's store from before
   *  is stale. */
  private storeGeneration = 0;
  /** How the unions of a value judged in parts are decided, while a judgement
   *  of one is open. */
  private unionPlan: UnionPlan | undefined;
  /** The named shapes some configuration varies: never shared, so read outside
   *  a run they are refused rather than answered from some configuration. */
  private readonly withheld = new Set<string>();
  private readonly registeredSchemaIds = new Set<string>();
  /** The documents of shapes reaching no fragment, as a layer registers them. */
  private readonly preparedShapes = new WeakMap<object, object>();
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
  /** Each named `Telo.Type`'s schema as its resource holds it, by canonical id —
   *  the document the reference reach walks where a kind's schema `$ref`s it. */
  private readonly namedShapes = new Map<string, Record<string, any>>();

  /** `onShapesChanged` runs when what a reference reach is built from changes:
   *  `shared` for the shared registry, `layer` for the open layer alone, and
   *  `switched` for a layer opened or closed — `from` and `to` the layers, or
   *  the store itself outside every layer. */
  constructor(
    private readonly kinds: DefinitionKindMap,
    private readonly ancestry: DefinitionAncestry,
    private readonly onShapesChanged: (change: ShapeChange) => void,
    /** The validators this registry shares with others of its run. */
    private readonly shared?: SharedValidators,
  ) {
    // A kind whose schema root names a shared named shape reads it in place.
    ancestry.readShapesFrom((id) =>
      this.registeredSchemaIds.has(id) && !this.kinds.definitionSchemaIds.has(id) ? this.namedShapes.get(id) : undefined,
    );
  }

  /** Whether a named type or a kind schema is registered under `id`. */
  isRegisteredSchemaId(id: string): boolean {
    return this.registeredSchemaIds.has(id);
  }

  /** Whether the shared AJV instance holds a schema under `id`. */
  isSharedSchemaHeld(id: string): boolean {
    return this.heldSchema(this.sharedStore.ajv, id) !== undefined;
  }

  /** Returns the kind ids of `keys` to their claims, rebuilding the stores when a
   *  registered one was replaced. */
  releaseKindSchemas(keys: readonly string[]): void {
    let replaced = false;
    for (const affected of keys) {
      const id = this.kinds.kindIdByKey.get(affected);
      if (id !== undefined && this.dematerializeKindSchema(id, affected)) replaced = true;
    }
    if (replaced) this.rebuildStores();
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
    if (this.kinds.definitionSchemaIds.has(id)) return false;
    const layer = this.layer;
    if (layer && !layer.shared(id)) {
      if (layer.registered.has(id)) return true;
      const store = this.layerStore(layer);
      // A shape's document is prepared and meta-validated once: the layers a
      // run opens register the same documents again, and its instance takes
      // one only once it is reached. One reaching fragments is prepared each
      // time, since what they hold can differ.
      if (store.ajv.schemas[id] !== undefined || store.ajv.refs[id] !== undefined) return true;
      let authored = this.preparedShapes.get(schema);
      if (authored) {
        layer.registered.set(id, schema);
        layer.shapes.set(id, schema);
        layer.pending.set(id, authored);
        this.onShapesChanged({ kind: "layer" });
        return true;
      }
      shapePreparationObserver?.();
      const withFragments = this.withFragments(schema);
      authored = schemaWithTagsAsText(withFragments) as object;
      if (withFragments === schema) this.preparedShapes.set(schema, authored);
      // A refused schema stands as the placeholder, as `tryAddSchema` registers it.
      layerRegistrationObserver?.(1);
      const registered = addSchemaOrPlaceholder(store.ajv, authored, id, true);
      if (!registered) return true;
      if (registered !== authored) this.preparedShapes.delete(schema);
      const held = registered === authored ? schema : registered;
      store.nodes?.ajv.addSchema(registered, id, undefined, false);
      layer.registered.set(id, held);
      layer.shapes.set(id, held);
      this.onShapesChanged({ kind: "layer" });
      return true;
    }
    if (this.registeredSchemaIds.has(id) || this.isSharedSchemaHeld(id)) return true;
    const held = this.tryAddSchema(schema, id);
    if (!held) return true;
    this.registeredSchemaIds.add(id);
    // The registered document supersedes the one announced before the passes
    // that resolve what it holds.
    this.namedShapes.set(id, held);
    // A kind whose schema root names it now reads it in place.
    const reading = this.ancestry.kindsReadingShape(id);
    if (reading.length > 0) {
      this.ancestry.clearDerivedAnswers();
      this.releaseKindSchemas(reading);
    }
    this.onShapesChanged({ kind: "shared" });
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
    this.refuseWithheld(id);
    const schema = this.namedShapeFor(id) ?? this.schemaForId(id);
    return schema ? { schema, module: parseCanonicalTypeSchemaId(id)!.moduleName } : undefined;
  }

  /** Whether a kind's schema claims `id`, so a named type of that id is a collision. */
  claimsSchemaId(id: string): boolean {
    return this.kinds.definitionSchemaIds.has(id);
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
    if (this.kinds.definitionSchemaIds.has(id) || this.registeredSchemaIds.has(id)) return;
    const layer = this.layer;
    if (layer && !layer.shared(id)) {
      if (layer.registered.has(id)) return;
      layer.shapes.set(id, schema);
      this.onShapesChanged({ kind: "layer" });
    } else {
      this.namedShapes.set(id, schema);
      this.onShapesChanged({ kind: "shared" });
    }
  }

  /** `schema` carrying the hoisted fragments of every named shape it reaches,
   *  announced or registered, which a pointer `$ref` based in it needs. */
  private withFragments(schema: Record<string, any>): Record<string, any> {
    return withReachedFragmentDefs(schema, (id) => this.namedShapeFor(id));
  }

  /** The announced or registered shape at `id`: the open layer's first. */
  namedShapeFor(id: string): Record<string, any> | undefined {
    return this.layer?.shapes.get(id) ?? this.answered(id, this.namedShapes.get(id));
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
    this.layer = { shared, shapes: new Map(), registered: new Map(), pending: new Map() };
    // Compiled only on the layer's own instance from the start, so nothing the
    // run compiles stays in the shared one.
    if (this.withheld.size > 0) this.layerStore(this.layer);
    this.onShapesChanged({ kind: "switched", from: this, to: this.layer });
  }

  /**
   * `body` with the layer `token` names open: on its first opening a new layer
   * `prepare` registers into; on every later one the same layer, as `prepare`
   * left it, with what the shared registry took since. A layer the body adds
   * to, or one opened across a rebuild of the stores, is dropped on closing
   * like any other; the rest is kept, with what it compiled, for the next.
   * For a layer whose registrations are the same at every opening.
   */
  withKeptShapeLayer<T>(token: object, shared: (id: string) => boolean, prepare: () => void, body: () => T): T {
    if (this.layer) throw new Error("internal: a named-shape layer is already open.");
    const kept = this.keptLayers.get(token);
    this.keptLayers.delete(token);
    let layer: ShapeLayer;
    let sizes: { registered: number; shapes: number };
    if (kept && kept.generation === this.storeGeneration) {
      layer = kept.layer;
      this.layer = layer;
      const store = layer.store;
      for (const { schema, id } of store ? this.registeredSchemas.slice(kept.sharedRegistrations) : []) {
        store!.ajv.addSchema(schema, id, undefined, false);
        store!.nodes?.ajv.addSchema(schema, id, undefined, false);
      }
      sizes = { registered: kept.registered, shapes: kept.shapes };
      this.onShapesChanged({ kind: "switched", from: this, to: layer });
    } else {
      if (kept) this.releaseLayerStore(kept.layer);
      this.openShapeLayer(shared);
      layer = this.layer!;
      keptLayerPreparationObserver?.();
      try {
        prepare();
      } catch (err) {
        this.closeShapeLayer();
        throw err;
      }
      sizes = { registered: layer.registered.size, shapes: layer.shapes.size };
    }
    const generation = this.storeGeneration;
    try {
      return body();
    } finally {
      this.layer = undefined;
      if (generation === this.storeGeneration && layer.registered.size === sizes.registered && layer.shapes.size === sizes.shapes) {
        this.keptLayers.set(token, {
          layer,
          ...sizes,
          sharedRegistrations: this.registeredSchemas.length,
          generation,
        });
      } else this.releaseLayerStore(layer);
      this.onShapesChanged({ kind: "switched", from: layer, to: this });
    }
  }

  /** Closes the open layer, dropping it and everything it holds. */
  closeShapeLayer(): void {
    const layer = this.layer;
    if (!layer) throw new Error("internal: no named-shape layer is open.");
    this.layer = undefined;
    this.releaseLayerStore(layer);
    this.onShapesChanged({ kind: "switched", from: layer, to: this });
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
   *  error rather than an answer, and one announced alone is forgotten. */
  withholdShapes(ids: Iterable<string>): void {
    for (const id of ids) {
      this.withheld.add(id);
      if (!this.registeredSchemaIds.has(id)) this.namedShapes.delete(id);
    }
    this.onShapesChanged({ kind: "shared" });
  }

  releaseWithheldShapes(): void {
    this.withheld.clear();
    this.onShapesChanged({ kind: "shared" });
  }

  /** The ids of the named shapes the shared registry holds. */
  sharedNamedShapeIds(): ReadonlySet<string> {
    return new Set([...this.registeredSchemaIds].filter((id) => !this.kinds.definitionSchemaIds.has(id)));
  }

  /** The open layer's instance: every shared registration, then its own. */
  private layerStore(layer: ShapeLayer): SchemaStore {
    if (!layer.store) {
      // A key's door judges on the layer, so the carves it issues answer there.
      const ajv = takeBlankAjv("layer", carvingAjv);
      layerRegistrationObserver?.(this.registeredSchemas.length);
      for (const { schema, id } of this.registeredSchemas) ajv.addSchema(schema, id, undefined, false);
      layer.store = { ajv, compiled: new WeakMap() };
    }
    return layer.store;
  }

  /** Whether `id` is a shape some configuration varies, while one is withheld. */
  isWithheldShape(id: string): boolean {
    return this.withheld.has(id);
  }

  /** The open named-shape layer, by identity: a reading cached while it is
   *  open answers within it alone. */
  get shapeLayerIdentity(): object | undefined {
    return this.layer;
  }

  /** `found`, the content a read of `id` gave: for a shape some
   *  configuration varies, a copy no key's layer answers with — read inside a
   *  layer holding none of its own, or outside every layer — a read the
   *  counter names. */
  private answered<T>(id: string, found: T): T {
    if (found !== undefined && this.withheld.has(id) && !this.layer?.registered.has(id) && !this.layer?.shapes.has(id)) {
      reportVaryingShapeCopyRead(id);
    }
    return found;
  }

  /** A read outside every shape layer of a shape some configuration varies. */
  private refuseWithheld(id: string | undefined): void {
    if (id === undefined || this.layer || !this.withheld.has(id)) return;
    throw new Error(
      `internal: the named shape '${id}' varies between configurations and was read outside every shape layer — only a key's environment answers it.`,
    );
  }

  /**
   * Register a schema, surviving one AJV refuses.
   *
   * `addSchema` META-VALIDATES and THROWS, and a throw here escapes the whole
   * analyze pass: one author schema with `minimum: "3"` in it aborted the run
   * with AJV's own unanchored text and took every other diagnostic in the file
   * down with it — including the anchored one that says exactly which keyword is
   * wrong. A refused entry resolves to a schema accepting anything — the error
   * type a compiler recovers with — so nothing ever compiles the refused schema,
   * and a value reaching it through a reference is still judged everywhere else.
   *
   * Answers the document now registered under `id` (the authored `schema`, or
   * the placeholder), or `undefined` when `id` was already held and is left as it
   * was.
   *
   * Nothing is swallowed: an unregisterable schema is invalid, and the two
   * checks that report it both run afterwards and both anchor on the offending
   * line — `SCHEMA_VIOLATION` from the `KindSchema` / `JsonSchema7` fragment the
   * slot points at, and `SCHEMA_COMPILE_ERROR` from {@link schemaCompileError},
   * which wraps `compile` for this same reason.
   */
  private tryAddSchema(schema: Record<string, any>, id: string, trusted = false): Record<string, any> | undefined {
    const authored = schemaWithTagsAsText(this.withFragments(schema)) as object;
    // `trusted` skips meta-validation; only for the built-ins, whose validity
    // their own test asserts.
    const registered = addSchemaOrPlaceholder(this.sharedStore.ajv, authored, id, !trusted);
    if (!registered) return undefined;
    this.registeredSchemas.push({ schema: registered, id });
    this.sharedStore.nodes?.ajv.addSchema(registered, id, undefined, false);
    const layered = this.layer?.store;
    layered?.ajv.addSchema(registered, id, undefined, false);
    layered?.nodes?.ajv.addSchema(registered, id, undefined, false);
    return registered === authored ? schema : registered;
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
          // A shape not yet reached is adopted through `resolveReference`.
          if (this.layer!.pending.has(id)) continue;
          ajv.addSchema(schemaWithTagsAsText(this.withFragments(schema)) as object, id, undefined, false);
        }
      }
      const validator = new SchemaNodeValidator(ajv, {
        canonical: (schema) => schemaWithTagsAsText(schema) as object,
        // `tryAddSchema` mirrors only what registered; a schema `this.ajv`
        // resolves otherwise (one held though its registration was refused, an
        // `$id` a compiled schema carried) is read off it.
        resolveReference: (id) => this.schemaForId(id),
        run: (check, value) => check(opaqueSchemaView(value)),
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
      this.registeredSchemaIds.has(id) || !!this.layer?.registered.has(id) || this.heldSchema(this.ajv, id) !== undefined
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
    // A registered shape the layer's instance has not taken yet is read as the
    // document it will take.
    const pending = this.layer?.pending.get(id);
    if (pending) return this.answered(id, pending as Record<string, any>);
    let entry = this.ajv.schemas[id] ?? this.ajv.refs[id];
    while (typeof entry === "string") entry = this.ajv.schemas[entry] ?? this.ajv.refs[entry];
    const schema = entry ? entry.schema : this.heldSchema(this.ajv, id);
    return this.answered(id, schema && typeof schema === "object" ? (schema as Record<string, any>) : undefined);
  }

  /** The schema `ajv` holds under `id`, which it compiles on the way: one whose
   *  references recurse without end is its declaration's finding, so it is
   *  answered where it is held and names nothing where it is not. */
  private heldSchema(ajv: ReturnType<typeof createAjv>, id: string): unknown {
    try {
      return ajv.getSchema(id)?.schema;
    } catch (err) {
      if (!isValidationOverflow(err)) throw err;
      const entry = ajv.schemas[id] ?? ajv.refs[id];
      return typeof entry === "object" ? entry.schema : undefined;
    }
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
    assertValidationAllowed("a value validated through the registry");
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
    assertValidationAllowed("a value validated through the registry");
    // A carve focus being recorded reads the judgement of a valid value too.
    const judged = this.judgedValidation(data, schema, standIns, true, ownValues);
    return judged.finished ? finishedValidation(schemaIssues(judged.issues, data)) : judged;
  }

  /** `data`, its instance values opaque, validated against `schema` and every finding judged — none for a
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
      const valid = validate(opaqueSchemaView(data));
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
      // Kept only for a frozen schema this registry holds: a schema a judged
      // document carries is compiled for that judgement alone.
      const kept = keepsValidator(schema);
      let validate = kept ? this.sharedValidator(schema) : undefined;
      if (!validate) {
        let compiledSchema: object | undefined;
        validate = this.compileResolvingKinds<CompiledValidator>(() => {
          compiledSchema = schemaWithTagsAsText(this.withFragments(schema)) as object;
          return this.store.ajv.compile(compiledSchema);
        });
        countValidatorCompile();
        if (!kept) {
          const on = this.store.ajv;
          const held = compiledSchema!;
          dropAfterJudgement(() => on.removeSchema(held));
        }
      }
      // A schema recursing in place never finishes validating; its declaration
      // is refused (`SCHEMA_IN_PLACE_CYCLE`), and nothing is validated against it.
      store.cycles ??= new InPlaceCycleGuard((id) => this.schemaForId(id));
      if (store.cycles.holds(schema)) return undefined;
      if (kept) {
        this.store.compiled.set(schema, validate);
        if (store === this.sharedStore) this.keptValidators++;
      }
      return validate;
    } catch (err) {
      this.refuseWithheld(missingSchemaOf(err));
      return undefined;
    }
  }

  /** The validator of `schema` the registries of this run share, its
   *  references resolved as the current store resolves them; undefined when
   *  none is shared for it. */
  private sharedValidator(schema: Record<string, any>): CompiledValidator | undefined {
    if (!this.shared) return undefined;
    const document = schemaWithTagsAsText(this.withFragments(schema)) as object;
    const validate = this.shared.validatorFor(document, (id) => {
      this.materializeKindSchema(id);
      this.materializeLayerShape(id);
      const { schemas, refs } = this.ajv;
      let entry = schemas[id] ?? refs[id];
      while (typeof entry === "string") entry = schemas[entry] ?? refs[entry];
      return typeof entry?.schema === "object" ? entry.schema : undefined;
    });
    // `schemaForId` reads a reference naming no document (`#/…`) off the schema
    // last compiled here, so this one is held as `compile` holds it.
    if (validate) this.ajv._addSchema(document, undefined, undefined, false);
    return validate;
  }

  /** Whether a value is validated against `schema`: one that does not compile, or
   *  recurses in place, is its declaration's finding and judges nothing. */
  validatesAgainst(schema: Record<string, any>): boolean {
    assertValidationAllowed("a schema compiled through the registry");
    return this.compiledFor(schema) !== undefined;
  }

  /** How many compiled validators this store keeps. */
  keptValidatorCount(): number {
    return this.keptValidators;
  }

  /** Returns the AJV compile error for `schema`, or `undefined` when it compiles.
   *  Compiles on this registry's instance, which has every loaded module schema
   *  plus the manifest root registered, so local `#/$defs`, `telo://manifest`,
   *  and cross-module `$ref`s all resolve. Used to fail loud on a definition
   *  schema that AJV cannot compile — otherwise `validateAgainstSchema` /
   *  `validateWithRefs` would swallow the failure and silently skip every
   *  resource of that kind. */
  schemaCompileError(schema: Record<string, any>): string | undefined {
    assertValidationAllowed("a schema compiled through the registry");
    try {
      if (this.sharedValidator(schema)) return undefined;
      this.compileResolvingKinds(() => this.ajv.compile(schemaWithTagsAsText(this.withFragments(schema)) as object));
      return undefined;
    } catch (err) {
      this.refuseWithheld(missingSchemaOf(err));
      return compileErrorText(err);
    }
  }

  /**
   * A compiler over this registry's registrations with each id of `standIns`
   * held by its stand-in document instead — what a schema compiles to with
   * every named shape it references read as a document that always compiles.
   * It answers why a schema does not compile, `undefined` when it does;
   * given `as`, the schema is compiled under that id in place of its stand-in,
   * so its own errors name it as a registered shape's do. The compiler answers
   * while `body` runs, on a blank instance handed back when it returns.
   */
  withStandInCompiler<T>(
    standIns: ReadonlyMap<string, Record<string, any>>,
    body: (compile: StandInCompile) => T,
  ): T {
    assertValidationAllowed("a stand-in compiler");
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
  ): StandInCompile {
    const held = new Map<string, object>();
    const hold = (schema: object, id: string): void => {
      if (held.has(id)) return;
      held.set(id, schema);
      ajv.addSchema(schema, id, undefined, false);
    };
    /** Holds the kind claiming `id`, registered on its first lookup. */
    const holdKind = (id: string): boolean => {
      if (held.has(id) || !this.materializeKindSchema(id)) return false;
      const entry = this.registeredSchemas.find((each) => each.id === id);
      if (entry) hold(entry.schema, id);
      return entry !== undefined;
    };
    for (const [id, document] of standIns) hold(document, id);
    for (const { schema, id } of this.registeredSchemas) if (!standIns.has(id)) hold(schema, id);
    const standInLookup: NamedShapeLookup = (id) => standIns.get(id);
    return (schema, as) => {
      if (!isOpen()) throw new Error("internal: a stand-in compile was asked for after its instance was handed back.");
      const root = schemaWithTagsAsText(withReachedFragmentDefs(schema, standInLookup)) as Record<string, any>;
      const documentAt = (id: string) => {
        holdKind(id);
        return held.get(id);
      };
      if (this.shared?.validatorFor(root, documentAt, as)) return undefined;
      const compiled = as === undefined ? root : { ...root, $id: as };
      if (as !== undefined && held.has(as)) ajv.removeSchema(as);
      try {
        for (;;) {
          try {
            ajv.compile(compiled);
            return undefined;
          } catch (err) {
            const missing = missingSchemaOf(err);
            if (missing === undefined || !holdKind(missing)) throw err;
          }
        }
      } catch (err) {
        return { text: compileErrorText(err), overflow: isValidationOverflow(err) };
      } finally {
        if (as !== undefined) {
          ajv.removeSchema(as);
          const standIn = standIns.get(as);
          if (standIn) ajv.addSchema(standIn, as, undefined, false);
        }
      }
    };
  }

  /** Registers a claimed kind id's effective schema, once it is looked up. A
   *  schema AJV refuses stands as the placeholder rather than aborting the pass —
   *  see {@link tryAddSchema}; the id stays claimed either way. */
  private materializeKindSchema(id: string): boolean {
    const key = this.kinds.pendingKindIds.get(id);
    if (key === undefined) return false;
    this.kinds.pendingKindIds.delete(id);
    const schema = this.ancestry.effectiveKind(key)?.schema;
    const added = !!schema && this.tryAddSchema(schema, id, this.kinds.trustedKinds.has(key)) !== undefined;
    this.kinds.materializedKindIds.set(id, added);
    if (added) this.registeredSchemaIds.add(id);
    return true;
  }

  /** Has the open layer's instance take a registered shape it has not taken
   *  yet, once a compile or a read reaches it. */
  private materializeLayerShape(id: string): boolean {
    const layer = this.layer;
    const authored = layer?.pending.get(id);
    if (!layer || !authored) return false;
    layer.pending.delete(id);
    layerRegistrationObserver?.(1);
    const registered = addSchemaOrPlaceholder(this.layerStore(layer).ajv, authored, id, false);
    if (registered && registered !== authored) {
      this.preparedShapes.delete(layer.registered.get(id)!);
      layer.registered.set(id, registered);
      layer.shapes.set(id, registered);
      this.onShapesChanged({ kind: "layer" });
    }
    return true;
  }

  /** Returns a registered kind id to its claim, with whether AJV held it. */
  private dematerializeKindSchema(id: string, key: string): boolean {
    const added = this.kinds.materializedKindIds.get(id);
    if (added === undefined) return false;
    this.kinds.materializedKindIds.delete(id);
    this.kinds.pendingKindIds.set(id, key);
    if (!added) return false;
    this.registeredSchemaIds.delete(id);
    const at = this.registeredSchemas.findIndex((entry) => entry.id === id);
    if (at !== -1) this.registeredSchemas.splice(at, 1);
    return true;
  }

  /** Fresh AJV instances holding every registration but no compiled validator:
   *  a compiled one embeds the schemas it referenced when it was compiled. */
  private rebuildStores(): void {
    this.storeGeneration++;
    const ajv = createAjv();
    for (const { schema, id } of this.registeredSchemas) ajv.addSchema(schema, id, undefined, false);
    this.sharedStore = { ajv, compiled: new WeakMap() };
    this.keptValidators = 0;
    const layer = this.layer;
    if (layer?.store) {
      this.releaseLayerStore(layer);
      const store = this.layerStore(layer);
      for (const [id, schema] of layer.registered) {
        if (layer.pending.has(id)) continue;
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
        const missing = missingSchemaOf(err) ?? "";
        if (!this.materializeKindSchema(missing) && !this.materializeLayerShape(missing)) throw err;
      }
    }
  }
}

/** Why a schema does not compile. */
export interface SchemaCompileFailure {
  readonly text: string;
  /** The compiler ran out of the engine's stack: the schema's references recurse, or
   *  nest past what the engine follows. */
  readonly overflow: boolean;
}

/** What {@link DefinitionSchemaStore.withStandInCompiler} hands its body. */
export type StandInCompile = (schema: Record<string, any>, as?: string) => SchemaCompileFailure | undefined;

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

let layerRegistrationObserver: ((schemas: number) => void) | undefined;

/** Observe, until the returned function is called, every schema a named-shape
 *  layer's instance takes: each shape registered into it, and the shared
 *  registrations copied into it when it is made. */
export function observeLayerRegistrations(listener: (schemas: number) => void): () => void {
  layerRegistrationObserver = listener;
  return () => {
    if (layerRegistrationObserver === listener) layerRegistrationObserver = undefined;
  };
}

let keptLayerPreparationObserver: (() => void) | undefined;

/** Observe every preparation of a layer kept between its openings — each
 *  opening it is not kept for — until the returned function is called. */
export function observeKeptLayerPreparations(listener: () => void): () => void {
  keptLayerPreparationObserver = listener;
  return () => {
    if (keptLayerPreparationObserver === listener) keptLayerPreparationObserver = undefined;
  };
}

let shapePreparationObserver: (() => void) | undefined;

/** Observe every preparation of a named shape's document a layer registers —
 *  its copy and its meta-validation — until the returned function is called. */
export function observeShapePreparations(listener: () => void): () => void {
  shapePreparationObserver = listener;
  return () => {
    if (shapePreparationObserver === listener) shapePreparationObserver = undefined;
  };
}

/**
 * Adds `schema` under `id`, or, when AJV refuses it, a schema accepting anything
 * in its place: AJV keeps a refused schema resolvable by its id, and a later read
 * of the id would compile it and throw with no place to point at. Answers the
 * document registered, or `undefined` when `id` was already held.
 */
function addSchemaOrPlaceholder(
  ajv: ReturnType<typeof createAjv>,
  schema: object,
  id: string,
  validate: boolean,
): Record<string, any> | undefined {
  if (ajv.schemas[id] !== undefined || ajv.refs[id] !== undefined) return undefined;
  try {
    ajv.addSchema(schema, id, undefined, validate);
    return schema as Record<string, any>;
  } catch {
    ajv.removeSchema(id);
    const placeholder = {};
    ajv.addSchema(placeholder, id, undefined, false);
    return placeholder;
  }
}

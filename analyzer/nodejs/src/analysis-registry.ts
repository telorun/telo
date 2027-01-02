import { RuntimeError, type ResourceDefinition, type ResourceManifest } from "@telorun/sdk";
import { listRequests } from "./declaration-requests.js";
import { AliasResolver } from "./alias-resolver.js";
import { KERNEL_BUILTINS } from "./builtins.js";
import { readCelEnvironment, type CelEnvironmentShape } from "./cel-environment-document.js";
import { isRosterEntry, rolesUnder } from "./role-roster.js";
import type { BuildModuleGraphOptions, ModuleGraphDeps } from "./module-graph.js";
import { choiceScopeOf } from "./choice-scope.js";
import type { InstanceInputsOf } from "./declaration-crossing.js";
import { ManifestAnalysis } from "./manifest-analysis.js";
import { parseCanonicalTypeSchemaId } from "@telorun/sdk";
import { isModuleKind } from "./module-kinds.js";
import { moduleIdentityOfDocument } from "./module-identity.js";
import { configuredNamedShapes, declaresNamedShape, libraryNamedShapes } from "./configured-named-shapes.js";
import { DefinitionRegistry, type EffectiveKind } from "./definition-registry.js";
import {
  derivedSlotsOf as readDerivedSlots,
  type DerivedSlot,
  type DerivedSlotContext,
} from "./derived-slots.js";
import { isInstantiableDefinition } from "./instantiable-kind.js";
import { canonicalKindName } from "./kind-spelling.js";
import { preparedInlineKinds, withTagsAsWritten } from "./prepared-document-kinds.js";
import { withSpelledAnnotationKinds } from "./resolve-schema-ref-kinds.js";
import { selfContainedSchema } from "./self-contained-schema.js";
import { computeSuggestKind, computeValidUserFacingKinds } from "./kind-suggest.js";
import { visitManifest as runVisitManifest, type ManifestVisitor } from "./manifest-visitor.js";
import {
  accessorFieldAt,
  celEvalModeAt,
  governedCelEvalSites,
  type NamedShapeLookup,
  type CelEvalMode,
  type CelEvalSites,
} from "./eval-paths.js";
import { ancestorChain, type ContractDirection, type DefResolver } from "./extends-resolution.js";
import { projectionModules, resolveContract, resolveNamedShape } from "./invocation-contract.js";
import { judgeWithoutShapes } from "./schema-validation.js";
import { judgeComparison } from "./schema-judge.js";
import type { SharedValidators } from "./shared-validators.js";
import { validationSchemaOf } from "./validation-schema.js";
import { newDeclarationMembers } from "./write-site.js";
import { refSentinelTarget } from "./ref-sentinel-target.js";
import { resolvedReference } from "./resolved-reference.js";
import { issuesOf, unfinishedOf } from "./schema-comparison.js";
import type { NamedContractShape } from "./validate-value-schema-location.js";
import { createResolveCtx, resolveThrowsUnion } from "./resolve-throws-union.js";
import { moduleAliasScope } from "./module-alias-scope.js";
import { refSlotOfEntry } from "./reference-reach.js";
import { type ReachPosition, type ReachSite } from "./reach-sites.js";
import { canonicalShapeSchema, registeredDefinitionForms, resolveSchemaTypeRefs as resolveSchemaTypeRefsIn } from "./resolve-schema-type-refs.js";
import { acceptsInline, cloneForMutation } from "./normalize-inline-resources.js";
import { declarationReferences } from "./call-graph.js";
import { frozenSchemaCopy, isFrozenSchema } from "./frozen-kind-schema.js";
import { inheritSchemaPlace, inheritSchemaPlaces } from "./schema-provenance.js";
import type { AnalysisContext } from "./types.js";
import type { LibraryDeclarations } from "./library-declarations.js";
import type { LibraryInstances, ModuleDocuments } from "./module-documents.js";
import type { LoadedGraph } from "./loaded-types.js";
import { possibleUses, readRefSlot, type RefSlot } from "./ref-slot.js";
import { propertySchemas } from "./manifest-navigation.js";
import { invokeStepBranchOf, readStepSlot } from "./step-slot.js";
import { producedOutputContract, referenceOutputRefusal } from "./validate-reference-output.js";
import { celScopeHolderOf } from "./validate-observed-state.js";

/** Where a kind's contract is read with no manifest set: no named shape resolves. */
const NO_DECLARATIONS = listRequests([]);

const TELO_BUILTIN_MODULE = "Telo";

/** One reference field declared by a resource's definition, derived purely from
 *  the schema's reference reach (independent of whether the manifest fills it).
 *  Editor hosts render these as ports / adapters on a node. */
export interface RefFieldInfo {
  /** Field-map path with `[]` / `{}` markers (e.g. `targets[]`,
   *  `routes[].handler`, `encoder`). */
  path: string;
  /** True when the path traverses at least one array. */
  isArray: boolean;
  /** Accepted `x-telo-ref` constraint strings, canonicalized (e.g. `Telo.Task`). */
  refs: string[];
  /** Distinct roles the slot may target (`Telo.Task`, `Telo.Service`,
   *  `Telo.Provider`, …) — one per resolvable constraint, a constraint reaching
   *  no role (`Telo.Executable`) expanded to the roles beneath it. The first
   *  classifies the port (a node role → edge, an ambient role → picker); the
   *  full set validates drag-to-wire endpoints. Empty when none resolve. */
  roles: string[];
}

/** @internal What a {@link AnalysisRegistry.forModule} view shares with the
 *  registry it was taken from. */
export interface AnalysisRegistryScope {
  defs: DefinitionRegistry;
  aliases: AliasResolver;
  aliasesByModule: Map<string, AliasResolver>;
  views: Map<string, AnalysisRegistry>;
  /** The last analysis's library declarations and the full documents they were
   *  indexed from, shared by every view. */
  libraries: { current?: LibraryDeclarations; documents?: readonly ModuleDocuments[] };
}

/**
 * Accumulates type and alias knowledge for a running kernel or analysis session.
 * Wraps AliasResolver and DefinitionRegistry into a single domain-level interface
 * so callers never touch the raw registries directly.
 */
/** What a whole-resource schema validation reports, as a write site reads it. */
type WriteIssues = readonly { path: string; message: string }[];

/** A kind a stored document may declare inline. */
export interface PreparedDocumentKind {
  /** As the document writes it. */
  readonly kind: string;
  /** The kinds it extends, nearest first, without its built-in role. */
  readonly extends: readonly string[];
  readonly description?: string;
  /** Its author-facing schema, beside the envelope's `kind` and `metadata`:
   *  self-contained, the kinds its annotations name written as `kind` is, each
   *  tagged value `{ __tagged, engine, source }`. */
  readonly schema: Record<string, any>;
}

export class AnalysisRegistry {
  private readonly defs: DefinitionRegistry;
  private readonly aliases: AliasResolver;
  private readonly aliasesByModule: Map<string, AliasResolver>;
  private readonly views: Map<string, AnalysisRegistry>;
  private readonly libraries: { current?: LibraryDeclarations; documents?: readonly ModuleDocuments[] };
  /** Each definition's governed eval sites, as the last analysis left the
   *  definition — read on every editor question, so walked once per analysis. */
  private governedSites = new WeakMap<ResourceDefinition, CelEvalSites | null>();
  /** The schema issues of each resource a module graph's write sites were
   *  judged with, by validation schema and resource content — kept across
   *  graph rebuilds, since a rebuild judges mostly unchanged resources. */
  private writeJudgements = new WeakMap<object, Map<string, { issues: WriteIssues | undefined }>>();

  /** Set on a {@link forConfiguration} view: the named shapes it reads. */
  private readonly configuredShapes?: NamedShapeLookup;
  /** Set on a {@link forConfiguration} view: the shapes it holds that the
   *  shared registry does not. */
  private readonly ownShapes?: NamedShapeLookup;

  constructor(scope?: AnalysisRegistryScope, configuredShapes?: NamedShapeLookup, ownShapes?: NamedShapeLookup) {
    this.configuredShapes = configuredShapes;
    this.ownShapes = ownShapes;
    this.defs = scope?.defs ?? new DefinitionRegistry();
    this.aliases = scope?.aliases ?? new AliasResolver();
    this.aliases.bindWrittenModules(this.defs.writtenModules.answer);
    this.aliasesByModule = scope?.aliasesByModule ?? new Map();
    this.views = scope?.views ?? new Map();
    this.libraries = scope?.libraries ?? {};
  }

  /** @internal A registry sharing the validators it compiles with every other
   *  one given `validators`. */
  static sharing(validators: SharedValidators): AnalysisRegistry {
    return new AnalysisRegistry({
      defs: new DefinitionRegistry(validators),
      aliases: new AliasResolver(),
      aliasesByModule: new Map(),
      views: new Map(),
      libraries: {},
    });
  }

  /**
   * This registry as seen from inside `module`: the same definitions and every
   * module's alias table, with `module`'s own table as the top-level scope —
   * which is what a pass treats as the entry's. Normalizing, ordering or
   * analyzing a library through its view resolves its `kind:`, `extends:` and
   * `!ref Alias.name` against the library's own imports, never the entry's, and
   * whatever the pass registers lands in the one shared index.
   *
   * A module that has no table yet gets one seeded with the names every module
   * resolves without an import — `Telo`, `Self` and its own name, each naming
   * its identity.
   *
   * Tables are keyed by module identity (`module-identity.ts`), so the entry's
   * own identity is refused: its scope is the top-level table, and a table
   * under it would be read for every one of its resources in place of that. A
   * library sharing the entry's name has an identity of its own.
   */
  forModule(module: string): AnalysisRegistry {
    const cached = this.views.get(module);
    if (cached) return cached;
    if (this.aliases.moduleForAlias("Self") === module) {
      throw new Error(
        `Module '${module}' is the entry module of this registry; its scope is the registry itself.`,
      );
    }
    let table = this.aliasesByModule.get(module);
    if (!table) {
      table = new AliasResolver();
      table.registerUngatedAlias(TELO_BUILTIN_MODULE, TELO_BUILTIN_MODULE);
      this.aliasesByModule.set(module, table);
    }
    table.bindWrittenModules(this.defs.writtenModules.answer);
    if (!table.hasAlias("Self")) table.registerUngatedAlias("Self", module);
    const name = this.moduleNameOf(module);
    if (!table.hasAlias(name)) table.registerUngatedAlias(name, module);
    const view = new AnalysisRegistry({
      defs: this.defs,
      aliases: table,
      aliasesByModule: this.aliasesByModule,
      views: this.views,
      libraries: this.libraries,
    });
    this.views.set(module, view);
    return view;
  }

  /**
   * This registry as a RUNNING configuration holds it: `expanded` is the
   * module's declarations expanded for the configuration it runs in. A named
   * shape no configuration varies is answered by the shared registry; one the
   * configurations vary, by the shapes `expanded` declares — canonical in their
   * declaring module, `extends` folded, a library's beside — built by the
   * function the analysis reads a witness's shapes with. Every read of a named
   * shape (`shapeLookup`, the reference reach, the governed eval sites) goes
   * through that lookup. Nothing is registered into the shared registry, and the
   * view lives as long as whoever holds it.
   *
   * Take it from the module's own view (`forModule`) for a library, so its alias
   * table is the scope the shapes are canonicalized in. A view taken from a
   * configuration view does not carry the lookup.
   */
  forConfiguration(expanded: readonly ResourceManifest[]): AnalysisRegistry {
    const rootModules = new Set<string>();
    for (const m of expanded) {
      const identity = isModuleKind(m.kind) ? moduleIdentityOfDocument(m) : undefined;
      if (identity !== undefined) rootModules.add(identity);
    }
    const scope = { defs: this.defs, aliases: this.aliases, aliasesByModule: this.aliasesByModule, rootModules };
    let folded: ReturnType<typeof configuredNamedShapes> | undefined;
    const configured: NamedShapeLookup = (id) => {
      const named = parseCanonicalTypeSchemaId(id);
      if (!named) return undefined;
      folded ??= configuredNamedShapes(
        expanded.filter((m) => declaresNamedShape(m, scope)),
        scope,
        libraryNamedShapes(
          { moduleDocuments: this.libraries.documents },
          this.defs,
          this.aliases,
          this.aliasesByModule,
          rootModules,
        ),
        () => expanded,
      );
      return folded(named.moduleName, named.typeName);
    };
    const lookup: NamedShapeLookup = (id) => this.defs.schemaForId(id) ?? configured(id);
    const own: NamedShapeLookup = (id) => (this.defs.schemaForId(id) === undefined ? configured(id) : undefined);
    return new AnalysisRegistry(
      {
        defs: this.defs,
        aliases: this.aliases,
        aliasesByModule: this.aliasesByModule,
        views: this.views,
        libraries: this.libraries,
      },
      lookup,
      own,
    );
  }

  /**
   * On a {@link forConfiguration} view, the named shape at `id` as this
   * configuration holds it where the shared registry holds none — a shape some
   * configuration varies, which one canonical id answers differently per module
   * instance (a library imported twice under different inputs). A host's own
   * copy of a shape under that id must never answer ahead of it. Undefined for
   * every other id, and on any other registry.
   */
  varyingShape(id: string): Record<string, any> | undefined {
    return this.ownShapes?.(id);
  }

  /**
   * The registration door: every definition, the analysis's and the kernel's,
   * is registered here, and what is registered is the copy
   * {@link registeredFormOf} derives — the kinds its annotations name and the
   * named shapes it references canonical in its declaring module's scope,
   * `extends` as `canonicalExtends`, its `schema` a frozen copy
   * (`frozen-kind-schema.ts`). `def` is never written to; the copy is returned,
   * and is what the registry's answers read.
   */
  registerDefinition(def: ResourceDefinition, canonicalExtends?: string): ResourceDefinition {
    const { kinds, registered } = registeredDefinitionForms(def, this.aliases, this.aliasesByModule, canonicalExtends);
    const held = withFrozenSchema(registered);
    this.defs.register(held, def, kinds);
    return held;
  }

  /** The document a definition this registry answered was derived from, its
   *  names as its module writes them: what a reader of that module's scope reads. */
  documentOf(definition: ResourceDefinition): ResourceDefinition {
    return this.defs.documentOf(definition);
  }

  /** The copy {@link registerDefinition} would register for `def`, derived
   *  without registering it — for a guard judging a definition before it is
   *  admitted. */
  registeredFormOf(def: ResourceDefinition, canonicalExtends?: string): ResourceDefinition {
    return registeredDefinitionForms(def, this.aliases, this.aliasesByModule, canonicalExtends).registered;
  }

  /**
   * Register the evaluation environment a `Telo.CelEnvironment` document
   * declares, under `<Module>.<Name>` — `module` where the document carries no
   * module of its own — its `context` canonical in its declaring module's scope.
   */
  registerEnvironment(doc: ResourceManifest, module?: string): CelEnvironmentShape {
    const metadata = doc.metadata as { name: string; module?: string };
    const scope = moduleAliasScope(metadata, this.aliases, this.aliasesByModule);
    const owner = metadata.module ?? module ?? this.aliases.moduleForAlias("Self") ?? "";
    const written = (doc as { context?: Record<string, any> }).context;
    const context =
      written && typeof written === "object"
        ? canonicalShapeSchema(written, owner, scope)
        : undefined;
    if (context) inheritSchemaPlaces(context, written);
    const shape = readCelEnvironment(
      (context ? { ...doc, context } : doc) as ResourceManifest,
      `${owner}.${metadata.name}`,
    );
    this.defs.registerEnvironment(shape);
    return shape;
  }

  /** The evaluation environments an import exports, by the name it exports each under. */
  registerEnvironmentExports(alias: string, environments: Readonly<Record<string, string>>): void {
    this.aliases.registerEnvironmentExports(alias, environments);
  }

  /** The evaluation environment a written `<Alias>.<Name>` names in this scope,
   *  or undefined where it names none. */
  environmentNamed(name: string): CelEnvironmentShape | undefined {
    const canonical = this.aliases.resolveEnvironment(name);
    return canonical === undefined ? undefined : this.defs.environment(canonical);
  }

  /** The evaluation environment registered under its canonical name. */
  environment(canonical: string): CelEnvironmentShape | undefined {
    return this.defs.environment(canonical);
  }

  /** Changes with every definition registered through this registry or any of
   *  its views, which share one definition set. */
  get definitionGeneration(): number {
    return this.defs.generation;
  }

  registerModuleIdentity(namespace: string | null, name: string): void {
    this.defs.registerModuleIdentity(namespace, name);
  }

  /** Every module of `graph` reads a written canonical id through `graph`'s
   *  modules and imports (`written-schema-id.ts`), unless a graph registered
   *  before holds it; shared by every view. */
  registerWrittenModules(graph: LoadedGraph): void {
    this.defs.writtenModules.register(graph);
  }

  /** Records the name the module identity `identity` carries, shared by every view. */
  registerModuleName(identity: string, name: string): void {
    this.defs.registerModuleName(identity, name);
  }

  /** The name reader: the name module identity `identity` carries, which every
   *  printed surface shows; never derived from the identity's spelling. */
  moduleNameOf(identity: string): string {
    return this.defs.moduleNameOf(identity);
  }

  /** Records what an import-anchored refusal of a defect written in each file
   *  adds, shared by every view. */
  registerUpgradeClauses(clauses: ReadonlyMap<string, string>): void {
    this.defs.registerUpgradeClauses(clauses);
  }

  /** The clause recorded for `file`; empty for any other file. */
  upgradeClauseAt(file: string): string {
    return this.defs.upgradeClauseAt(file);
  }

  /** `kinds` is the target's `exports.kinds` gate — only listed kinds resolve, and an
   *  empty list exports nothing. Omit it only for a target declaring no `exports.kinds`
   *  (the legacy permissive default); see `AliasResolver.registerImport`. */
  registerImport(alias: string, target: string, kinds?: readonly string[]): void {
    this.aliases.registerImport(alias, target, kinds);
  }

  /** An alias crossing no import boundary, never gated — `Self`, the `Telo` built-ins. */
  registerUngatedAlias(alias: string, target: string): void {
    this.aliases.registerUngatedAlias(alias, target);
  }

  resolveKind(kind: string): string | undefined {
    return this.aliases.resolveKind(kind);
  }

  /** Copies of `manifests` with `telo://Self/<type>` / `telo://<Alias>/<type>`
   *  schema references rewritten to the canonical id their type registered under,
   *  in the scope each doc was declared in; `manifests` are not written to.
   *
   *  `analyze()` does this to its own clone; a caller holding a separately
   *  flattened projection (the kernel's build-time validator warm, which must
   *  resolve a `$ref` contract exactly as the runtime will) takes copies here.
   *  A method because the alias tables are this registry's, and handing them
   *  out would make every consumer's scoping its own problem. */
  withCanonicalSchemaTypeRefs(manifests: readonly ResourceManifest[]): ResourceManifest[] {
    const copies = manifests.map(cloneForMutation) as ResourceManifest[];
    resolveSchemaTypeRefsIn(copies, this.aliases, this.aliasesByModule, this.defs);
    return copies;
  }

  /**
   * Every value `resource` writes at a slot typed from elsewhere — a call's
   * argument map, an `x-telo-schema-from` or `x-telo-value-schema-from` slot —
   * with the schema it resolves to, through the same reader `telo check`
   * validates those sites with. The host supplies what only it can answer: the
   * declaration a reference names and the manifests named types live in.
   */
  derivedSlotsOf(
    resource: ResourceManifest,
    host: Pick<DerivedSlotContext, "rootModules" | "types" | "resolveTarget">,
  ): DerivedSlot[] {
    return readDerivedSlots(resource, {
      defs: this.defs,
      aliases: this.aliases,
      aliasesByModule: this.aliasesByModule,
      libraries: this.libraries.current,
      conditions: judgeWithoutShapes,
      ...host,
    });
  }

  /**
   * The named shape a contract field of `holder` names, resolved as `telo
   * check` resolves it — by module and name, across `holder`'s imports, with
   * the shape's `extends` parents folded — against the declarations the host
   * holds. Undefined when the field holds its schema itself or names nothing.
   */
  namedShapeOf(
    typeField: unknown,
    holder: Record<string, any>,
    host: Pick<DerivedSlotContext, "rootModules" | "types">,
  ): NamedContractShape | undefined {
    return resolveNamedShape(typeField, holder, {
      declarations: host.types,
      modules: projectionModules(this.defs, this.aliases, {
        aliasesByModule: this.aliasesByModule,
        rootModules: host.rootModules,
        libraries: this.libraries.current,
      }),
    });
  }

  /** A copy of `schema` — a schema a declaration of `metadata.module` writes —
   *  with every named-shape reference it holds made canonical in that module's
   *  alias scope, as the analysis reads it. A reference the scope cannot answer
   *  stays as written. */
  canonicalSchemaIn(schema: Record<string, any>, metadata: { module?: unknown }): Record<string, any> {
    const module = metadata.module;
    if (typeof module !== "string") return schema;
    const scope = moduleAliasScope(metadata, this.aliases, this.aliasesByModule);
    return canonicalShapeSchema(schema, module, scope);
  }

  /** The named shape registered under a canonical `telo:<module>/<Type>` id by
   *  the last analysis, or undefined. */
  schemaForId(id: string): Record<string, any> | undefined {
    return this.defs.schemaForId(id);
  }

  /** The named-shape lookup every eval-site walk takes — {@link schemaForId} —
   *  so the kernel reaches the sites `telo check` reads. */
  get shapeLookup(): NamedShapeLookup {
    return this.configuredShapes ?? this.defs.shapeLookup;
  }

  /** The derived named shapes the analysis registered, by canonical id
   *  (`DeclarationRequests.derivedShapes`). */
  get derivedShapeLookup(): NamedShapeLookup {
    return this.defs.derivedShapeLookup;
  }

  /**
   * Every concrete reference, step, scope and schema-from site of a resource
   * (`reference-reach.ts`), `x-telo-schema-from` slots expanded against their
   * anchor definitions — the sites Phase-5 injection substitutes and scope
   * creation stands a handle up at, read by the analyzer through the same
   * enumeration.
   */
  referenceSitesOf(resource: ResourceManifest, data: unknown = resource): ReachSite[] {
    return this.defs.referenceSites(resource, this.aliases, this.aliasesByModule, data, this.configuredShapes);
  }

  /**
   * Every concrete position of a resource at or ABOVE one of its reference
   * slots — the slot itself and each container on the way to it. What a value
   * written above a slot is asked about, since an expression there leaves no
   * concrete site below it yet holds the slot's value; the kernel reads it to
   * refuse one before it evaluates (`ERR_REF_SLOT_COMPUTED`).
   */
  referencePositionsOf(resource: ResourceManifest, data: unknown = resource): ReachPosition[] {
    return this.defs.referencePositions(resource, this.aliases, this.aliasesByModule, data, this.configuredShapes);
  }

  /**
   * Returns every reference field a resource's definition declares, with arity
   * and the role each slot targets — derived purely from the declared
   * patterns of the kind's reach, so it lists slots even when the manifest
   * leaves them empty. A pattern several branches declare lists once with its
   * kinds unioned; a recursive slot lists at its outermost occurrence. Editor
   * hosts render these as node ports (drag-to-wire for node-role
   * targets, inline picker for ambient targets).
   */
  refFieldsForResource(resource: ResourceManifest): RefFieldInfo[] {
    const declared = this.defs.declaredReachOf(resource, this.aliases, this.aliasesByModule, this.configuredShapes);
    if (!declared) return [];
    return declared.references.map(({ path, isArray, kinds }) => ({
      path,
      isArray,
      refs: kinds,
      roles: this.rolesForRefs(kinds),
    }));
  }

  /** The role an `x-telo-ref` constraint targets: the nearest role along the
   *  constraint kind's `extends:` chain, the kind itself when it is a role.
   *  Undefined when unresolvable or when the chain reaches no role
   *  (`Telo.Executable`). */
  roleForRef(xTeloRef: string): string | undefined {
    const kind = this.defs.resolveRef(xTeloRef);
    if (!kind) return undefined;
    return this.defs.effectiveKind(kind)?.role;
  }

  /** Resolves the JSON Schema for a kind's `invoke()` inputs, for editor hosts
   *  that render a typed inputs form. A thin wrapper over the shared contract
   *  resolver, so the form an editor renders is the contract `telo check` and the
   *  kernel enforce — nearest declaration along `extends`, replacing rather than
   *  merging. A bare named type reference is left unresolved (returns undefined,
   *  no manifests are in scope here) so the caller can fall back to a freeform
   *  map. Undefined when the kind declares no input contract. */
  inputTypeForKind(kind: string): Record<string, unknown> | undefined {
    return this.contractForKind(kind, "inputType");
  }

  /** Resolves the JSON Schema for a kind's `invoke()` / `provide()` output, for
   *  editor hosts that render a typed output signature. Mirrors
   *  {@link inputTypeForKind}. Undefined when the kind declares no output
   *  contract. */
  outputTypeForKind(kind: string): Record<string, unknown> | undefined {
    return this.contractForKind(kind, "outputType");
  }

  /**
   * What the value at `path` of a resource of `kind` is to evaluation —
   * evaluated at load or per invocation, `accessor` when it is an accessor
   * field's value or part of one (named, never evaluated), `delegated` when the
   * consumer of the resource's output evaluates it, null when it is read
   * as a literal (a CEL tag there is `CEL_IN_NON_EVAL_FIELD`), undefined when no
   * such rule governs the kind (no definition, or a structural `Telo.Template`
   * kind whose CEL the kernel evaluates by other rules). The same sites and the
   * same gate the analysis pass applies, so an editor offers an expression tag
   * exactly where `telo check` accepts one.
   *
   * `path` is the concrete spelling with indices kept (`routes[0].returns[1].when`).
   */
  celEvalModeAt(kind: string, path: string): CelEvalMode | null | undefined {
    const sites = this.governedSitesOf(kind);
    return sites ? celEvalModeAt(sites, path) : undefined;
  }

  /** Whether a chain may be written as the whole value at `path` of a resource
   *  of `kind`: an accessor field itself, rather than a place beneath an
   *  accessor's value. The two take different tags (`accessorTagEngines`). */
  accessorFieldAt(kind: string, path: string): boolean {
    const sites = this.governedSitesOf(kind);
    return sites !== undefined && accessorFieldAt(sites, path) !== undefined;
  }

  private contractForKind(
    kind: string,
    direction: ContractDirection,
  ): Record<string, unknown> | undefined {
    const def = this.resolveDefinition(kind);
    if (!def) return undefined;
    // A KIND-level query: there is no instance, so a DECLARATION-derived slot
    // (`x-telo-schema-projection-from`) has no reference to project from and is
    // left as the kind declared it. That is the honest answer here — the
    // projected shape is a property of one instance, not of the kind — and it is
    // why passing no manifest cannot silently drop a projection: the per-resource
    // analysis pass is what resolves and reports them.
    return resolveContract(direction, undefined, def, {
      resolveDefinition: this.scopedDefResolver(),
      declarationsFor: () => NO_DECLARATIONS,
      conditions: judgeWithoutShapes,
    })?.schema;
  }

  /**
   * Why a resource of `candidate.kind` — configured as `candidate.config`, when
   * the caller holds its configuration — cannot fill `slot`, by what it RETURNS:
   * one line per definite mismatch against the slot's `x-telo-ref`
   * `outputType`, empty when it can. The same derivation and comparator
   * `telo check`'s `REFERENCE_OUTPUT_MISMATCH` runs, for a host that has a kind
   * (and perhaps its fields) but not the analyzed manifest set. A named shape an
   * instance's own `outputType` points at resolves through no manifest here, so
   * that layer gives no verdict and the kind's contract decides.
   */
  outputRefusal(slot: RefSlot, candidate: { kind: string; config?: Record<string, unknown> }): string[] {
    if (!slot.outputType) return [];
    const definition = this.resolveDefinition(candidate.kind);
    if (!definition) return [];
    const target = candidate.config ? { kind: candidate.kind, ...candidate.config } : undefined;
    return referenceOutputRefusal(
      slot,
      producedOutputContract(
        target,
        definition,
        { resolveDefinition: this.scopedDefResolver(), declarationsFor: () => NO_DECLARATIONS, conditions: judgeWithoutShapes },
        this.defs,
      ),
      this.defs,
    );
  }

  /** A resolver that re-scopes at every hop of an `extends` chain: each kind is
   *  resolved in the module that DECLARED the definition it was read off, since
   *  `extends` aliases are lexical. `resolveParent` always passes that definition
   *  as `from`, so one resolver serves a chain of any depth crossing any number
   *  of modules. */
  private scopedDefResolver(): DefResolver {
    return (kind, from) =>
      this.resolveDefinitionIn(kind, (from?.metadata as { module?: string } | undefined)?.module);
  }

  private rolesForRefs(refs: string[]): string[] {
    const out: string[] = [];
    for (const ref of refs) {
      for (const role of this.leafRolesForRef(ref)) {
        if (!out.includes(role)) out.push(role);
      }
    }
    return out;
  }

  /** Like {@link roleForRef}, but a constraint reaching no role —
   *  `Telo.Executable` — expands to the roles beneath it, read from the roster.
   *  Classification consumers (the editor's port flavor) match against roles,
   *  so without expansion every `Telo.Executable` slot would fall out of both
   *  classification sets and silently stop rendering. */
  private leafRolesForRef(xTeloRef: string): string[] {
    const role = this.roleForRef(xTeloRef);
    if (role) return [role];
    const kind = this.defs.resolveRef(xTeloRef);
    return kind ? [...rolesUnder(kind)] : [];
  }

  /**
   * Walks a manifest's annotation sites (refs, scopes, schema-from, CEL) via
   * the shared manifest visitor, bound to this registry's definitions and
   * aliases. The public seam for hosts (editor overview graph, tooling) that
   * need the same site discovery the analyzer's own passes use, without
   * reaching into the internal DefinitionRegistry.
   */
  visitManifest(
    resources: ResourceManifest[],
    visitor: ManifestVisitor,
    opts?: {
      skip?: (resource: ResourceManifest) => boolean;
      expand?: boolean;
      discoverNestedRefs?: boolean;
    },
  ): void {
    runVisitManifest(resources, this.defs, visitor, {
      aliases: this.aliases,
      aliasesByModule: this.aliasesByModule,
      ...opts,
    });
  }

  /**
   * Resolves an `x-telo-schema-from` annotation to the schema node it derives,
   * in the scope of the kind that DECLARED it — anchors are alias-qualified, and
   * the declaring definition's module is where those aliases mean something.
   *
   * The seam an IDE walks a schema through: a slot shaped entirely by this
   * annotation (a router's route `request:`) carries no `properties` of its
   * own, so a walker that only reads `properties` finds nothing there and
   * silently offers no keys and no hover — a whole field of the standard library
   * looking like an unknown one.
   */
  resolveSchemaFrom(schemaFrom: string, declaringKind: string): Record<string, any> | undefined {
    const def = this.resolveDefinition(declaringKind);
    const scope = moduleAliasScope(def?.metadata, this.aliases, this.aliasesByModule);
    return this.defs.resolveSchemaFromNode(schemaFrom, scope);
  }

  /**
   * The queries that need this registry AND a manifest set: what CEL sees at a
   * site, where a binding was declared, what a reference's contract is.
   *
   * The seam an IDE reaches all of them through, and one object rather than a
   * factory per question — each answer has to be the one the analysis pass
   * computed, or a completion list stops being a claim about what `telo check`
   * accepts. Built per analysis, not per keystroke: the indices behind it are a
   * function of the whole manifest set. `instances` are the imported libraries'
   * documents as a host runs them, and `inputsOf` what it settled of their
   * modules' inputs.
   */
  analysisOf(manifests: ResourceManifest[], instances?: LibraryInstances, inputsOf?: InstanceInputsOf): ManifestAnalysis {
    return new ManifestAnalysis(
      manifests,
      {
        defs: this.defs,
        aliases: this.aliases,
        aliasesByModule: this.aliasesByModule,
        libraries: this.libraries.current,
      },
      this.libraries.documents ?? [],
      (set, needTable) => choiceScopeOf(set, this, undefined, needTable, this.libraries.documents),
      (expanded) => this.forConfiguration(expanded),
      instances,
      inputsOf,
    );
  }

  /**
   * What the projection needs that only this registry knows: how a kind
   * resolves, what its reference slots are, which roles they target, and
   * what a resource can raise.
   *
   * The GRAPH itself is built by `ManifestAnalysis.moduleGraph`, which is the
   * pairing of a registry with a manifest set — a fifth
   * `registry.x(manifests, …)` factory is the accretion naming that class
   * stopped. This is the half the registry owns. On a configuration view
   * ({@link forConfiguration}) every reach read takes the view's named shapes.
   */
  moduleGraphDeps(
    manifests: ResourceManifest[],
    options: BuildModuleGraphOptions = {},
  ): ModuleGraphDeps {
    // The error contract is resolved through the SAME resolver `telo check`
    // uses, memoized across the whole graph — so what a box says it can raise
    // is what a route's `catches:` is validated against.
    const throwsCtx = createResolveCtx(
      manifests,
      this.defs,
      this.aliases,
      this.aliasesByModule,
      new Set(options.entryModule ? [options.entryModule] : []),
    );
    return {
      refFields: (resource) => {
        const declared = this.defs.declaredReachOf(resource, this.aliases, this.aliasesByModule, this.configuredShapes);
        return (declared?.references ?? []).map(({ path, isArray, kinds, entries }) => {
          const callsCoReferrers = entries.find((entry) => entry.callsCoReferrers)?.callsCoReferrers;
          return {
            path,
            isArray,
            refs: kinds,
            roles: this.rolesForRefs(kinds),
            uses: [...new Set(entries.flatMap((entry) => possibleUses(refSlotOfEntry(entry))))],
            ...(callsCoReferrers ? { callsCoReferrers } : {}),
            acceptsInline: entries.some((entry) => acceptsInline(resource.kind, entry)),
          };
        });
      },
      // The extraction pass takes a step's declared target unless the holder is
      // a system kind, whose slots opt in one by one.
      stepTargetsAcceptInline: (resource) => acceptsInline(resource.kind, {}),
      stepListSlots: (resource) => {
        const schema = this.defs.effectiveSchemaOf(
          this.resolveDefinitionIn(resource.kind, (resource.metadata as { module?: string } | undefined)?.module),
        ) as Record<string, any> | undefined;
        if (!schema) return [];
        return propertySchemas(schema).flatMap(([field, propSchema]) => {
          const branch = invokeStepBranchOf(propSchema, schema);
          if (!branch) return [];
          const slots = propertySchemas(branch).flatMap(([key, slotSchema]) => {
            const slot = readRefSlot(slotSchema);
            return slot && slot.kinds.length > 0
              ? [{ key, refs: slot.kinds, roles: this.rolesForRefs(slot.kinds), uses: possibleUses(slot) }]
              : [];
          });
          const nameField = readStepSlot(propSchema)?.name;
          return [{ field, ...(nameField ? { nameField } : {}), slots }];
        });
      },
      declarationSteps: (declaration) => {
        const { steps, stepPlaces } = declarationReferences(declaration, this.defs, {
          aliases: this.aliases,
          aliasesByModule: this.aliasesByModule,
          shapes: this.shapeLookup,
        });
        return { steps, places: stepPlaces };
      },
      refPositions: (resource) => this.referencePositionsOf(resource),
      refSites: (resource) =>
        this.referenceSitesOf(resource).flatMap((site) =>
          site.refs.length > 0
            ? [{ path: site.path, fieldPath: site.refs[0]!.fieldPath, value: site.data }]
            : [],
        ),
      definition: (kind, module) => this.resolveDefinitionIn(kind, module),
      effectiveKind: (definition) => this.defs.effectiveKindOf(definition),
      writeJudge: this.writeJudge,
      celScopeHolder: (resource) =>
        celScopeHolderOf(resource, this.defs, this.aliases, this.aliasesByModule, this.configuredShapes).holder,
      aliasesForModule: (module) => this.aliases.aliasesFor(module),
      throwsOf: (resource) => {
        const union = resolveThrowsUnion(resource, throwsCtx);
        return { codes: [...union.codes.keys()], unbounded: union.unbounded };
      },
    };
  }

  /**
   * Returns the built-in kernel definitions. The underlying DefinitionRegistry already
   * seeds these on construction; this method exposes them so callers (e.g. the kernel's
   * controller registry) can iterate them without importing KERNEL_BUILTINS directly.
   */
  builtinDefinitions(): ResourceDefinition[] {
    return KERNEL_BUILTINS;
  }

  resolveDefinition(kind: string): ResourceDefinition | undefined {
    const ctx = this._context();
    const resolved = ctx.aliases?.resolveKind(kind);
    return ctx.definitions?.resolve(kind) ?? (resolved ? ctx.definitions?.resolve(resolved) : undefined);
  }

  /** What `kind` means along `extends` — its effective schema, status, throws,
   *  published own fields, display messages and role — resolved as
   *  {@link resolveDefinition} resolves it. The definition itself is as written. */
  effectiveKind(kind: string): EffectiveKind | undefined {
    return this.effectiveKindOf(this.resolveDefinition(kind));
  }

  /** What a write the module graph or a new declaration makes up is judged
   *  by: a resource's schema issues against its kind, and the registered shapes. */
  private readonly writeJudge = {
    issues: (resource: ResourceManifest): WriteIssues | undefined => {
      const module = (resource.metadata as { module?: string } | undefined)?.module;
      const schema = this.defs.effectiveSchemaOf(this.resolveDefinitionIn(resource.kind, module));
      return schema ? this.writeIssues(resource, validationSchemaOf(schema as Record<string, any>)) : undefined;
    },
    namedShape: (id: string) => this.defs.schemaForId(id),
  };

  /**
   * The members a new declaration of `kind` is written with beside `kind` and
   * `metadata` (`newDeclarationMembers`), composed from `schema` — the kind's
   * author-facing schema, its effective one when absent — and judged as a
   * module-graph write site is. Undefined for a kind with no schema.
   */
  newDeclaration(kind: string, schema?: Record<string, any>): Record<string, unknown> | undefined {
    const authored = schema ?? this.effectiveKind(kind)?.schema;
    if (!authored) return undefined;
    return newDeclarationMembers(kind, authored, {
      namedShape: this.writeJudge.namedShape,
      issues: (resource) => this.writeJudge.issues(resource as unknown as ResourceManifest),
    });
  }

  /** The schema issues validating `resource` against `schema` reports, as a
   *  declaration's own schema check validates it, or undefined when the
   *  validation cannot finish; memoized by the schema and the resource's
   *  content. */
  private writeIssues(resource: ResourceManifest, schema: Record<string, any>): WriteIssues | undefined {
    let judged = this.writeJudgements.get(schema);
    if (!judged) this.writeJudgements.set(schema, (judged = new Map()));
    const content = JSON.stringify(resource, (member, value: unknown) =>
      typeof value === "bigint" ? `\u0000bigint:${value}` : value,
    );
    const known = judged.get(content);
    if (known) return known.issues;
    // CEL leaves by their stand-ins, plain literals decoded, creation defaults filled.
    const verdict = judgeComparison(
      {
        kind: "value",
        value: withReferencesRead(resource),
        schema,
        substitute: { decode: true },
        defaults: "creation",
      },
      this.defs,
    );
    const issues = unfinishedOf(verdict) ? undefined : issuesOf(verdict);
    judged.set(content, { issues });
    return issues;
  }

  /** {@link effectiveKind} for a definition this registry holds. */
  effectiveKindOf(definition: ResourceDefinition | undefined): EffectiveKind | undefined {
    return this._context().definitions?.effectiveKindOf(definition);
  }

  /** Resolve a kind in a named module's scope. The entry point for walking an
   *  `extends` chain from outside it (the kernel's contract binding): aliases are
   *  lexical, so each hop must resolve in the module that declared the definition
   *  the kind was read off. Falls back to the global table when the module is
   *  unknown or is a root. */
  resolveDefinitionIn(kind: string, module?: string): ResourceDefinition | undefined {
    const scope = moduleAliasScope({ module }, this.aliases, this.aliasesByModule);
    const canonical = scope.resolveKind(kind);
    return this.defs.resolve(kind) ?? (canonical ? this.defs.resolve(canonical) : undefined);
  }

  /** A resolver scoped to `def`'s OWN module, for resolving that definition's
   *  `extends` target.
   *
   *  `extends` aliases are lexically scoped to the declaring library — a library
   *  writes `extends: Acme.Store` against its own import map, and `Self.Host`
   *  against its own module name. The global alias table knows neither, so
   *  {@link resolveDefinition} silently returns undefined for them and callers
   *  fall back to an un-inherited view. Mirrors the module-scope selection in
   *  `DefinitionRegistry.reachOf`. */
  resolverForDefinition(def: {
    metadata?: { module?: string };
  }): (kind: string) => ResourceDefinition | undefined {
    const scope = moduleAliasScope(def?.metadata, this.aliases, this.aliasesByModule);
    return (kind) => {
      const canonical = scope.resolveKind(kind);
      return this.defs.resolve(kind) ?? (canonical ? this.defs.resolve(canonical) : undefined);
    };
  }

  /** Canonical kinds (`module.Name`) of every instantiable definition
   *  assignable to the given abstract kind — the concrete implementations a
   *  caller may instantiate in its place, `kind` itself never among them.
   *  Empty when it has none. */
  implementationsOf(kind: string): string[] {
    const defs = this._context().definitions;
    if (!defs) return [];
    return defs.assignableKinds(kind).flatMap((def) => {
      // The set carries abstracts too — an abstract with a role is assignable to
      // `Telo.Executable` — and offering one as a substitute names a kind the
      // kernel refuses at `create()`.
      if (!isInstantiableDefinition(def)) return [];
      const module = (def.metadata as { module?: string } | undefined)?.module;
      const name = def.metadata?.name as string | undefined;
      return module && name && `${module}.${name}` !== kind ? [`${module}.${name}`] : [];
    });
  }

  /** Canonical kinds of every registered definition assignable to `kind`,
   *  abstracts included — what a reference slot of `kind` may hold. */
  assignableKinds(kind: string): string[] {
    return (this._context().definitions?.assignableKinds(kind) ?? []).map((def) => {
      const module = (def.metadata as { module?: string } | undefined)?.module;
      return module ? `${module}.${def.metadata?.name as string}` : String(def.metadata?.name);
    });
  }

  /** Whether canonical `candidate` is accepted where canonical `constraint` is
   *  required — the one acceptance rule (`DefinitionRegistry.isAssignable`),
   *  which the kernel's zone matching reads too. */
  isAssignable(candidate: string, constraint: string): boolean {
    return this._context().definitions?.isAssignable(candidate, constraint) ?? true;
  }

  allKinds(): string[] {
    return this._context().definitions?.kinds() ?? [];
  }

  /** Returns every import alias that points at `moduleName` (the canonical, kebab-case
   *  module name). Empty when no import declares that target. */
  aliasesFor(moduleName: string): string[] {
    return this.aliases.aliasesFor(moduleName);
  }

  /** Returns every user-facing kind that is legal in the current scope:
   *  Telo root kinds plus the alias form of each non-abstract imported definition.
   *  Used by editor hosts to drive completion and by the analyzer to produce
   *  "did you mean" hints. */
  validUserFacingKinds(): string[] {
    return computeValidUserFacingKinds(this.aliases, this.defs);
  }

  /** Returns the closest user-facing kind to `badKind`, or undefined when nothing
   *  is close enough (or multiple candidates tie). Case-sensitive. */
  suggestKind(badKind: string): string | undefined {
    return computeSuggestKind(badKind, this.aliases, this.defs);
  }

  /** Returns the **canonical** (`module.Type`) kinds that satisfy an `x-telo-ref`
   *  constraint — the assignable kinds: a roster entry's role players, an
   *  abstract's subtypes, a concrete target and its subtypes.
   *  Resolution mirrors `checkKind` (`reference-kind-check.ts`). Unlike
   *  {@link userFacingKindsForRef} this is import-independent: it includes
   *  locally-defined kinds (no alias), so callers can test whether an existing
   *  resource's kind satisfies the ref by canonicalizing it (`resolveKind`) and
   *  membership-checking here. Returns `undefined` when the ref can't be
   *  resolved (e.g. unregistered identity). */
  acceptedKindsForRef(xTeloRef: string): Set<string> | undefined {
    const targetKind = this.defs.resolveRef(xTeloRef);
    if (!targetKind) return undefined;
    const targetDef = this.defs.resolve(targetKind);
    if (!targetDef) return undefined;

    const out = new Set<string>();
    for (const def of this.defs.assignableKinds(targetKind)) {
      const module = (def.metadata as { module?: string } | undefined)?.module;
      if (module && def.metadata?.name) {
        out.add(`${module}.${def.metadata.name as string}`);
      }
    }
    return out;
  }

  /** Returns every user-facing (alias-form) kind that satisfies the given
   *  `x-telo-ref` constraint string, canonicalized (e.g. `"Telo.Operation"`, `"sql.Connection"`).
   *  The set is {@link acceptedKindsForRef}'s, the assignable kinds.
   *  Returns `undefined` when the ref can't be resolved (e.g. unregistered identity),
   *  so callers can fall back to the unfiltered kind list.
   *
   *  This is the CREATION question — every "create one here" affordance in the
   *  editor reads it — so an abstract in the accepted set is dropped. The
   *  accepted set is a substitutability answer and legitimately contains
   *  abstracts (`Telo.Task` and `Telo.Operation` are assignable to
   *  `Telo.Executable`), which is what offered `kind: Telo.Operation` as
   *  something to create at every step's `invoke:`. */
  userFacingKindsForRef(xTeloRef: string): string[] | undefined {
    const canonicalKinds = this.acceptedKindsForRef(xTeloRef);
    if (!canonicalKinds) return undefined;

    const out = new Set<string>();
    for (const kind of canonicalKinds) {
      if (!isInstantiableDefinition(this.defs.resolve(kind))) continue;
      const dot = kind.indexOf(".");
      if (dot === -1) continue;
      const moduleName = kind.slice(0, dot);
      const typeName = kind.slice(dot + 1);
      for (const alias of this.aliases.aliasesFor(moduleName)) {
        const spelled = `${alias}.${typeName}`;
        // A kind the import's `exports.kinds` withholds is not offered.
        if (this.aliases.resolveKind(spelled) === kind) out.add(spelled);
      }
    }
    return Array.from(out);
  }

  /**
   * The kinds a stored document read in this module's scope, of canonical
   * `kind`, may declare inline at any depth (`readPreparedDocument`), sorted by
   * how the document writes them. A kind the scope cannot name is none.
   */
  preparedDocumentKinds(kind: string): PreparedDocumentKind[] {
    const canonicalKinds = preparedInlineKinds(kind, {
      defs: this.defs,
      aliases: this.aliases,
      aliasesByModule: this.aliasesByModule,
      nameable: (canonical) =>
        this.writtenKind(canonical) !== undefined && this.defs.effectiveKind(canonical)?.role !== "Telo.Template",
    });
    return canonicalKinds
      .map((canonical): PreparedDocumentKind => {
        const definition = this.defs.resolve(canonical)!;
        const { schema, unresolved } = selfContainedSchema(
          (this.defs.effectiveSchema(canonical) ?? {}) as Record<string, any>,
          this.shapeLookup,
        );
        if (unresolved.length > 0) {
          throw new RuntimeError(
            "ERR_FATAL",
            `The schema of '${canonical}' names ${unresolved.map((id) => `'${id}'`).join(", ")}, which no registered shape answers.`,
          );
        }
        const description = (definition.metadata as { description?: unknown }).description;
        return {
          kind: this.writtenKind(canonical)!,
          extends: ancestorChain(definition, this.scopedDefResolver())
            .map((ancestor) => `${ancestor.metadata.module}.${ancestor.metadata.name}`)
            .filter((ancestor) => !isRosterEntry(ancestor))
            .map((ancestor) => this.spelledKind(ancestor)),
          ...(typeof description === "string" ? { description } : {}),
          schema: withTagsAsWritten(
            withSpelledAnnotationKinds(schema, (each) => (this.defs.resolve(each) ? this.spelledKind(each) : undefined)),
          ),
        };
      })
      .sort((a, b) => (a.kind < b.kind ? -1 : 1));
  }

  /** The canonical kind `canonical` as this scope's file writes it: through the
   *  first import exporting it, else by its module's name. */
  private spelledKind(canonical: string): string {
    return this.aliases.spellKind(canonical) ?? canonicalKindName(canonical, (identity) => this.moduleNameOf(identity));
  }

  /** {@link spelledKind}, where that spelling names the kind here. */
  private writtenKind(canonical: string): string | undefined {
    const spelled = this.spelledKind(canonical);
    return this.aliases.resolveKind(spelled) === canonical ? spelled : undefined;
  }

  /** @internal Set by `StaticAnalyzer.analyze` — the imported libraries' own
   *  declarations its last analysis indexed, which a projection hop reads, and
   *  the full documents they came from, which an analysis's need table reads. */
  _setLibraries(libraries: LibraryDeclarations, documents: readonly ModuleDocuments[]): void {
    this.libraries.current = libraries;
    this.libraries.documents = documents;
    this.governedSites = new WeakMap();
  }

  /** The governed eval sites of `kind`'s definition, remembered per definition
   *  until the next analysis. */
  private governedSitesOf(kind: string): CelEvalSites | undefined {
    const definition = this.resolveDefinition(kind);
    if (!definition) return undefined;
    if (!this.governedSites.has(definition)) {
      this.governedSites.set(
        definition,
        governedCelEvalSites(definition, this.defs, this.shapeLookup) ?? null,
      );
    }
    return this.governedSites.get(definition) ?? undefined;
  }

  /** @internal Bridge for StaticAnalyzer — do not use outside the analyzer package. */
  _context(): AnalysisContext {
    return { aliases: this.aliases, definitions: this.defs, aliasesByModule: this.aliasesByModule };
  }
}

/** `definition` holding its `schema` as a frozen copy. */
function withFrozenSchema(definition: ResourceDefinition): ResourceDefinition {
  const schema = (definition as { schema?: unknown }).schema;
  if (!schema || typeof schema !== "object" || isFrozenSchema(schema)) return definition;
  return inheritSchemaPlace({ ...definition, schema: frozenSchemaCopy(schema) } as ResourceDefinition, definition);
}

/** `value` with each `!ref` written in it read as the reference the analysis
 *  validates in its place. */
function withReferencesRead(value: unknown): unknown {
  const target = refSentinelTarget(value);
  if (target) return resolvedReference("", target.name, target.alias, target.indexes);
  if (Array.isArray(value)) return value.map(withReferencesRead);
  if (value === null || typeof value !== "object") return value;
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) return value;
  return Object.fromEntries(Object.entries(value).map(([key, member]) => [key, withReferencesRead(member)]));
}

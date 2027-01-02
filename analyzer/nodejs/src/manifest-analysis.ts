/**
 * **One analyzed manifest set, and the questions asked of it.**
 *
 * Several answers a host needs require the SAME two things: the registry's
 * definitions and aliases, and the manifest set they were resolved against. The
 * registry deliberately holds no manifests — it is populated per analysis and
 * reused across them — so each such answer would otherwise become another
 * factory on the registry and another optional parameter on every IDE entry
 * point. Four of those arrived in short order (CEL scope, step declarations,
 * context-binding declarations, invocation contracts) and the next one is not
 * hypothetical.
 *
 * So the pairing is named once and the questions hang off it. A host threads ONE
 * object and gains later questions for free; each facet keeps its own honest
 * name rather than accreting onto whichever one happened to exist first.
 *
 * Nothing here re-implements an answer. `contractFor` is the shared
 * {@link resolveContract} — the one `telo check` runs and the kernel binds at
 * dispatch — given the scope to run in; `celScope` is the same
 * {@link CelScopeQuery} the analysis pass's rule is built from. That is the
 * whole point: a completion list is a claim about what the checker accepts, and
 * a second implementation of any of these could not be held to it.
 */
import { moduleCallNamesByModule } from "./module-call-names.js";
import { listRequests } from "./declaration-requests.js";
import { concretePathOf, parseConcretePath, type ResourceDefinition, type ResourceManifest } from "@telorun/sdk";
import { AliasResolver, moduleScopedDefResolver, type ModuleScopes } from "./alias-resolver.js";
import type { NameLevel } from "./identifier-name.js";
import { levelFor } from "./validate-identifier-names.js";
import { CelScopeQuery, type CelScopeQueryContext, type PlacedSite } from "./cel-scope-query.js";
import { DefinitionRegistry } from "./definition-registry.js";
import { kindRole, type ContractDirection } from "./extends-resolution.js";
import { valueDerivedContract } from "./value-derived-contract.js";
import { analyzerContractScope, resolveContract, type ResolvedContract } from "./invocation-contract.js";
import { canonicalShapeSchema } from "./resolve-schema-type-refs.js";
import { judgeWithoutShapes } from "./schema-validation.js";
import { knownValuesAt, knownValuesHost, type KnownValue } from "./known-values.js";
import { slotCallSites, stepCallSites } from "./derived-slots.js";
import { callSiteContext } from "./validate-step-inputs.js";
import { buildCallGraph, referrerSlotsOf, type CallGraph } from "./call-graph.js";
import type { NamedShapeLookup } from "./schema-reference.js";
import { coReferrerStandIns } from "./co-referrer-stand-ins.js";
import { isNamedInline } from "./generated-name.js";
import { normalizeInlineResources } from "./normalize-inline-resources.js";
import { listResolution } from "./reference-resolution.js";
import { resolveRefSentinels } from "./resolve-ref-sentinels.js";
import { scopeFieldsOf } from "./scope-fields.js";
import { findManifest } from "./find-manifest.js";
import { DeclarationCrossing, type InstanceInputsOf } from "./declaration-crossing.js";
import {
  buildModuleGraph,
  type BuildModuleGraphOptions,
  type ModuleGraph,
  type ModuleGraphDeps,
} from "./module-graph.js";
import { isModuleKind } from "./module-kinds.js";
import type { RefSlot } from "./ref-slot.js";
import { producedOutputContract, referenceOutputRefusal } from "./validate-reference-output.js";
import { buildCelEnvironment, CEL_ENGINE, producedTypeOf } from "@telorun/templating";
import { CatchLadder } from "./catch-scope.js";
import { declaringModuleScope, moduleAliasScope } from "./module-alias-scope.js";
import type { LibraryInstances, ModuleDocuments } from "./module-documents.js";
import { needGraphFromManifests, resolveNeedTable, type NeedGraph, type NeedTable } from "./need-table.js";
import { needTypeOf } from "./need-type.js";
import { buildOutline, type OutlineDocument } from "./outline.js";
import { startedDeclarations, type StartedDeclarations } from "./started-declarations.js";
import { importedExportDeclarations } from "./validate-observed-state.js";
import { isExpansionSentinel } from "@telorun/templating";
import type { ContractRequirements } from "./application-contract.js";
import type { ChoiceScope } from "./choice-scope.js";
import { readChoices, type ChoiceReading } from "./choice-reading.js";
import { expandChoices } from "./choice-expansion.js";
import {
  annotateChoices,
  completeAssignment,
  graphConfigurationsOf,
  type GraphConfigurations,
} from "./graph-configurations.js";
import { inputRequirements, requirementDimensions } from "./input-requirements.js";
import { answerLookup, importPathThrough, manifestNames, referenceLookup } from "./scoped-name-resolver.js";
import type { ReferenceBinding } from "./resolved-reference.js";
import { moduleIdentityOfDocument } from "./module-identity.js";

/** What the registry answers for one configuration of a manifest set: the
 *  view a running configuration's context holds (`forConfiguration`). */
export interface ConfigurationView {
  /** The lookup every read of a named shape goes through. */
  readonly shapeLookup: NamedShapeLookup;
  /** What the module graph needs that only the registry knows, read through
   *  the view's named shapes. */
  moduleGraphDeps(manifests: ResourceManifest[], options?: BuildModuleGraphOptions): ModuleGraphDeps;
}

/** An answer kept for the exact `(deps, options)` objects it was built from. */
interface Memo<T> {
  deps: ModuleGraphDeps;
  options: BuildModuleGraphOptions;
  value: T;
}

/** How a tag's fixed produced type is named: its value type, else its JSON type. */
function producedTypeName(schema: Record<string, unknown> | undefined): string | undefined {
  const valueType = schema?.["x-telo-type"];
  if (typeof valueType === "string") return valueType;
  if (valueType && typeof valueType === "object" && typeof (valueType as { name?: unknown }).name === "string") {
    return (valueType as { name: string }).name;
  }
  return typeof schema?.type === "string" ? schema.type : undefined;
}

/**
 * A reference as the loader leaves it — the internal `{kind, name, alias?}`
 * shape `resolveRefSentinels` rewrites `!ref` into.
 */
export interface ManifestRef {
  kind?: string;
  name?: string;
  alias?: string;
  bound?: ReferenceBinding;
}

/** Whether `a` and `b` are one declaration: its kind, name and module. */
function sameDeclaration(a: ResourceManifest, b: ResourceManifest): boolean {
  return (
    declarationIdentityKey(a.kind, a.metadata?.name, (a.metadata as { module?: string } | undefined)?.module) ===
    declarationIdentityKey(b.kind, b.metadata?.name, (b.metadata as { module?: string } | undefined)?.module)
  );
}

function declarationIdentityKey(kind: unknown, name: unknown, module: unknown): string {
  return JSON.stringify([kind ?? null, name ?? null, module ?? null]);
}

export class ManifestAnalysis {
  private readonly scopes: ModuleScopes & { rootModules: Set<string> };
  private celScopeQuery: CelScopeQuery | undefined;
  private callGraphMemo: CallGraph | undefined;
  /** The registry's view of this set as written, and its call graph through
   *  it: what a module writing no choice is drawn in every configuration. */
  private writtenViewMemo: ConfigurationView | undefined;
  private writtenConfiguredGraphMemo: CallGraph | undefined;
  private startedMemo: StartedDeclarations | undefined;
  private moduleGraphMemo: Memo<ModuleGraph> | undefined;
  private outlineMemo: Memo<OutlineDocument> | undefined;
  private needsMemo: { graph: NeedGraph; table: NeedTable } | null | undefined;
  private catchLadderMemo: CatchLadder | undefined;
  private requirementsMemo: ContractRequirements | null | undefined;
  private choiceReadingMemo: ChoiceReading | undefined;
  private crossingMemo: DeclarationCrossing | undefined;
  private resolvedSetMemo: ResourceManifest[] | undefined;
  private declaredSetMemo: ResourceManifest[] | undefined;
  private placedQueryMemo: CelScopeQuery | undefined;
  private inlineMemo: Map<string, Map<string, ResourceManifest>> | undefined;
  private requestTypesMemo: ReturnType<typeof listRequests> | undefined;
  private declarationsMemo: Map<string, ResourceManifest> | undefined;

  constructor(
    readonly manifests: ResourceManifest[],
    private readonly ctx: CelScopeQueryContext,
    /** Every imported library's full document set — what the flattened set
     *  forwards only the export surface of. */
    private readonly moduleDocuments: readonly ModuleDocuments[],
    /** The scope this set's choices are read in — the registry's. */
    private readonly choiceScope: (set: readonly ResourceManifest[], needTable: NeedTable | undefined) => ChoiceScope,
    /** The registry's view of one configuration, `expanded` its declarations
     *  as that configuration holds them. */
    private readonly configurationView: (expanded: readonly ResourceManifest[]) => ConfigurationView,
    /** Each imported library instance's documents as a host runs them. */
    private readonly instances?: LibraryInstances,
    /** What a host settled each module instance's inputs to. */
    private readonly inputsOf?: InstanceInputsOf,
  ) {
    const rootModules = new Set<string>();
    for (const m of manifests) {
      if (isModuleKind(m.kind) && moduleIdentityOfDocument(m)) rootModules.add(moduleIdentityOfDocument(m)!);
    }
    this.scopes = { aliasesByModule: ctx.aliasesByModule, rootModules, libraries: ctx.libraries };
  }

  /** What CEL sees, per site. Built on first use — its indices are a function of
   *  the whole set, and a host that never opens a CEL body should not pay for
   *  them. */
  get celScope(): CelScopeQuery {
    return (this.celScopeQuery ??= new CelScopeQuery(
      listRequests(this.declaredSet, {
        referrersOf: (m) => referrerSlotsOf(this.callGraph, m),
        derivedShapes: this.ctx.defs.derivedShapeLookup,
      }),
      {
        ...this.ctx,
        caughtDataAt: (m, path) => this.catchLadder.caughtDataAt(m, path),
        placedAt: (resource, path) => this.placedAt(resource, path),
      },
      moduleCallNamesByModule(this.declaredSet),
    ));
  }

  /** `path` of `resource` as the analysed set holds it: in the innermost
   *  declaration written inline on the way, and what references it there. */
  private placedAt(resource: ResourceManifest, path: string): PlacedSite | undefined {
    const identity = (m: ResourceManifest) =>
      declarationIdentityKey(m.kind, m.metadata?.name, (m.metadata as { module?: string } | undefined)?.module);
    const held = this.declarationsByIdentity.get(identity(resource));
    let keys: readonly (string | number)[] | undefined = parseConcretePath(path);
    if (!held || !keys) return undefined;
    let declaration = held;
    for (let depth = 1; depth <= keys.length; ) {
      const inner = this.inlineByHolder.get(identity(declaration))?.get(concretePathOf(keys.slice(0, depth)));
      if (!inner) {
        depth++;
        continue;
      }
      declaration = inner;
      keys = keys.slice(depth);
      depth = 1;
    }
    return { query: this.placedQuery, resource: declaration, path: concretePathOf(keys) };
  }

  /** What CEL sees over the analysed set, each inline declaration a resource
   *  its holder's slot references. Built on first use. */
  private get placedQuery(): CelScopeQuery {
    if (this.placedQueryMemo) return this.placedQueryMemo;
    const graph = this.callGraphOf(this.resolvedSet);
    return (this.placedQueryMemo = new CelScopeQuery(
      listRequests(this.resolvedSet, {
        referrersOf: (m) => referrerSlotsOf(graph, m),
        derivedShapes: this.ctx.defs.derivedShapeLookup,
      }),
      this.ctx,
      moduleCallNamesByModule(this.resolvedSet),
    ));
  }

  /** The declarations extracted from each holder, by its identity and by where
   *  each is written in it. */
  private get inlineByHolder(): Map<string, Map<string, ResourceManifest>> {
    if (this.inlineMemo) return this.inlineMemo;
    const out = new Map<string, Map<string, ResourceManifest>>();
    for (const declaration of this.resolvedSet) {
      const metadata = declaration.metadata as
        | { module?: string; xTeloOrigin?: { parentKind: string; parentName: string; pathFromParent: string; keysFromParent?: readonly (string | number)[] } }
        | undefined;
      const origin = metadata?.xTeloOrigin;
      if (!origin) continue;
      const holder = declarationIdentityKey(origin.parentKind, origin.parentName, metadata!.module);
      const held = out.get(holder) ?? new Map<string, ResourceManifest>();
      held.set(origin.keysFromParent ? concretePathOf(origin.keysFromParent) : origin.pathFromParent, declaration);
      out.set(holder, held);
    }
    return (this.inlineMemo = out);
  }

  /** What a pointer into a declaration of record reaches across references,
   *  and where a declaration of record is judged. Built on first use. */
  get crossing(): DeclarationCrossing {
    return (this.crossingMemo ??= new DeclarationCrossing(this.manifests, this.ctx, this.moduleDocuments, this.instances, this.inputsOf));
  }

  /** The set as the analysis reads it: inline declarations extracted and every
   *  `!ref` resolved. Built on first use. */
  private get resolvedSet(): ResourceManifest[] {
    if (this.resolvedSetMemo) return this.resolvedSetMemo;
    const { defs, aliases, aliasesByModule } = this.ctx;
    const normalized = normalizeInlineResources(this.manifests, defs, aliases, aliasesByModule);
    resolveRefSentinels(normalized, aliases, aliasesByModule, listResolution(normalized), defs);
    return (this.resolvedSetMemo = normalized);
  }

  /** The declarations as written, then those one of them holds under a name of
   *  their own: what a name of the module may mean. */
  private get declaredSet(): ResourceManifest[] {
    return (this.declaredSetMemo ??= [...this.manifests, ...this.resolvedSet.filter(isNamedInline)]);
  }

  /** The resolved set's requests, built on first use beside `resolvedSet`. */
  private get requestTypes(): ReturnType<typeof listRequests> {
    return (this.requestTypesMemo ??= listRequests(this.resolvedSet, { derivedShapes: this.ctx.defs.derivedShapeLookup }));
  }

  /** The resolved set's declarations by kind, name and module; the first of each identity wins. */
  private get declarationsByIdentity(): Map<string, ResourceManifest> {
    if (this.declarationsMemo) return this.declarationsMemo;
    const declarations = new Map<string, ResourceManifest>();
    for (const m of this.resolvedSet) {
      const key = declarationIdentityKey(m.kind, m.metadata?.name, (m.metadata as { module?: string } | undefined)?.module);
      if (!declarations.has(key)) declarations.set(key, m);
    }
    return (this.declarationsMemo = declarations);
  }

  /** What calls what. Built on first use and kept, so the projection and any
   *  other consumer over this set share one. */
  private get callGraph(): CallGraph {
    return (this.callGraphMemo ??= this.callGraphOf(this.manifests));
  }

  /** What calls what in `manifests` — beside them the co-referrer stand-ins,
   *  read with every imported library's documents — each named shape read
   *  through `shapes`, the registry's when omitted. */
  private callGraphOf(manifests: ResourceManifest[], shapes?: NamedShapeLookup): CallGraph {
    return buildCallGraph([...manifests, ...this.coReferrerStandIns(manifests)], this.ctx.defs, {
      aliases: this.ctx.aliases,
      aliasesByModule: this.ctx.aliasesByModule,
      libraries: this.moduleDocuments,
      ...(shapes ? { shapes } : {}),
    });
  }

  /** What a run of this set starts, by declaration — the never-run cover's
   *  plain driver over the same call graph. Built on first use and kept. */
  private get started(): StartedDeclarations {
    return (this.startedMemo ??= startedDeclarations({
      manifests: this.manifests,
      graph: this.callGraph,
      moduleDocuments: this.moduleDocuments,
      defs: this.ctx.defs,
      aliases: this.ctx.aliases,
      aliasesByModule: this.ctx.aliasesByModule,
      rootModules: this.scopes.rootModules,
      declarationOf: ((exported) => (alias: string, name: string) => exported.get(`${alias}.${name}`))(
        importedExportDeclarations(listRequests(this.manifests), this.ctx.aliases),
      ),
    }));
  }

  /** The declarations, by node id, a boot of this set surely starts: through no
   *  `when:`, from the root `targets:` and from each of `started`, which are
   *  started whatever this set says. */
  surelyStarted(started: ReadonlySet<string>): ReadonlySet<string> {
    return this.started.surelyStarted(started);
  }

  /** The imported libraries' declarations the `callsCoReferrers` fan-out needs
   *  in view of `manifests`, read as the analysis reads them
   *  (`co-referrer-stand-ins.ts`). */
  private coReferrerStandIns(manifests: ResourceManifest[]): ResourceManifest[] {
    const { defs, aliases, aliasesByModule } = this.ctx;
    const standIns = coReferrerStandIns(manifests, this.moduleDocuments, { defs, aliases, aliasesByModule });
    if (standIns.length === 0) return [];
    const normalized = normalizeInlineResources(standIns, defs, aliases, aliasesByModule);
    resolveRefSentinels(normalized, aliases, aliasesByModule, listResolution([...manifests, ...normalized]), defs);
    return normalized;
  }

  /**
   * The module graph: boxes, ordered rows and classed edges — the projection an
   * editor draws.
   *
   * Here rather than on the registry because it is the registry AND a manifest
   * set, which is the pairing this class exists to name; a fifth
   * `registry.x(manifests, …)` factory is the accretion naming it stopped. It
   * shares this analysis's call graph rather than building one of its own.
   *
   * `deps` is supplied by the registry, which owns role resolution — this
   * class holds the manifests, not the rules for reading a kind.
   */
  moduleGraph(deps: ModuleGraphDeps, options: BuildModuleGraphOptions = {}): ModuleGraph {
    const memo = this.moduleGraphMemo;
    if (memo && memo.deps === deps && memo.options === options) return memo.value;
    const value = this.configurationGraph(options) ?? buildModuleGraph(this.manifests, this.callGraph, deps, options);
    this.moduleGraphMemo = { deps, options, value };
    return value;
  }

  /** The module's own choices (`!if` / `!switch` outside a template body),
   *  read once. */
  private get choiceReading(): ChoiceReading {
    if (this.choiceReadingMemo) return this.choiceReadingMemo;
    const declarations = this.manifests.filter((m) => !isExpansionSentinel(m));
    return (this.choiceReadingMemo = readChoices(
      declarations,
      this.manifests.filter(isExpansionSentinel),
      this.choiceScope(declarations, this.needs?.table),
    ));
  }

  /**
   * The configurations the module can be drawn in: the dimensions its choices
   * read, each with the value a picker starts at, and that starting assignment.
   * No dimensions when the module writes no choice.
   */
  get graphConfigurations(): GraphConfigurations {
    return graphConfigurationsOf(this.choiceReading.dimensions);
  }

  /** The module graph drawn in `options.configuration`, completed with each
   *  dimension's default: the set expanded there, drawn through the registry's
   *  view of that configuration — every named shape as the configuration holds
   *  it, as a running kernel reads it — the caller's `deps` read for nothing but
   *  the memo. A module writing no choice is drawn through the view of its own
   *  set. Undefined when no configuration is asked for. */
  private configurationGraph(options: BuildModuleGraphOptions): ModuleGraph | undefined {
    if (options.configuration === undefined) return undefined;
    const reading = this.choiceReading;
    if (reading.sites.length === 0) {
      const view = (this.writtenViewMemo ??= this.configurationView(this.manifests));
      this.writtenConfiguredGraphMemo ??= this.callGraphOf(this.manifests, view.shapeLookup);
      return buildModuleGraph(this.manifests, this.writtenConfiguredGraphMemo, view.moduleGraphDeps(this.manifests, options), options);
    }
    const assignment = completeAssignment(this.graphConfigurations, options.configuration);
    const expanded = expandChoices(this.manifests, reading.decide(assignment), undefined, true).manifests;
    const view = this.configurationView(expanded);
    // The root drawn is the module document as this configuration holds it:
    // its `targets:` may write a choice.
    const root = options.root && expanded.find((m) => sameDeclaration(m, options.root!));
    const drawn = root ? { ...options, root } : options;
    const graph = buildModuleGraph(expanded, this.callGraphOf(expanded, view.shapeLookup), view.moduleGraphDeps(expanded, drawn), drawn);
    annotateChoices(graph, reading, assignment);
    return graph;
  }

  /**
   * What the module does, as the `outlineVersion: 3` document: its inputs and
   * what reads them, its boot sequence, its entry points with what each can
   * throw and which `catches:` entry renders it, the resources the module
   * reaches and the ones nothing reaches.
   *
   * A projection of {@link moduleGraph} over exactly its `(deps, options)` —
   * `options.root` is the module doc described — so an outline item's id is
   * the graph's for the same manifest path. Kept for the same objects only.
   */
  outline(deps: ModuleGraphDeps, options: BuildModuleGraphOptions = {}): OutlineDocument {
    const memo = this.outlineMemo;
    if (memo && memo.deps === deps && memo.options === options) return memo.value;
    const root = options.root ?? this.manifests.find((m) => isModuleKind(m.kind));
    const value = buildOutline({
      manifests: this.manifests,
      root,
      graph: this.moduleGraph(deps, options),
      callGraph: this.callGraph,
      started: this.started,
      definition: (kind, module) => deps.definition(kind, module),
      moduleName: (identity) => this.ctx.defs.moduleNameOf(identity),
      ladder: this.catchLadder,
      needs: this.needs?.table,
      requirements: this.applicationRequirements,
      contract: (manifest, direction) =>
        resolveContract(
          direction,
          manifest as Record<string, any>,
          deps.definition(manifest.kind, (manifest.metadata as { module?: string } | undefined)?.module),
          analyzerContractScope(this.ctx.defs, this.ctx.aliases, this.scopes, listRequests(this.manifests, { derivedShapes: this.ctx.defs.derivedShapeLookup }), judgeWithoutShapes),
        )?.schema,
      expressionType: (manifest, path, engine, source) => {
        if (engine !== CEL_ENGINE) return producedTypeName(producedTypeOf(engine));
        const checked = this.celScope.scopeAt(manifest, path).env.check(source);
        // `dyn` is the checker saying it has no type for the expression.
        return checked.valid && checked.type.kind !== "dyn" ? checked.typeName : undefined;
      },
      referenceSites: (manifest) => new Set(deps.refSites(manifest).map((site) => site.path)),
    });
    this.outlineMemo = { deps, options, value };
    return value;
  }

  /** The catch ladder of this set, over every imported library's documents —
   *  the reader the coverage pass derives its verdict from. */
  private get catchLadder(): CatchLadder {
    if (this.catchLadderMemo) return this.catchLadderMemo;
    const libraries = new Map<string, ResourceManifest[]>();
    for (const doc of this.moduleDocuments) libraries.set(doc.module, doc.manifests);
    return (this.catchLadderMemo = new CatchLadder(
      listRequests(this.manifests, { derivedShapes: this.ctx.defs.derivedShapeLookup }),
      this.ctx.defs,
      this.ctx.aliases,
      buildCelEnvironment(),
      this.ctx.aliasesByModule,
      this.scopes.rootModules,
      libraries,
    ));
  }

  /** This set's need table, built over its own modules and every imported
   *  library's full documents, each kind resolved in its declaring module's
   *  scope — the table `telo check` reports from. Null when the set holds no
   *  module doc. */
  private get needs(): { graph: NeedGraph; table: NeedTable } | null {
    if (this.needsMemo !== undefined) return this.needsMemo;
    const { defs, aliases, aliasesByModule } = this.ctx;
    const rootModules = this.scopes.rootModules;
    const graph = needGraphFromManifests(
      this.manifests,
      rootModules,
      {
        resolveKind: (module, kind) =>
          declaringModuleScope(module, aliases, { aliasesByModule, rootModules }).resolveKind(kind),
        needType: (kind) => needTypeOf(defs.resolve(kind)),
        isKind: (kind) => defs.resolve(kind) !== undefined,
        referenceSites: (manifest) => defs.referenceSites(manifest, aliases, aliasesByModule),
      },
      this.moduleDocuments,
    );
    return (this.needsMemo = graph ? { graph, table: resolveNeedTable(graph) } : null);
  }

  /**
   * An Application's requirements over this set: which configurations require
   * each input and need (`inputRequirements`, over this analysis's need table and
   * every imported library's documents), and the dimensions that is decided over
   * with the environment variables each is read from. Undefined when the set
   * holds no Application. What `telo describe` and `telo module manifest --json`
   * report, so the two agree.
   */
  get applicationRequirements(): ContractRequirements | undefined {
    if (this.requirementsMemo !== undefined) return this.requirementsMemo ?? undefined;
    const root = this.manifests.find((m) => m.kind === "Telo.Application");
    if (!root) {
      this.requirementsMemo = null;
      return undefined;
    }
    const table = this.needs?.table;
    const declarations = this.manifests.filter((m) => !isExpansionSentinel(m));
    const choices = readChoices(
      declarations,
      this.manifests.filter(isExpansionSentinel),
      this.choiceScope(declarations, table),
    );
    const requirements = inputRequirements(this.manifests, choices, table, this.moduleDocuments);
    return (this.requirementsMemo = {
      inputs: requirements.inputs,
      dimensions: requirementDimensions(requirements, root, table?.environment ?? []),
    });
  }

  /** Whether a resource's name denotes a type or a value — the rule the naming
   *  check applies to it, so a rename proposes only a name `telo check` accepts. */
  nameLevel(manifest: ResourceManifest): NameLevel {
    const resolveDef = moduleScopedDefResolver<ResourceDefinition>(this.ctx.defs, this.ctx.aliases, this.scopes);
    return levelFor(manifest, resolveDef, manifest.metadata?.module as string | undefined);
  }

  /** The fields a declaration of `kind`, as a file of `module` spells it — the
   *  entry's own when omitted — declares a scope at. */
  scopeFieldsOf(kind: string, module?: string): readonly string[] {
    const { defs, aliases, aliasesByModule } = this.ctx;
    return scopeFieldsOf(defs, { kind, metadata: module === undefined ? undefined : { module } }, aliases, aliasesByModule);
  }

  /** The manifest a `(kind, name)` pair addresses. */
  resourceFor(kind: string | undefined, name: string | undefined): ResourceManifest | undefined {
    return findManifest(this.manifests, kind, name);
  }

  /**
   * The invocation contract of the resource a reference names.
   *
   * The shared resolver, so an editor offering a target's input keys is offering
   * exactly what `telo check` validates that call site against and what the
   * kernel binds at dispatch. Layered instance-first: a resource declaring its
   * own `inputType:` narrows the kind's, which is the common case for a
   * `Telo.Sequence` used as a handler.
   */
  contractFor(ref: ManifestRef, direction: ContractDirection): Record<string, any> | undefined {
    const target = this.resolveRef(ref);
    const definition = ref.kind ? this.definitionFor(ref.kind) : undefined;
    if (!target && !definition) return undefined;
    return resolveContract(
      direction,
      target as Record<string, any> | undefined,
      definition,
      analyzerContractScope(
        this.ctx.defs,
        this.ctx.aliases,
        this.scopes,
        listRequests(this.manifests, { derivedShapes: this.ctx.defs.derivedShapeLookup }),
        judgeWithoutShapes,
      ),
    )?.schema;
  }

  /**
   * The kind, role and contract of `declaration` — one the {@link crossing}
   * reached — as a slot holding it reads them: its kind canonical, resolved in
   * the module declaring it, the input contract the instance's own else its
   * kind's, and the output contract that, else the key set its value slot
   * implies. Undefined when its kind resolves to nothing.
   */
  targetContract(declaration: ResourceManifest):
    | { kind: string; role: string | undefined; inputType?: Record<string, any>; outputType?: Record<string, any> }
    | undefined {
    const scope = analyzerContractScope(
      this.ctx.defs,
      this.ctx.aliases,
      this.scopes,
      // Its contract names what its own module instance declares — an inline
      // shape extracted beside it included.
      listRequests([...this.crossing.declarationsBeside(declaration)], { derivedShapes: this.ctx.defs.derivedShapeLookup }),
      judgeWithoutShapes,
    );
    const module = (declaration.metadata as { module?: string } | undefined)?.module;
    const definition = scope.resolveIn(String(declaration.kind), module);
    if (!definition) return undefined;
    const target = declaration as Record<string, any>;
    // Canonical in the module that wrote it: a named shape the instance names
    // as written, by alias, is the one its own module means.
    const canonical = (resolved: ResolvedContract | undefined): Record<string, any> | undefined => {
      if (!resolved) return undefined;
      const writer = resolved.origin === "instance" ? module : resolved.declaredBy?.metadata?.module;
      return writer === undefined
        ? resolved.schema
        : canonicalShapeSchema(resolved.schema, writer, moduleAliasScope({ module: writer }, this.ctx.aliases, this.ctx.aliasesByModule));
    };
    const inputType = canonical(resolveContract("inputType", target, definition, scope));
    const outputType =
      canonical(resolveContract("outputType", target, definition, scope)) ??
      valueDerivedContract(target, this.ctx.defs.effectiveSchemaOf(definition) as Record<string, any> | undefined, "outputType");
    return {
      kind: `${definition.metadata.module}.${definition.metadata.name}`,
      role: kindRole(definition, scope.resolveDefinition),
      ...(inputType ? { inputType } : {}),
      ...(outputType ? { outputType } : {}),
    };
  }

  /**
   * The known values at `path` of `resource` — keys from its root, a call's
   * argument included (`["inputs", "action"]`) — each with its description,
   * in the order the map declares them: what `x-telo-known-values` on the
   * schema node there names, read as `telo check` reads it for
   * `VALUE_UNKNOWN`. Empty where the node declares none or its map cannot be
   * read.
   */
  knownValuesAt(resource: ResourceManifest, path: readonly (string | number)[]): KnownValue[] {
    const { defs, aliases, aliasesByModule } = this.ctx;
    const module = (resource.metadata as { module?: string } | undefined)?.module;
    const found = this.declarationsByIdentity.get(declarationIdentityKey(resource.kind, resource.metadata?.name, module));
    if (!found) return [];
    const types = this.requestTypes;
    const host = knownValuesHost(types, defs, aliases, aliasesByModule);
    const declaration = found as Record<string, any>;
    const schema = host.schemaOf(declaration);
    const calls = schema
      ? (() => {
          const ctx = callSiteContext(declaration, types, defs, aliases, { ...this.scopes, aliasesByModule }, judgeWithoutShapes);
          return [
            ...slotCallSites(declaration, defs.referenceSites(found, aliases, aliasesByModule), ctx),
            ...stepCallSites(declaration, schema, ctx),
          ]
            .filter((call) => !call.omitted)
            .map((call) => ({ path: call.path, values: call.values, callee: call.invokedManifest, contract: call.contract?.schema }));
        })()
      : [];
    return knownValuesAt(declaration, schema, path, host, calls);
  }

  /**
   * Why the resource `ref` names cannot fill `slot`, by what it RETURNS — one
   * line per definite mismatch against the slot's `x-telo-ref` `outputType`,
   * empty when it can. The verdict `telo check` reports as
   * `REFERENCE_OUTPUT_MISMATCH`, so an editor never offers a target the checker
   * then refuses.
   */
  outputRefusal(slot: RefSlot, ref: ManifestRef): string[] {
    if (!slot.outputType) return [];
    const target = this.resolveRef(ref);
    const definition = ref.kind ? this.definitionFor(ref.kind) : undefined;
    if (!target && !definition) return [];
    const scope = analyzerContractScope(
      this.ctx.defs,
      this.ctx.aliases,
      this.scopes,
      listRequests(this.manifests, { derivedShapes: this.ctx.defs.derivedShapeLookup }),
      judgeWithoutShapes,
    );
    return referenceOutputRefusal(
      slot,
      producedOutputContract(target as Record<string, any> | undefined, definition, scope, this.ctx.defs),
      this.ctx.defs,
    );
  }

  /**
   * The manifest a reference names.
   *
   * An ALIAS narrows before the name does: a flattened set carries every
   * imported library's exported instances, so two libraries exporting a `store`
   * are two manifests with one name. Matching the alias to its target module
   * picks the right one; where the alias resolves to nothing the name alone is
   * used, which is what a local reference needs anyway.
   */
  private resolveRef(ref: ManifestRef): ResourceManifest | undefined {
    if (!ref.name) return undefined;
    const names = manifestNames(this.declaredSet);
    const lookup = referenceLookup({ name: ref.name, ...(ref.bound ? { bound: ref.bound } : {}) }, undefined, () => undefined);
    if (lookup?.by === "bound") return answerLookup(lookup, names);
    const targetModule = ref.alias ? this.ctx.aliases.moduleForAlias?.(ref.alias) : undefined;
    // Several candidates the kind cannot choose between resolve to nothing:
    // typing a call site against the wrong resource's contract is worse than
    // typing it against none.
    return (
      (targetModule ? names.inModule(ref.name, targetModule, importPathThrough(undefined, ref.alias!)) : undefined) ??
      names.resolve(ref.name, undefined) ??
      (ref.kind ? names.resolve(ref.name, undefined, undefined, (m) => m.kind === ref.kind) : undefined)
    );
  }

  private definitionFor(kind: string): ResourceDefinition | undefined {
    const canonical = this.ctx.aliases.resolveKind(kind);
    return this.ctx.defs.resolve(kind) ?? (canonical ? this.ctx.defs.resolve(canonical) : undefined);
  }
}

export type { CelScopeQueryContext, AliasResolver, DefinitionRegistry };

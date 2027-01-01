/**
 * One CEL site judged: what its expressions are typed as and what is refused
 * there, over a {@link CelJudgeWorld}.
 *
 * The world is everything a judgement reads beyond the declaration in hand,
 * built by whoever drives the judging: a configuration's analysis builds it
 * from its whole set; a key's environment from what the key covers. It holds
 * no manifest list — a builder that reads another declaration asks for it by
 * request (`declaration-requests.ts`), so an environment covering less than
 * the whole set can refuse what it does not hold instead of answering a scan
 * over a subset.
 *
 * Browser-safe.
 */
import { isUntrustedJudgement, isJudgedDeclaration } from "./judged-declaration.js";
import { chainReadsTimeVarying, createdPerScopeRun } from "./clock-root.js";
import { rootMemberReads, rootReferences, type CelEnvironment, type CelNode, type CelType, type RootMemberRead, type SchemaDependency } from "@telorun/cel";
import type { ResourceDefinition, ResourceManifest } from "@telorun/sdk";
import { OBSERVED_STATE_KEY } from "@telorun/sdk";
import {
  CEL_ENGINE,
  celExpressionsOf,
  defaultRegistry,
  extractAccessChains,
  makeTaggedSentinel,
  PATH_ENGINE,
  pathChainOfSource,
  plainChainOf,
} from "@telorun/templating";
import type { AccessorProblem } from "./accessor-binding.js";
import { accessorFields, accessorProblems, misplacedPathMessage, readsOnlySelf } from "./accessor-binding.js";
import { isDelegatedExpression } from "./delegated-binding.js";
import { unsuppliedFunctionReason } from "./cel-environment-document.js";
import type { AliasResolver } from "./alias-resolver.js";
import { unknownTagMessage } from "./document-tag-refusal.js";
import { auditFlagsOf, renderChain } from "./callable-flags.js";
import { IMPORT_INPUT_REPAIR, buildCelEnvironment, parseCelSource, valueBrandHint } from "./cel-environment.js";
import { delegatedLoopBindings } from "./delegated-scope.js";
import { unrunStepReadMessage } from "./step-run-order.js";
import { chainNodeOf, slotOriginsOf, type SlotOrigin } from "./cel-slot-origin.js";
import { forwardedSchemaOf } from "./cel-schema-node.js";
import { accessChains, readSourcesOf } from "./cel-access-chains.js";
import { siteReadsOf, LOCATION_SEPARATOR,
  sourcesAt, type CelScopeResolver, type CelSiteRef, type ReferrerLink, type ReferrerVariant } from "./cel-scope.js";
import { inheritsAfterCreation } from "./context-undeclared-roots.js";
import { misplacedReadMessage, withheldResourcesReason } from "./need-hint.js";
import { withheldMessage, withheldNodes, withheldOnChain, withheldReason, type WithheldNode } from "./context-withheld.js";
import { reportCelSiteJudgement } from "./cel-site-judgements.js";
import type { CelOccurrenceFacts } from "./cel-site-solve.js";
import type { DefinitionRegistry } from "./definition-registry.js";
import {
  celEvalModeAt,
  stepBodyAt,
  kindCelEvalSites,
  NO_CEL_EVAL_SITES,
  type CelEvalMode,
  type CelEvalSites,
  type NamedShapeLookup,
} from "./eval-paths.js";
import { isForwardedDeclaration } from "./forwarded-declaration.js";
import { isEntryOwned } from "./entry-ownership.js";
import { isOwnCheckAlone, ownCheckAlone, readingThroughCalls } from "./own-check-finding.js";
import { isTypeLevelName } from "./identifier-name.js";
import { expandedAtTemplateInit } from "./template-body-lookup.js";
import { isSelfForward } from "./template-self-forward.js";
import { readsSelfView, undeclaredSelfFieldClause, undeclaredSelfMembers } from "./template-self-view.js";
import { templateBodyEntryHolding, withTemplateSelf } from "./template-body.js";
import { KERNEL_GLOBAL_NAMES, type KernelGlobalsIndex } from "./kernel-globals.js";
import { isKindDocument } from "./kind-declaration.js";
import { isKindExample } from "./kind-example.js";
import { moduleCallNamesOf } from "./module-call-names.js";
import type { FunctionReader } from "./module-function-index.js";
import { isModuleKind } from "./module-kinds.js";
import { isRecordingReads, recordRead } from "./read-ledger.js";
import type { CelSiteEvent } from "./manifest-visitor.js";
import type { TemplateBodyResources } from "./template-body-resources.js";
import { isObservedMappingPath } from "./observed-state-mapping.js";
import type { AnalysisDiagnostic } from "./types.js";
import { DiagnosticSeverity } from "./types.js";
import { unboundCallReason } from "./unbound-call-site.js";
import { moduleCallDiagnostics } from "./validate-module-calls.js";
import { labelledAs, quoteData, quotingPath, quotingPaths } from "./quoted-place.js";
import { neverRunCandidate, neverRunFinding } from "./observed-state-never-run.js";
import { scopedMemberId } from "./node-identity.js";
import type { StartedDeclarations } from "./started-declarations.js";
import { stampedIn } from "./analysis-families.js";
import {
  observedStateRead,
  reportsFromInit,
  type AnalyzedResource,
  type observedStateNames,
  type ScopedObservedResources,
} from "./validate-observed-state.js";
import { messageLead } from "./declaration-label.js";
import { printedKindOf } from "./kind-spelling.js";
import { unmarkedBindingsAbsentAtCompile } from "./context-eval.js";

const SOURCE = "telo-analyzer";

/** What a judgement reads beyond the declaration in hand. It holds no list of
 *  manifests: whatever another declaration contributes reaches it already
 *  built, or by request through the scope rule (`celScope`). */
export interface CelJudgeWorld {
  readonly celScope: CelScopeResolver;
  readonly defs: DefinitionRegistry;
  readonly aliases: AliasResolver;
  readonly rootModules: ReadonlySet<string>;
  /** A named shape by its id. */
  readonly shapes: NamedShapeLookup;
  readonly kernelGlobals: KernelGlobalsIndex;
  /** The names a call's receiver may be, per declaring module. */
  readonly moduleCallNames: ReadonlyMap<string, ReadonlySet<string>>;
  readonly moduleFunctions: FunctionReader;
  /** What each resource a `resources.…` read can name reports, by key. */
  readonly observedState: ReadonlyMap<string, AnalyzedResource>;
  readonly observedNames: ReturnType<typeof observedStateNames>;
  readonly scopedResources: ScopedObservedResources;
  readonly bodyResources: TemplateBodyResources;
  /** Every name a scope declares a member under. */
  readonly scopedMemberNames: ReadonlySet<string>;
  /** Whether any declaration reports observed state. */
  readonly reportsObservedState: boolean;
  /** The declaration each `resources.…` read the index holds resolves to, by
   *  its key — what a start of it is matched by. */
  readonly observedIds: ReadonlyMap<string, string>;
  /** What the run starts, by declaration, read on first ask — read by
   *  `OBSERVED_STATE_NEVER_RUN` alone, and absent in a key's environment, which
   *  emits a candidate the graph's cover decides instead. */
  readonly started?: () => StartedDeclarations;
  /** Whether a forwarded expression is checked at its entry's view instead. */
  readonly forwardViews?: { defersCel(manifest: ResourceManifest, path: string): boolean };
  readonly textLanguages: { langOf(manifest: ResourceManifest): string | null };
  /** How the nested kind of a template body's entry evaluates a field. */
  bodyEvalModeAt(host: ResourceManifest, path: string): CelEvalMode | null | undefined;
  /** Whether the kind of the template body's entry at `path` hands its values
   *  on — a templated kind's or a base child's — rather than to a controller. */
  bodyHandsOn(host: ResourceManifest, path: string): boolean;
  /** What `CEL_UNKNOWN_FIELD` adds for a `resources.<name>` the record lacks. */
  scopeMemberClause(m: ResourceManifest, path: string, message: string): string;
  /** The schema a resource of this kind is validated against. */
  validationSchemaFor(definition: ResourceDefinition): Record<string, any>;
  /** Handed every schema node each check read, where a caller asks. */
  readonly onSchemaDependencies?: (dependencies: readonly SchemaDependency[]) => void;
}

/** The fields of `T` that could carry a list of manifests. */
export type ManifestListFields<T> = {
  [K in keyof T]-?: T[K] extends readonly ResourceManifest[]
    ? K
    : readonly ResourceManifest[] extends T[K]
      ? K
      : never;
}[keyof T];

/** The judge's input holds no manifest list: adding one fails compilation here. */
const holdsNoManifestList: [ManifestListFields<CelJudgeWorld>] extends [never] ? true : false = true;
void holdsNoManifestList;

const KERNEL_GLOBALS: ReadonlySet<string> = new Set(KERNEL_GLOBAL_NAMES);

/** The fields of a kind document holding values rather than declaring them. */
const TEMPLATE_VALUE_FIELDS: ReadonlySet<string> = new Set([
  "resources",
  "invoke",
  "run",
  "provide",
  "mount",
  "targets",
  "inputs",
  "result",
  "base",
]);

/** What one judgement of a CEL site found about its value. */
export interface CelSiteFacts {
  /** The value's type as it prints, for a message. */
  type?: string;
  /** The type itself: what a reader branching on the type reads. */
  checkedType?: CelType;
  literal?: string;
  produced?: Record<string, any>;
  /** Every place the value may come from, in written order. */
  origins?: readonly SlotOrigin[];
  /** Whether the expression reads a value that varies with time. */
  timeVarying?: true;
}

/** What each expression of a set was typed as, by declaration and path. */
export type CelFactMaps = Pick<
  CelJudge,
  | "typeByPath"
  | "checkedTypeByPath"
  | "sourceByPath"
  | "literalByPath"
  | "sourceSchemaByPath"
  | "originsByPath"
  | "timeVaryingByPath"
  | "variantFacts"
>;

/** No expression's facts yet. */
export function emptyCelFactMaps(): CelFactMaps {
  return {
    typeByPath: new Map(),
    checkedTypeByPath: new Map(),
    sourceByPath: new Map(),
    literalByPath: new Map(),
    sourceSchemaByPath: new Map(),
    originsByPath: new Map(),
    timeVaryingByPath: new Map(),
    variantFacts: new Map(),
  };
}

/** Record what a site's key found for the expression at `path` of `m`. */
export function replayCelFacts(
  maps: CelFactMaps,
  m: ResourceManifest,
  path: string,
  facts: CelOccurrenceFacts | undefined,
): void {
  if (!facts) return;
  const put = <V>(byManifest: Map<ResourceManifest, Map<string, V>>, value: V | undefined) => {
    if (value === undefined) return;
    let byPath = byManifest.get(m);
    if (!byPath) byManifest.set(m, (byPath = new Map()));
    byPath.set(path, value);
  };
  put(maps.typeByPath, facts.type);
  put(maps.checkedTypeByPath, facts.checkedType);
  put(maps.sourceByPath, facts.type !== undefined ? facts.source : undefined);
  put(maps.literalByPath, facts.literal);
  put(maps.sourceSchemaByPath, facts.produced);
  put(maps.originsByPath, facts.origins as readonly SlotOrigin[] | undefined);
  put(maps.timeVaryingByPath, facts.timeVarying);
  put(maps.variantFacts, facts.variants as ReadonlyArray<CelSiteFacts & { label: string | undefined }> | undefined);
}

/** The judgement of the CEL sites of one declaration after another: each
 *  declaration entered, then its expressions judged. */
export class CelJudge {
  /** What each judged expression was typed as, by declaration and path. */
  readonly typeByPath = new Map<ResourceManifest, Map<string, string>>();
  /** The type itself of each judged expression, beside its text. */
  readonly checkedTypeByPath = new Map<ResourceManifest, Map<string, CelType>>();
  /** The expression's source, for what its text alone decides. */
  readonly sourceByPath = new Map<ResourceManifest, Map<string, string>>();
  /** The string an expression is a literal of, as the engine parsed it. */
  readonly literalByPath = new Map<ResourceManifest, Map<string, string>>();
  /** The schema an expression RESOLVES TO, beside the CEL type it carries. */
  readonly sourceSchemaByPath = new Map<ResourceManifest, Map<string, Record<string, any>>>();
  /** Where each expression's value may come from, as the slot fit reads it. */
  readonly originsByPath = new Map<ResourceManifest, Map<string, readonly SlotOrigin[]>>();
  /** The expressions reading a value that varies with time. */
  readonly timeVaryingByPath = new Map<ResourceManifest, Map<string, true>>();
  /** What a site judged under several referrer typings found under each. */
  readonly variantFacts = new Map<
    ResourceManifest,
    Map<string, ReadonlyArray<CelSiteFacts & { label: string | undefined }>>
  >();

  /** The `steps` schema the entered declaration's expressions are typed
   *  against, read back by the step-inputs check. */
  stepContextSchema: Record<string, any> | undefined;
  errorScopes: ReadonlyMap<string, Record<string, any>> = new Map();
  /** Where the entered declaration's kind evaluates its values. */
  sites: CelEvalSites = NO_CEL_EVAL_SITES;
  /** Whether the non-eval-field rule applies to the entered declaration. */
  ruleApplies = false;
  /** Whether the entered declaration's kind is declared in the entry's own
   *  modules, where its author can annotate a field. */
  ownKind = false;
  /** The author-facing schema of the entered declaration. */
  unboundSchema: Record<string, any> | undefined;
  /** The entered declaration's accessor fields, by concrete path, each with
   *  why its value cannot stay. */
  accessorsByPath = new Map<string, AccessorProblem[]>();

  constructor(private readonly world: CelJudgeWorld) {}

  /** Establish the per-declaration half of the judgement. */
  enterResource(m: ResourceManifest, definition: ResourceDefinition | undefined): void {
    const w = this.world;
    w.celScope.enterResource(m, definition);
    // Read back rather than recomputed: the step-inputs check has to see the
    // same `steps` schema this resource's expressions are typed against.
    this.stepContextSchema = w.celScope.stepContextSchema;
    this.errorScopes = w.celScope.errorContextScopes;
    this.unboundSchema = definition ? w.validationSchemaFor(definition) : undefined;
    // The non-eval-field check applies to resource instances and to the module
    // documents, whose evaluated fields their built-in schema annotates; the
    // other structural kinds (kind documents, `Telo.Import`) carry CEL the
    // kernel evaluates by other rules. The role is the nearest along `extends`.
    const effective = w.defs.effectiveKindOf(definition);
    const role = effective?.role;
    const schema = effective ? effective.schema : definition?.schema;
    this.ruleApplies =
      !!schema && role !== undefined && (role !== "Telo.Template" || isModuleKind(m.kind as string));
    this.ownKind = definition !== undefined && w.rootModules.has(definition.metadata?.module as string);
    // The INHERITANCE-RESOLVED schema, not the kind's own: without `base:`, an
    // `extends` child is authored against merge(parent, own), so a CEL-bearing
    // field the parent declares is a legal field on the child and the kernel
    // expands it. A `Telo.Provider`'s fields are implicitly compile-eval, and
    // a base-form child's own fields are too (`implicitEvalSites`).
    this.sites = this.ruleApplies ? kindCelEvalSites(definition!, w.defs, w.shapes) : NO_CEL_EVAL_SITES;
    // An accessor field holds a plain chain or a literal; a chain rooted at a
    // name the field does not bind is left to the expression's own verdict.
    this.accessorsByPath = new Map();
    if (this.ruleApplies) {
      for (const field of accessorFields(m as Record<string, unknown>, this.sites)) {
        this.accessorsByPath.set(field.path, accessorProblems(field));
      }
    }
  }

  /** Whether a `!path` at `path` of `m`, where no accessor field is, is judged
   *  here: a value handed on — a wrapper's, inside a body — is judged where it
   *  ends up, and a kind's schema only describes values. */
  private pathResolvedByNobody(m: ResourceManifest, path: string): boolean {
    if (pathCrossesNestedResource(m, path) && !isKindDocument(m)) return false;
    if (!isKindDocument(m)) return this.ruleApplies || isModuleKind(m.kind as string) || m.kind === "Telo.Import";
    const field = path.split(/[.[]/, 1)[0]!;
    if (!TEMPLATE_VALUE_FIELDS.has(field)) return false;
    const mode = this.world.bodyEvalModeAt(m, path);
    return mode !== null || !this.world.bodyHandsOn(m, path);
  }

  /**
   * Record what the site being judged reads of other declarations: the bindings
   * its expressions name as they are typed there — whatever derived each — and
   * what every `resources.<name>` it reads publishes. The module's own inputs,
   * needs and identity are its document's.
   */
  private recordSiteReads(
    m: ResourceManifest,
    path: string,
    trees: readonly CelNode[],
    context: Record<string, any> | null,
    atCreation: boolean,
  ): void {
    const bindings = (context?.properties ?? {}) as Record<string, Record<string, any> | undefined>;
    const typed: Record<string, unknown> = {};
    for (const root of new Set(trees.flatMap(rootReferences))) {
      if (!KERNEL_GLOBALS.has(root) && bindings[root] !== undefined) typed[root] = bindings[root];
    }
    if (Object.keys(typed).length > 0) recordRead(undefined, "scope", typed);
    for (const [root, name, member] of trees.flatMap(extractAccessChains)) {
      if (root !== "resources") continue;
      const readings = bindings.resources;
      if (name === undefined) {
        recordRead(undefined, "reading", readings, atCreation);
        continue;
      }
      const reading = readings?.properties?.[name];
      const { observedIds } = this.world;
      const exported =
        member === undefined
          ? [...observedIds].flatMap(([key, id]) => (key.startsWith(`${name}.`) ? [id] : []))
          : (observedIds.get(`${name}.${member}`) ?? []);
      for (const id of [exported].flat()) recordRead(id, "reading", reading, atCreation);
      const published = this.world.celScope.publishedAs(m, path, name);
      if (published) recordRead(published, "reading", reading, atCreation);
    }
  }

  /** What a judged occurrence was typed as. */
  factsAt(m: ResourceManifest, path: string, source: string): Omit<CelOccurrenceFacts, "layout"> {
    const variants = this.variantFacts.get(m)?.get(path);
    return {
      source,
      type: this.typeByPath.get(m)?.get(path),
      checkedType: this.checkedTypeByPath.get(m)?.get(path),
      literal: this.literalByPath.get(m)?.get(path),
      produced: this.sourceSchemaByPath.get(m)?.get(path),
      origins: this.originsByPath.get(m)?.get(path),
      ...(this.timeVaryingByPath.get(m)?.get(path) ? { timeVarying: true as const } : {}),
      ...(variants ? { variants } : {}),
    };
  }

  /**
   * Judge one CEL occurrence of the entered declaration into `diagnostics`:
   * `all` of it; in a key's environment (`site`), everything, a status read
   * whose producer must be started as a candidate the call graph's cover
   * decides. `counted` names the site and key counted.
   */
  judge(
    e: CelSiteEvent,
    part: "all" | "site",
    diagnostics: AnalysisDiagnostic[],
    counted?: { readonly site: string; readonly key: string },
  ): void {
    const w = this.world;
    const m = e.source;
    const resource = { kind: m.kind, name: m.metadata?.name as string };
    const filePath = (m.metadata as { source?: string } | undefined)?.source;
    const { expr, path, engineName, matchedScope } = e;
    // A `!path` holds one chain and no expression the kernel evaluates.
    const isPath = engineName === PATH_ENGINE;
    const expressions = isPath ? [expr] : celExpressionsOf(engineName, expr);

    // A kind's example is text: its engine and its syntax, in its own module.
    if (isKindExample(m, path)) {
      reportCelSiteJudgement({ site: counted?.site, key: counted?.key });
      if (!isEntryOwned(m, w.rootModules)) return;
      const engine = defaultRegistry().get(engineName);
      if (!engine) diagnostics.push(unknownEngineDiagnostic(m, engineName, { resource, filePath, path }));
      for (const f of engine?.analyze(expr, { celEnv: exampleEnvironment() }).diagnostics ?? []) {
        if (f.code === "CEL_SYNTAX_ERROR") diagnostics.push(syntaxErrorDiagnostic(f.message, { resource, filePath, path }));
      }
      return;
    }

    // A forwarded expression is checked once, where it is evaluated: at the
    // entry's view unless this kind evaluates it at compile time.
    if (w.forwardViews?.defersCel(m, path)) return;
    // A module doc's inline `imports:` map is the expression its desugared
    // `Telo.Import` carries, judged there in the import's config-only scope.
    if (isModuleKind(m.kind as string) && path.startsWith("imports.")) return;

    // An accessor field is typed like any CEL leaf and never evaluated.
    // Only a plain chain written AS the field's value reaches the checker;
    // anything else there is already reported for the resource.
    const evalMode = this.ruleApplies ? celEvalModeAt(this.sites, path) : undefined;
    const accessor = evalMode === "accessor";
    const accessorVerdict = accessor ? this.accessorsByPath.get(path) : undefined;
    const bodyMode = w.bodyEvalModeAt(m as unknown as ResourceManifest, path);
    const delivered = accessor || bodyMode === "accessor" ? "accessor" : bodyMode === "delegated" ? "delegated" : undefined;
    // A `!path` names a place for whoever resolves the field: it stands only
    // where an accessor field's value does, a template body's entry's included.
    if (isPath && delivered !== "accessor") {
      if (this.pathResolvedByNobody(m, path)) {
        diagnostics.push({
          severity: DiagnosticSeverity.Error,
          code: "PATH_OUTSIDE_ACCESSOR",
          source: SOURCE,
          message: `${messageLead(m, resource.name)}${misplacedPathMessage(path, expr)}`,
          data: { resource, filePath, path },
        });
      }
      return;
    }
    if (isPath && !pathChainOfSource(expr)) return;
    // What a template body's entry reads off `self` alone is written into it
    // before it is created, so it is no expression handed on.
    const writtenEarlier =
      delivered === "delegated" &&
      readsOnlySelf({ engine: engineName, source: expr }) &&
      expandedAtTemplateInit({ tag: engineName, source: expr });
    const siteMode: CelEvalMode | undefined = writtenEarlier ? undefined : (delivered ?? evalMode ?? undefined);
    // A body entry's field evaluated when the entry is created reads no root
    // bound where the entry is placed, as a consumer's own does not.
    const createdOnce = (siteMode ?? bodyMode) === "compile";
    if (accessor && (!accessorVerdict || accessorVerdict.some((p) => p.unboundRoot === undefined))) {
      return;
    }

    // A delegated field hands on one expression: a tag building another value
    // out of the expressions it holds has nobody to build it.
    if (
      siteMode === "delegated" &&
      expressions.length > 0 &&
      !isDelegatedExpression({ engine: engineName, source: expr })
    ) {
      diagnostics.push({
        severity: DiagnosticSeverity.Error,
        code: "CEL_IN_NON_EVAL_FIELD",
        source: SOURCE,
        ...quotedAt(
          `${messageLead(m, resource.name)}'!${engineName}' at '`,
          `' is never evaluated — the field is delegated, and whoever evaluates it evaluates one expression. Write '!cel' or '!interpolate'.`,
          { resource, filePath, path },
        ),
      });
      return;
    }

    // A tag holding CEL (`!cel`, `!interpolate`, `!sql`) in a field with no
    // `x-telo-eval` / `x-telo-context` is never evaluated — the runtime
    // reads it as a literal (e.g. a `concurrency` `!cel` that silently
    // degraded to a sparse `[null, …]`). Flag it rather than letting it
    // pass as valid CEL. Inline resources (resource-wide invocation
    // context) carry CEL the kernel evaluates.
    if (
      expressions.length > 0 &&
      w.celScope.invocationContextSchema === undefined &&
      evalMode === null &&
      !pathCrossesNestedResource(m, path)
    ) {
      diagnostics.push({
        severity: DiagnosticSeverity.Error,
        code: "CEL_IN_NON_EVAL_FIELD",
        source: SOURCE,
        ...quotedAt(
          `${messageLead(m, resource.name)}CEL at '`,
          this.ownKind && stepBodyAt(this.sites, path) === undefined
            ? `' is never evaluated — the field has no x-telo-eval / x-telo-context annotation, so its value is read as a literal. Annotate the field as a CEL slot or remove the !${engineName} tag.`
            : `' is never evaluated — the field is read as written. Write a literal in place of the !${engineName} tag.`,
          { resource, filePath, path },
        ),
      });
      return;
    }

    // Observed state exists only once its producer has started, so a path
    // through `.status` is illegal in a field that resolves at startup —
    // and a resource nothing can start reports nothing, ever. A Provider
    // is the exception to both: it reports from `init()`.
    const observedReads = expressions
      .filter((x) => x.includes(OBSERVED_STATE_KEY))
      .flatMap((x) => celAccessChains(x, moduleCallNamesOf(w.moduleCallNames, m)))
      .flatMap((chain) => {
        const read = observedStateRead(chain);
        return read ? [{ chain, read }] : [];
      });
    // A template body's entries report observed state of their own. A
    // definition's `observed:` is judged with its dispatch (`OBSERVED_STATE_NEVER_RUN`
    // over the body's reach) by the kind-document stage.
    const observedMapping = m.kind === "Telo.Definition" && isObservedMappingPath(path);
    if (observedReads.length > 0 && !observedMapping && (m.kind === "Telo.Definition" || w.reportsObservedState)) {
      for (const { chain, read } of observedReads) {
        // An import's exported instance is indexed under `<Alias>.<name>`,
        // the two-level shape it publishes under, so a cross-module read
        // is checked exactly like a local one. A bare name is what the CEL
        // `resources` record holds at this path: a member of the one scope
        // whose run evaluates the field, else a module-level resource — a
        // bare name read inside a dependency's own manifest naming that
        // dependency's.
        let reported: ReturnType<CelJudgeWorld["scopedResources"]["member"]>;
        let sibling: ReturnType<CelJudgeWorld["bodyResources"]["entry"]>;
        /** The declaration the read resolves to. */
        let declaration: string | undefined;
        if (read.alias) {
          reported = w.observedState.get(`${read.alias}.${read.name}`);
          declaration = w.observedIds.get(`${read.alias}.${read.name}`);
        } else {
          const site = w.scopedResources.at(m as unknown as ResourceManifest, path);
          // A sibling of a template body shadows the module's resource of
          // that name.
          sibling = w.bodyResources.entry(m as unknown as ResourceManifest, path, read.name);
          const member = sibling || !site ? undefined : w.scopedResources.member(site, read.name);
          const located =
            sibling || member
              ? undefined
              : (isForwardedDeclaration(m) ? w.observedNames.forwarded : w.observedNames.local).resolve(
                  read.name,
                  m.metadata?.module as string | undefined,
                );
          reported = sibling ?? member ?? located?.resource;
          declaration = member ? scopedMemberId(site!, member.kind, read.name) : located?.id;
          // A scope member the record does not hold here is
          // `CEL_UNKNOWN_FIELD`'s alone.
          if (!reported && w.scopedMemberNames.has(read.name)) continue;
        }

        // A Provider reports from `init()`, which completes before any
        // reader of it is created — so its status exists at startup and
        // needs nothing to start it. An unresolved target is no Provider.
        if (reportsFromInit(reported?.role)) continue;

        if ((evalMode ?? w.bodyEvalModeAt(m as unknown as ResourceManifest, path)) === "compile") {
          diagnostics.push({
            severity: DiagnosticSeverity.Error,
            code: "OBSERVED_STATE_IN_STARTUP_FIELD",
            source: SOURCE,
            ...quotedAt(
              `${messageLead(m, resource.name)}'`,
              `' is resolved once at startup, so '${chain.join(".")}' does not exist yet — '${read.name}' reports it only while the application is running. Read reported values where the call happens: a step's inputs:, a request's url, a route handler, or a returns: expression.`,
              { resource, filePath, path },
            ),
          });
          continue;
        }

        // Nothing in the call graph starts a body's entries.
        if (reported && !sibling && declaration !== undefined) {
          const candidate = neverRunCandidate(
            {
              declaration,
              name: read.name,
              lead: messageLead(m, resource.name),
              startName: read.alias ? `${read.alias}.${read.name}` : read.name,
              field: read.field ?? OBSERVED_STATE_KEY,
            },
            { resource, filePath, path },
          );
          if (part === "site") diagnostics.push(candidate);
          else {
            const started = w.started?.();
            if (!started) throw new Error("internal: a status read is judged for what starts it with nothing read of what starts.");
            if (!started.starts(declaration)) {
              diagnostics.push(stampedIn("observedStateNeverRun", neverRunFinding(candidate, started.wordingOf(read.name, declaration))));
            }
          }
        }
      }
    }

    const trees = expressions.flatMap((x) => parseCelSource(x, moduleCallNamesOf(w.moduleCallNames, m))?.root ?? []);
    for (const read of w.celScope.unrunStepReadsAt(m, path, trees)) {
      diagnostics.push({
        severity: DiagnosticSeverity.Error,
        code: "STEP_RESULT_UNAVAILABLE",
        source: SOURCE,
        message: `${messageLead(m, resource.name, engineName)}${unrunStepReadMessage(read)}`,
        data: { resource, filePath, path },
      });
    }
    const siteRef: CelSiteRef = {
      source: m,
      path,
      contextSchema: e.contextSchema,
      matchedScope,
      ...(e.contexts ? { contexts: e.contexts } : {}),
      mode: siteMode,
      ...(createdOnce ? { createdOnce } : {}),
      reads: siteReadsOf(readSourcesOf(engineName, expr), moduleCallNamesOf(w.moduleCallNames, m)),
    };
    const delegated = siteMode === "delegated";
    // A binding typed from the resource's referrers may take several
    // types; the site is judged once per distinct one.
    const variants = w.celScope.siteVariants(siteRef);
    const judgeUnder = (
      variant: ReferrerVariant | undefined,
      diagnostics: AnalysisDiagnostic[],
      primary: boolean,
      facts: CelSiteFacts,
    ): void => {
      const engine = defaultRegistry().get(isPath ? CEL_ENGINE : engineName);
      if (!engine) {
        // No registered engine owns this tag — the expression would go
        // entirely unanalyzed. Surface it rather than skipping silently.
        diagnostics.push(unknownEngineDiagnostic(m, engineName, { resource, filePath, path }));
        return;
      }
      // The engine type-checks, so it gets the environment typed for THIS
      // path — not the bare base one. Both halves come from the one scope
      // rule, which is what makes the IDE's answer and this check the same
      // answer rather than two that agree today.
      const {
        env: typedEnv,
        contextSchema: effectiveContext,
        moduleNames: siteModuleNames,
        moduleCallType,
        moduleCallResult,
        moduleCallFlags,
        moduleFunction,
        chainSchema,
        withheldBindings,
        assumptions,
        rootsDeclared,
        delegatedTo,
      } = w.celScope.scopeFor({ ...siteRef, ...(variant ? { variant } : {}) });

      reportCelSiteJudgement({
        site: counted?.site,
        key: counted?.key,
      });
      const result = engine.analyze(expr, {
        celEnv: typedEnv,
        // A call whose receiver is one of these resolves to a module
        // function: it is not classified against the catalog, its
        // determinism is not the catalog's, and its receiver is not a root
        // identifier. It types as its callee's declared result, which the
        // environment reads to full depth.
        moduleNames: siteModuleNames,
        moduleCallType,
        // Each module call carries its callee's derived flags, so the
        // policies below read `deterministic === false` for a module call as
        // they do for a catalog one.
        moduleCallFlags: auditFlagsOf(moduleCallFlags),
        // `scopeFor` registers every kernel global (none in a parameter scope,
        // which replaces them) and every name the site's context declares —
        // a template body entry's the nested kind's, with `self` — so a root
        // this environment does not know is one nothing puts in scope; it says
        // where that does not hold. Below a nested inline `{ kind }` the CEL is
        // that declaration's, analyzed again in its own scope as the resource
        // it was extracted into; a body entry is the one declaration judged in
        // place.
        rootsDeclared: rootsDeclared && !crossesNestedDeclaration(m, path),
        // Which bare names could be a module: the naming rule, which the
        // engine does not own. A module name and an import alias are
        // type-level, so a lowercase receiver is a misspelled value and the
        // `imports:` repair would be advice for a different mistake.
        couldNameModule: isTypeLevelName,
        // The step guards enclosing the site hold or fail on the way to it.
        ...(assumptions ? { assumptions } : {}),
        ...(w.onSchemaDependencies ? { schemaDependencies: true } : {}),
      });
      if (w.onSchemaDependencies) w.onSchemaDependencies(result.schemaDependencies ?? []);
      if (isRecordingReads()) {
        this.recordSiteReads(m, path, trees, effectiveContext, (siteMode ?? bodyMode) === "compile" || (isKindDocument(m) && /^base\b/.test(path)) || isModuleKind(m.kind as string));
        for (const call of result.calls) {
          const callee = call.moduleCall ? moduleFunction(call.name) : undefined;
          if (callee) recordRead(callee.manifest, "signature", { params: callee.params, returns: callee.returns });
        }
      }

      // A bare `self.<path>` in a template body is navigated, never evaluated:
      // it hands the value through as the instance holds it, so it has no CEL
      // type of its own for a slot to be judged by.
      const navigated = isBodySelfForward(m, path, engineName, expr);
      if (result.type !== undefined && !navigated) {
        facts.type = result.type;
        if (result.checkedType !== undefined) facts.checkedType = result.checkedType;
      }
      if (result.type !== undefined && !navigated && primary) {
        let byPath = this.typeByPath.get(m);
        if (!byPath) this.typeByPath.set(m, (byPath = new Map()));
        byPath.set(path, result.type);
        if (result.checkedType !== undefined) {
          let checked = this.checkedTypeByPath.get(m);
          if (!checked) this.checkedTypeByPath.set(m, (checked = new Map()));
          checked.set(path, result.checkedType);
        }
        let sources = this.sourceByPath.get(m);
        if (!sources) this.sourceByPath.set(m, (sources = new Map()));
        sources.set(path, expr);
        if (result.stringLiteral !== undefined) {
          facts.literal = result.stringLiteral;
          let literals = this.literalByPath.get(m);
          if (!literals) this.literalByPath.set(m, (literals = new Map()));
          literals.set(path, result.stringLiteral);
        }
      }

      // What the value is read from, for the slot fit and the type-argument
      // check: every origin of the checked result, each with the schema node
      // the engine read it from where it is an instance of one. A plain
      // chain's one located origin is also the schema it forwards.
      // A navigated forward hands the value through as the instance holds
      // it, so only the node it is read from says what that value is.
      const read = result.origins
        ? slotOriginsOf(expr, result.origins, {
            chainSchema,
            moduleNames: siteModuleNames,
            callResult: moduleCallResult,
            resolveRef: w.shapes,
          })
        : undefined;
      const origins = !navigated
        ? read
        : read?.every((origin) => origin.node !== undefined)
          ? read.map(({ text, type, typeName, node }) => ({ text, ...(type ? { rootType: type } : {}), typeName, node }))
          : undefined;
      if (origins) {
        facts.origins = origins;
        if (primary) {
          let byPath = this.originsByPath.get(m);
          if (!byPath) this.originsByPath.set(m, (byPath = new Map()));
          byPath.set(path, origins);
        }
      }
      // A read reaching a value whose type varies with time, for the durable
      // regions that must not re-read one; a delegated read is its evaluator's.
      if (
        !delegated &&
        celExpressionsOf(engineName, expr).some((expression) =>
          accessChains(expression, siteModuleNames).some((read) => chainReadsTimeVarying(read, effectiveContext)),
        )
      ) {
        facts.timeVarying = true;
        if (primary) {
          let byPath = this.timeVaryingByPath.get(m);
          if (!byPath) this.timeVaryingByPath.set(m, (byPath = new Map()));
          byPath.set(path, true);
        }
      }
      const chain = isPath ? expr.trim() : plainChainOf(makeTaggedSentinel(engineName, expr));
      if (chain) {
        // A forward carries its node read where it sits in its document.
        const located = !navigated && result.origins?.length === 1 ? result.origins[0]!.schemaNode : undefined;
        const produced = located ? (forwardedSchemaOf(located) ?? chainNodeOf(origins ?? [])) : origins ? chainNodeOf(origins) : chainSchema(chain);
        if (produced) facts.produced = produced;
        if (produced && primary) {
          let byPath = this.sourceSchemaByPath.get(m);
          if (!byPath) this.sourceSchemaByPath.set(m, (byPath = new Map()));
          byPath.set(path, produced);
        }
      }

      // What each module call reaches, and whether the call fits it — the
      // kernel's binding refusals and the signature checks. A module doc's
      // inline `imports:` map is the same expression its desugared
      // `Telo.Import` carries — the resource the kernel creates — so it is
      // judged there, once. An expression below a nested declaration is
      // that declaration's, evaluated where IT is created, so the enclosing
      // field's unbound-calls annotation does not reach it.
      if (!(isModuleKind(m.kind as string) && path.startsWith("imports."))) {
        const unboundReason = delegatedTo !== undefined
          ? `the expression is delegated to \`${delegatedTo}\`, which evaluates it where no module's functions are bound`
          : isUntrustedJudgement(m)
            ? "the declaration is a stored document, whose expressions call no module's functions"
            : pathCrossesNestedResource(m, path)
            ? undefined
            : unboundCallReason(this.unboundSchema, path);
        diagnostics.push(
          ...moduleCallDiagnostics(
            {
              manifest: m as unknown as ResourceManifest,
              resource,
              filePath,
              path,
              calls: result.calls,
              chainSchema,
              resolveRef: w.shapes,
              ...(unboundReason !== undefined ? { unboundReason } : {}),
              lang: w.textLanguages.langOf(m as unknown as ResourceManifest),
            },
            w.moduleFunctions,
          ),
        );
      }

      // A catalog function belongs to a library its evaluator supplies or not.
      const environment = delegatedTo === undefined ? undefined : w.defs.environment(delegatedTo);
      if (environment) {
        for (const name of new Set(result.calls.filter((call) => !call.moduleCall).map((call) => call.name))) {
          const reason = unsuppliedFunctionReason(name, environment);
          if (reason === undefined) continue;
          diagnostics.push({
            severity: DiagnosticSeverity.Error,
            code: "FUNCTION_CALL_UNBOUND",
            source: SOURCE,
            message: `${messageLead(m, resource.name)}${reason}.`,
            data: { resource, filePath, path },
          });
        }
      }

      // A non-deterministic call in a compile-eval field is baked once at
      // load: `nowIso()` there freezes at boot. Sometimes that is the
      // intent (a boot timestamp, a run id), so it warns rather than
      // blocking. The engine reports which calls re-evaluate; the eval mode
      // is manifest policy and stays here.
      // A `with:` member's creation-time fields are evaluated per run of its scope.
      if (evalMode === "compile" && !createdPerScopeRun(m)) {
        // A module call is named by the chain to the leaf that makes it
        // volatile (`Self.stamp → now()`), so the author sees which call did.
        const volatile = [
          ...new Set(
            result.calls
              .filter((c) => c.deterministic === false)
              .map((c) =>
                c.moduleCall
                  ? renderChain(moduleCallFlags(c.name)?.nondeterministicVia ?? [c.name])
                  : `${c.name}()`,
              ),
          ),
        ].sort();
        if (volatile.length > 0) {
          diagnostics.push({
            severity: DiagnosticSeverity.Warning,
            code: "CEL_NONDETERMINISTIC_IN_COMPILE_FIELD",
            source: SOURCE,
            ...quotedAt(
              `${messageLead(m, resource.name)}'`,
              `' is evaluated once at startup, so ${volatile.map((n) => `\`${n}\``).join(", ")} ${volatile.length === 1 ? "is" : "are"} baked in at load and never re-evaluated. Move the expression to a field evaluated per call (x-telo-eval: runtime) if it should change over time.`,
              { resource, filePath, path },
            ),
          });
        }
      }

      // A chain rooted outside the field's bindings names nothing its
      // consumer can resolve. Where the name is not in scope at all the
      // expression's own verdict says so, and where the context withholds it
      // the refusal below does; a kernel global is in scope, and only this rule
      // refuses it.
      const unbound = accessorVerdict?.find((p) => p.unboundRoot !== undefined);
      const saysWithheld = unbound !== undefined && withheldReason(effectiveContext?.properties?.[unbound.unboundRoot!]) !== undefined;
      if (unbound && !saysWithheld && !result.diagnostics.some((f) => f.code === "CEL_UNKNOWN_IDENTIFIER")) {
        diagnostics.push({
          severity: DiagnosticSeverity.Error,
          code: "ACCESSOR_NOT_PLAIN_CHAIN",
          source: SOURCE,
          message: `${messageLead(m, resource.name)}${unbound.message}`,
          data: { resource, filePath, path },
        });
      }

      // A binding or member the context withholds is named here and holds no
      // value: every read of it is refused, saying who withholds it and why.
      const regionNames = new Set<string>();
      const regions = siteRef.contexts ?? (siteRef.contextSchema ? [{ schema: siteRef.contextSchema }] : []);
      for (const region of regions) {
        for (const name of Object.keys(region.schema?.properties ?? {})) regionNames.add(name);
      }
      for (const name of withheldBindings ?? []) regionNames.add(name);
      // And the roots `"*"` or a barrier says something of.
      for (const name of [...Object.keys(variant?.inherited ?? {}), ...Object.keys(variant?.unbound ?? {})]) regionNames.add(name);
      const mappedInline = !isEntryOwned(m, w.rootModules) && w.celScope.isMappedInline(siteRef);
      /** Whether a root the site's regions name, or a barrier hides, is refused
       *  for where the resource stands: one read through `"*"` is of a kind
       *  that asks for it, and was no root before it did, unless only the body
       *  of a kind it is written in leaves it out. */
      const refusedByPlace = ({ by, location: [root] }: WithheldNode): boolean =>
        mappedInline || variant?.handedOn === true || (by !== undefined && !(root! in (variant?.inherited ?? {})) && (by === "barrier" || !(root! in (variant?.unbound ?? {}))));
      /** `d`, refused for the calls and placements of the resource; its
       *  module's alone to report where the entry's wrote no part of them. */
      const throughCalls = (d: AnalysisDiagnostic, location: readonly string[]): AnalysisDiagnostic => {
        const marked = readingThroughCalls(d);
        if (isEntryOwned(m, w.rootModules)) return marked;
        return variant && sourcesAt(variant, location)?.some((source) => source.application) ? marked : ownCheckAlone(marked);
      };
      const withheld = regionNames.size > 0 ? withheldNodes(effectiveContext, regionNames) : [];
      /** `node`, its reason naming each need the expression reads under it. */
      const namingNeeds = (node: WithheldNode): WithheldNode =>
        node.location.length === 1 && node.location[0] === "resources"
          ? { ...node, reason: withheldResourcesReason(node.reason, IMPORT_INPUT_REPAIR, trees, effectiveContext?.properties) }
          : node;
      if (withheld.length > 0) {
        const reported = new Set<WithheldNode>();
        for (const expression of expressions) {
          for (const chain of accessChains(expression, siteModuleNames)) {
            // What a delegated site reads of `variables` is judged by the path each read takes.
            const node = delegated && chain[0] === "variables" ? undefined : withheldOnChain(withheld, chain);
            if (!node || reported.has(node)) continue;
            reported.add(node);
            const stem = messageLead(m, resource.name, engineName);
            // The eval mode alone refuses a root `"*"` would read here.
            const notYetBound = createdOnce && node.location.length === 1 && variant?.unbound?.[node.location[0]!] !== undefined && inheritsAfterCreation(regions);
            const holder = notYetBound ? w.celScope.siteHolderOf(siteRef) : undefined;
            const quoted = holder
              ? quotingPaths(
                  [
                    `${stem}'${node.location[0]!}' is not available here: '`,
                    `' is evaluated once, when the resource is created, and a root bound where it is placed has no value then. ` +
                      `A field that reads one declares \`x-telo-eval\` as \`runtime\` or delegated in the schema of ${holder.kind}.`,
                  ],
                  [path],
                  path,
                  holder.keys,
                )
              : { message: `${stem}${withheldMessage(namingNeeds(node), withholderOf(variant, node))}` };
            const refusal: AnalysisDiagnostic = {
              severity: DiagnosticSeverity.Error,
              code: node.location.length === 1 || delegated && node.location[0] === "variables" ? "CEL_UNKNOWN_IDENTIFIER" : "CEL_UNKNOWN_FIELD",
              source: SOURCE,
              message: quoted.message,
              data: { resource, filePath, path, ...quoteData(quoted) },
            };
            const finding = refusedByPlace(node) ? throughCalls(refusal, node.location) : refusal;
            namesItsWithholder.add(finding);
            if (variant?.unplaced?.has(node.location[0]!)) endsUnplaced.add(finding);
            diagnostics.push(finding);
          }
        }
      }

      // What a delegated site reads of `variables` and of a loop's binding is what each read's
      // literal path reaches, written into the expression: a read of the whole is refused, and so
      // is a path that ends at, above or beneath a node no CEL literal spells.
      if (delegated) {
        for (const root of ["variables", ...delegatedLoopBindings(effectiveContext)]) {
          const rootNodes = withheldNodes(effectiveContext, [root]);
          const reportedNodes = new Set<WithheldNode>();
          let wholeReported = false;
          for (const expression of expressions) {
            const tree = parseCelSource(expression, siteModuleNames)?.root;
            if (!tree) continue;
            for (const read of rootMemberReads(tree, root)) {
              if (read.whole) {
                if (wholeReported) continue;
                wholeReported = true;
                diagnostics.push({
                  severity: DiagnosticSeverity.Error,
                  code: "CEL_UNKNOWN_IDENTIFIER",
                  source: SOURCE,
                  message:
                    `${messageLead(m, resource.name, engineName)}reads \`${root}\` as a whole; every value an expression delegated to ` +
                    `'${delegatedTo ?? "its evaluator"}' reads is written into what it is handed, so name ` +
                    (root === "variables" ? "the variable (`variables.<name>`)." : `the member it reads (\`${root}.<member>\`).`),
                  data: { resource, filePath, path },
                });
                continue;
              }
              for (const node of rootNodes) {
                if (reportedNodes.has(node) || !readMeetsWithheld(read, node)) continue;
                reportedNodes.add(node);
                const finding: AnalysisDiagnostic = {
                  severity: DiagnosticSeverity.Error,
                  code: "CEL_UNKNOWN_IDENTIFIER",
                  source: SOURCE,
                  message: `${messageLead(m, resource.name, engineName)}${withheldMessage(node, withholderOf(variant, node))}`,
                  data: { resource, filePath, path },
                };
                namesItsWithholder.add(finding);
                diagnostics.push(finding);
              }
            }
          }
        }
      }

      /** What an unknown member of `needs` or `resources` is, where the other
       *  root holds it; an import alias is a name of its own. */
      const misplacedRead = ([root, name]: readonly [string, string]): string | undefined =>
        siteModuleNames.has(name)
          ? undefined
          : misplacedReadMessage(root, name, effectiveContext?.properties, w.kernelGlobals.forResource(m, path).properties);

      let overSelf: ReadonlySet<string> | undefined;
      /** Whether the engine says it with nothing but `self` in scope. */
      const saidOverSelf = ({ code, message }: { readonly code?: string; readonly message: string }): boolean => {
        const keyOf = (f: { readonly code?: string; readonly message: string }) => `${f.code}\0${f.message}`;
        if (!overSelf) {
          const { env } = w.celScope.scopeFor({ source: m, path: "base", contextSchema: withTemplateSelf({ type: "object" }) });
          const found = engine.analyze(expr, { celEnv: env, moduleNames: siteModuleNames, moduleCallType, rootsDeclared: false });
          overSelf = new Set(found.diagnostics.map(keyOf));
        }
        return overSelf.has(keyOf({ code, message }));
      };
      /** What only its place in the mapping makes the engine say of an expression
       *  a dependency's `base:` wrote inline. */
      const placedAlone = (f: { readonly code?: string; readonly message: string }, d: AnalysisDiagnostic): AnalysisDiagnostic =>
        mappedInline && !saidOverSelf(f) ? throughCalls(d, []) : d;
      for (const f of result.diagnostics) {
        // The consumer resolves an accessor by path, null-propagating, so
        // an unguarded read through a nullable value is not a fault there.
        if (accessor && f.code === "CEL_NULLABLE_ACCESS") continue;
        // An engine's fix is always a whole-scalar replacement — a tag with
        // holes re-anchors a hole's repair onto its text itself.
        const fix = f.fix;
        const data = { resource, filePath, path, ...(fix ? { fix } : {}) };
        if (f.code === "CEL_SYNTAX_ERROR") {
          diagnostics.push(syntaxErrorDiagnostic(f.message, data));
        } else if (f.code === undefined) {
          // No code from a future engine — pass the message through, tagged
          // with a generic ENGINE_DIAGNOSTIC code so downstream filters can
          // still bucket it.
          diagnostics.push({
            severity: DiagnosticSeverity.Error,
            code: "ENGINE_DIAGNOSTIC",
            source: SOURCE,
            message: `${messageLead(m, resource.name, engineName)}${f.message}`,
            data,
          });
        } else {
          // Named by ENGINE, not hardcoded to CEL: the seam exists so a
          // second engine can produce coded findings, and labelling them
          // `CEL` would misattribute the first one that does. The position is
          // `data.path`, which every host anchors on — quoted in the text it
          // would name a generated path wherever the value was extracted.
          const misplaced = f.unknownMember?.length === 2 ? misplacedRead(f.unknownMember as [string, string]) : undefined;
          diagnostics.push(placedAlone(f, {
            severity: f.severity === "warning" ? DiagnosticSeverity.Warning : DiagnosticSeverity.Error,
            code: f.code,
            source: SOURCE,
            message:
              `${messageLead(m, resource.name, engineName)}${misplaced ?? f.message}` +
              (f.code === "CEL_TYPE_ERROR" ? valueBrandHint(result.readCheckedTypes) : "") +
              (f.code === "CEL_UNKNOWN_IDENTIFIER" ? environmentHint(w.defs, typedEnv, expressions, siteModuleNames, delegatedTo) : "") +
              (f.code === "CEL_UNKNOWN_IDENTIFIER" ? creationFieldHint(siteRef, expressions, siteModuleNames) : "") +
              (f.code === "CEL_UNKNOWN_FIELD" && !misplaced
                ? w.scopeMemberClause(m as unknown as ResourceManifest, path, f.message) +
                  ownNameHint(m, path, effectiveContext, expressions, f.message)
                : ""),
            data,
          }));
        }
      }
    };
    const judged = variants.map((variant, index) => {
      const sink: AnalysisDiagnostic[] = [];
      const facts: CelSiteFacts = {};
      judgeUnder(variant, sink, index === 0, facts);
      if (variant?.drawnNowhere) for (const d of sink) readNowhere.add(d);
      return { variant, sink, facts };
    });
    if (judged.length > 1) {
      let byPath = this.variantFacts.get(m);
      if (!byPath) this.variantFacts.set(m, (byPath = new Map()));
      byPath.set(
        path,
        judged.map(({ variant, facts }) => ({ ...facts, label: distinguishingLabel(variant, variants) })),
      );
    }
    diagnostics.push(
      ...mergeVariantFindings(judged, m, w.rootModules, (reportedAt) => w.celScope.labelOf(m, reportedAt)),
    );
  }
}

interface OccurrenceData {
  readonly resource: { readonly kind: string; readonly name: string };
  readonly filePath: string | undefined;
  readonly path: string;
}

function unknownEngineDiagnostic(m: ResourceManifest, engineName: string, data: OccurrenceData): AnalysisDiagnostic {
  return {
    severity: DiagnosticSeverity.Error,
    code: "TAG_UNKNOWN",
    source: SOURCE,
    message: `${messageLead(m, data.resource.name)}${unknownTagMessage(`!${engineName}`)}`,
    data: { ...data },
  };
}

function syntaxErrorDiagnostic(message: string, data: OccurrenceData): AnalysisDiagnostic {
  return { severity: DiagnosticSeverity.Error, code: "CEL_SYNTAX_ERROR", source: SOURCE, message: `CEL syntax error: ${message}`, data };
}

let exampleCelEnvironment: CelEnvironment | undefined;
/** The environment an example is parsed in; only its syntax is asked. */
const exampleEnvironment = (): CelEnvironment => (exampleCelEnvironment ??= buildCelEnvironment());

/** What an unknown identifier that some environment supplies adds: the
 *  environment putting it in scope, at the fields delegated to it. */
function environmentHint(
  defs: DefinitionRegistry,
  env: CelEnvironment,
  expressions: readonly string[],
  moduleNames: ReadonlySet<string>,
  delegatedTo: string | undefined,
): string {
  const roots = new Set(expressions.flatMap((expression) => accessChains(expression, moduleNames).map((chain) => chain[0]!)));
  const hints: string[] = [];
  for (const root of roots) {
    if (env.hasVariable(root)) continue;
    const suppliers = [...defs.environments()].filter((each) => each.name !== delegatedTo && Object.hasOwn(each.context, root));
    if (suppliers.length > 0) {
      hints.push(` ('${root}' is supplied by ${suppliers.map((each) => `'${each.name}'`).join(", ")}, at the fields delegated to it.)`);
    }
  }
  return hints.join("");
}

/** Why a region's binding read at a field evaluated when its resource is
 *  created is unknown there, and the mark that makes the field per-occasion. */
function creationFieldHint(site: CelSiteRef, expressions: readonly string[], moduleNames: ReadonlySet<string>): string {
  const regions = (site.contexts ?? (site.contextSchema ? [{ schema: site.contextSchema }] : [])).map((region) => region.schema);
  const absent = new Set(unmarkedBindingsAbsentAtCompile(regions, site.mode));
  if (absent.size === 0) return "";
  const read = [...new Set(expressions.flatMap((expression) => accessChains(expression, moduleNames).map((chain) => chain[0]!)))].filter((root) => absent.has(root));
  if (read.length === 0) return "";
  return ` (${read.map((root) => `'${root}'`).join(", ")} ${read.length === 1 ? "is" : "are"} bound only when the field is evaluated on each occasion its kind's controller chooses; this field is evaluated when the resource is created. A kind marks such a field \`x-telo-eval: runtime\`.)`;
}

/** Where the resource's own name is, for a kind's read of a `self.name` it
 *  declares no field for — in either wording a refused member has. */
function ownNameHint(
  m: ResourceManifest | Record<string, any>,
  path: string,
  context: Record<string, any> | null,
  expressions: readonly string[],
  message: string,
): string {
  if (m.kind !== "Telo.Definition" || !readsSelfView(path)) return "";
  if (!message.startsWith("'self.name' ") && !message.startsWith('"name" ')) return "";
  const view = context?.properties?.self as Record<string, any> | undefined;
  if (!view || !expressions.some((expression) => undeclaredSelfMembers(expression, view).includes("name"))) return "";
  return `.${undeclaredSelfFieldClause("name")}`;
}

/** Whether the expression at `path` of `m` is a bare `self.<path>` written in
 *  a template body — never in the kind's `schema:` or its `base:` mapping,
 *  whose expressions are evaluated. */
function isBodySelfForward(m: ResourceManifest | Record<string, any>, path: string, engineName: string, expr: string): boolean {
  if (m.kind !== "Telo.Definition" || engineName !== CEL_ENGINE || !isSelfForward(expr)) return false;
  const field = path.split(/[.[]/, 1)[0];
  return field !== "schema" && field !== "base";
}

/** Withheld-read findings, which name the referrer withholding the node
 *  themselves, so no variant suffix is added to them. */
const namesItsWithholder = new WeakSet<AnalysisDiagnostic>();

/** Withheld-read findings of a root whose placements end at a resource nothing
 *  references. */
const endsUnplaced = new WeakSet<AnalysisDiagnostic>();

/** Findings of a site read where nothing places its resource. */
const readNowhere = new WeakSet<AnalysisDiagnostic>();

/** Whether `d` is what a site reads where nothing places its resource: a fault
 *  of it only where no configuration places it. */
export const foundUnplaced = (d: AnalysisDiagnostic): boolean => readNowhere.has(d);

/** `copy`, found where `d`, the finding it is of, is. */
export function copiedFinding(d: AnalysisDiagnostic, copy: AnalysisDiagnostic): AnalysisDiagnostic {
  if (readNowhere.has(d)) readNowhere.add(copy);
  return copy;
}

/**
 * Who withholds `node` at a site judged under `variant`: the resource whose
 * scope gave the node its reading — the one declaring it withheld, or lacking
 * the path so that the node keeps its own keywords — however many resources
 * passed it on, or the resource itself where its kind is called without it;
 * undefined when nothing references the resource or the site's own region
 * declares it.
 */
function withholderOf(variant: ReferrerVariant | undefined, node: WithheldNode): string | undefined {
  const sources = variant && (variant.referrers.length > 0 || variant.dropped?.[node.location[0]!]) ? sourcesAt(variant, node.location) : undefined;
  return sources && sources.length > 0 ? listedLabels(sources) : undefined;
}

/** Who gives a variant its typing, as a message names them. */
function referrerLabel(variant: ReferrerVariant | undefined): string | undefined {
  if (!variant || variant.referrers.length === 0) return undefined;
  return listedLabels(variant.referrers);
}

/** Who gives `variant` what sets it apart from `others`: the resources giving
 *  each binding they are not all given by one, or whoever types it. */
function distinguishingLabel(variant: ReferrerVariant | undefined, others: readonly (ReferrerVariant | undefined)[]): string | undefined {
  if (!variant) return undefined;
  const labelsAt = (each: ReferrerVariant, location: string) => {
    const sources = sourcesAt(each, location.split(LOCATION_SEPARATOR));
    return sources && sources.length > 0 ? listedLabels(sources) : undefined;
  };
  const labels = Object.keys({ ...variant.inherited, ...variant.named }).flatMap((location) => {
    const own = labelsAt(variant, location);
    return own !== undefined && others.some((each) => each && labelsAt(each, location) !== own) ? [{ label: own }] : [];
  });
  return labels.length > 0 ? listedLabels(labels) : referrerLabel(variant);
}

/** Each label once, in the order of their text: which referrer an analysis
 *  meets first is its own affair. */
function listedLabels(labelled: readonly { readonly label: string }[]): string {
  return [...new Set(labelled.map((each) => each.label))].sort().join(", ");
}

/**
 * The findings of a site judged once per referrer variant: one every variant
 * makes is reported once, one only some make names the referrers it holds
 * under. A site of a resource from another module whose types its referrers
 * gave is reported at each referencing slot the entry's own modules hold; a
 * root its own module alone could place is that module's own check's.
 */
function mergeVariantFindings(
  judged: ReadonlyArray<{ variant: ReferrerVariant | undefined; sink: AnalysisDiagnostic[] }>,
  m: ResourceManifest,
  rootModules: ReadonlySet<string>,
  labelAt: (reportedAt: ResourceManifest) => string,
): AnalysisDiagnostic[] {
  const module = (m.metadata as { module?: string } | undefined)?.module;
  const keyOf = (d: AnalysisDiagnostic) =>
    `${d.code}\0${d.message}\0${String((d.data as { path?: unknown } | undefined)?.path ?? "")}`;
  const counts = new Map<string, number>();
  for (const { sink } of judged) {
    for (const key of new Set(sink.map(keyOf))) counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  const foreign = module !== undefined && !rootModules.has(module);
  const out: AnalysisDiagnostic[] = [];
  const emitted = new Set<string>();
  for (const { variant, sink } of judged) {
    const label = distinguishingLabel(variant, judged.map((each) => each.variant));
    for (const d of sink) {
      const shared = counts.get(keyOf(d)) === judged.length;
      const finding =
        shared || label === undefined || namesItsWithholder.has(d)
          ? d
          : { ...d, message: `${d.message} (as ${label} references it)` };
      const anchors = foreign ? entryReferrers(variant?.referrers ?? [], rootModules) : [];
      if (foreign && anchors.length === 0 && endsUnplaced.has(d)) continue;
      const copies =
        anchors.length === 0
          ? [finding]
          : anchors.map((r) => {
              // The finding's own quote is of its place, no longer this copy's.
              const data = { ...(finding.data as Record<string, unknown>) };
              delete data.quotedPlace;
              const relabelled = labelledAs(finding.message, { kind: printedKindOf(m), name: String(m.metadata?.name ?? "") }, labelAt(r.manifest));
              const quoted = isJudgedDeclaration(r.manifest)
                ? { message: relabelled }
                : quotingPath(`${printedKindOf(r.manifest)}/${String(r.manifest.metadata?.name ?? "")} at '`, r.path, `': ${relabelled}`, r.path);
              return {
                ...finding,
                message: quoted.message,
                data: {
                  ...data,
                  resource: { kind: r.manifest.kind, name: String(r.manifest.metadata?.name ?? "") },
                  filePath: (r.manifest.metadata as { source?: string } | undefined)?.source,
                  path: r.path,
                  ...quoteData(quoted),
                },
              };
            });
      for (const copy of copies) {
        const key = `${isOwnCheckAlone(copy) ? "own" : ""}\0${keyOf(copy)}`;
        if (emitted.has(key)) continue;
        emitted.add(key);
        out.push(copiedFinding(d, copy));
      }
    }
  }
  return out;
}

/** The slots of the entry's own modules a chain of referrers starts from: each
 *  referrer the entry declares, and past one another module declares, the
 *  referrers its own typing came from. */
function entryReferrers(
  referrers: ReadonlyArray<ReferrerLink>,
  rootModules: ReadonlySet<string>,
): ReferrerLink[] {
  const out: ReferrerLink[] = [];
  const seen = new Set<ReferrerLink>();
  const visit = (links: ReadonlyArray<ReferrerLink>): void => {
    for (const link of links) {
      if (seen.has(link)) continue;
      seen.add(link);
      const own = (link.manifest.metadata as { module?: string } | undefined)?.module;
      if (own === undefined || rootModules.has(own)) out.push(link);
      else visit(link.via ?? []);
    }
  };
  visit(referrers);
  return out;
}

/** True when `path` crosses a nested inline `{ kind }` resource before
 *  reaching the leaf. Such CEL belongs to the nested resource's kind (validated
 *  when that resource is analyzed), not the host's schema, so the
 *  non-eval-field check must not attribute it to the host. */
export function pathCrossesNestedResource(root: unknown, path: string): boolean {
  const segments = path.match(/[^.[\]]+/g) ?? [];
  let node: unknown = root;
  for (let i = 0; i < segments.length - 1; i++) {
    node = Array.isArray(node)
      ? node[Number(segments[i])]
      : (node as Record<string, unknown> | undefined)?.[segments[i]!];
    if (
      node !== null &&
      typeof node === "object" &&
      !Array.isArray(node) &&
      typeof (node as { kind?: unknown }).kind === "string"
    ) {
      return true;
    }
  }
  return false;
}

/** True when `path` crosses a nested inline `{ kind }` declaration other than
 *  a template body entry, whose CEL is judged in place in its own scope. */
function crossesNestedDeclaration(m: ResourceManifest, path: string): boolean {
  if (!isKindDocument(m)) return pathCrossesNestedResource(m, path);
  const entry = templateBodyEntryHolding(m, path);
  return entry ? pathCrossesNestedResource(entry.manifest, path.slice(entry.prefix.length + 1)) : pathCrossesNestedResource(m, path);
}

/** Member-access chains in a CEL expression, or none when it doesn't parse.
 *  Best-effort: a syntax error is reported by the engine pass, not here.
 *
 *  Read under `moduleNames`: a module call's receiver names a module, so
 *  reading it as a chain root would invent a read of a resource nothing
 *  references. */
function celAccessChains(expr: string, moduleNames?: ReadonlySet<string>): string[][] {
  const parsed = parseCelSource(expr, moduleNames);
  return parsed ? extractAccessChains(parsed.root) : [];
}

/** A diagnostic's `message` quoting its `data.path`, between `before` and
 *  `after`, and its `data` carrying the quote. */
function quotedAt(
  before: string,
  after: string,
  data: { resource: { kind: string; name: string }; filePath: string | undefined; path: string },
): { message: string; data: Record<string, unknown> } {
  const quoted = quotingPath(before, data.path, after, data.path);
  return { message: quoted.message, data: { ...data, ...quoteData(quoted) } };
}

/** Whether a read of a root reaches a withheld node beneath it: its path ends at, above or beneath it;
 *  a presence test never reads the value it asks about, so only a path beneath counts. */
function readMeetsWithheld(read: RootMemberRead, node: WithheldNode): boolean {
  const location = node.location.slice(1);
  const path = (read.presence ? read.steps.slice(0, -1) : read.steps).map((step) => step.key);
  const shared = Math.min(location.length, path.length);
  for (let at = 0; at < shared; at++) if (location[at] !== path[at]) return false;
  return read.presence ? location.length <= path.length : true;
}

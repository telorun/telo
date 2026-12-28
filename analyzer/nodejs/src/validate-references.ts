import type { FindingOrder } from "./finding-order.js";
import { judgeWithoutShapes } from "./schema-validation.js";
import type { ResourceDefinition, ResourceManifest } from "@telorun/sdk";
import { listRequests } from "./declaration-requests.js";
import { visitManifest } from "./manifest-visitor.js";
import type { SchemaFromFailure } from "./schema-from-sites.js";
import { judgedBy } from "./schema-judge.js";
import { isKindDocument } from "./kind-declaration.js";
import type { AnalysisDiagnostic, AnalysisContext } from "./types.js";
import type { AliasResolver } from "./alias-resolver.js";
import type { DefinitionRegistry } from "./definition-registry.js";
import { isModuleKind } from "./module-kinds.js";
import { moduleAliasScope } from "./module-alias-scope.js";
import {
  manifestNames,
  MANIFEST_READING,
  resolveReference,
  scopeReadAt,
  ScopedNameResolver,
  type ReferenceName,
  type ReferenceResolver,
} from "./scoped-name-resolver.js";
import { scopeMembers } from "./scope-declarations.js";
import { isForwardedDeclaration } from "./forwarded-declaration.js";
import type { CallableSlotContext } from "./callable-slot.js";
import { moduleCallNamesByModule } from "./module-call-names.js";
import { ModuleFunctionIndex, plainCallables, type FunctionReader } from "./module-function-index.js";
import { moduleIdentityOfDocument } from "./module-identity.js";
import { duplicateNameDiagnostics } from "./duplicate-names.js";
import {
  computedReferencePaths,
  isExportTarget,
  loadedModulesOf,
  referenceSiteDiagnostics,
  scopeEntryDiagnostics,
  scopeEntryKindDiagnostics,
  type ReferenceSiteScope,
} from "./reference-site-diagnostics.js";
import {
  schemaFromDeclaredFailures,
  schemaFromFailureDiagnostic,
  schemaFromSiteDiagnostics,
} from "./schema-from-diagnostics.js";

/** What makes a function stand in for a callable abstract at a slot, built on
 *  first use: most analyses hold no such slot. */
export function callableSlotContextOf(
  resources: readonly ResourceManifest[],
  registry: DefinitionRegistry,
  aliases: AliasResolver,
  aliasesByModule: Map<string, AliasResolver> | undefined,
  shared?: FunctionReader,
): () => CallableSlotContext {
  let callableSlots: CallableSlotContext | undefined;
  return () => {
    if (!callableSlots) {
      let functions = shared;
      if (!functions) {
        const rootModules = new Set<string>();
        for (const r of resources) {
          if (isModuleKind(r.kind) && moduleIdentityOfDocument(r) !== undefined) {
            rootModules.add(moduleIdentityOfDocument(r)!);
          }
        }
        functions = new ModuleFunctionIndex(plainCallables(listRequests(resources as ResourceManifest[])), {
          defs: registry,
          aliases,
          aliasesByModule: aliasesByModule ?? new Map(),
          rootModules,
          moduleCallNames: moduleCallNamesByModule(resources as ResourceManifest[]),
        }).plain();
      }
      callableSlots = {
        resources: resources as ResourceManifest[],
        registry,
        resolveDef: (kind) => registry.resolve(kind) ?? registry.resolve(aliases.resolveKind(kind) ?? kind),
        functions,
      };
    }
    return callableSlots;
  };
}

/**
 * Phase 3 — Reference validation.
 *
 * For each x-telo-ref slot in every non-system resource, validates:
 *   1. Structural — the value is a `{kind, name}` reference; anything else that
 *                   is neither an inline declaration nor a value the slot's own
 *                   union accepts is refused, naming what the slot takes.
 *   2. Kind — the alias-resolved kind satisfies the x-telo-ref constraint
 *             (abstract: must extend the target; concrete: must equal it exactly).
 *   3. Resolution — a resource with that name exists in the visible manifest set
 *                   (outer manifests + scope manifests for in-scope ref paths).
 *
 * Ref values with keys beyond kind/name/metadata are treated as inline resources
 * pending Phase 2 normalization and are skipped without error.
 *
 * Returns an empty array when `context.aliases` or `context.definitions` is absent.
 */
export function validateReferences(
  resources: ResourceManifest[],
  context: AnalysisContext,
  /** The analysis's own function index, as its reader reads it, when the
   *  caller built it — one per analysis rather than one per pass. */
  shared?: FunctionReader,
  /** The name collisions are judged elsewhere, once over every configuration. */
  duplicatesJudged = false,
  order?: FindingOrder,
): AnalysisDiagnostic[] {
  const diagnostics: AnalysisDiagnostic[] = [];
  const aliases = context.aliases;
  const registry = context.definitions;
  const aliasesByModule = context.aliasesByModule;
  if (!aliases || !registry) return diagnostics;

  // Build the outer resource lookup by name, for the resolution checks below.
  // WHICH NAMES COLLIDE is a different question over a different namespace and
  // is answered by `duplicateNameDiagnostics`; this map answers only "what does
  // a bare `!ref <name>` resolve to", so it holds resolution TARGETS alone — an
  // import alias and a kind definition are neither, and admitting them here
  // would resolve a reference to something no ref slot can accept.
  //
  // The list per name survives because resolution falls back to the FIRST
  // occurrence when a collision exists, which keeps the rest of the pass
  // behaving as it did before duplicates were reported at all.
  // Forwarded foreign exports (an imported library's exported instances, carrying a
  // metadata.module that isn't a root module) are resolution TARGETS only: excluded from
  // duplicate detection and local name resolution, and never walked as ref sources.
  const moduleOf = (r: ResourceManifest): string | undefined =>
    (r.metadata as { module?: string } | undefined)?.module;
  // A dependency's code — a forwarded export, or what extraction pulled out of one — is
  // excluded from duplicate detection and local name resolution, and never walked as a
  // ref source. Only an EXPORT is a cross-module resolution target.
  const isForeign = isForwardedDeclaration;
  // Forwarded exported instances, read by their module — the lookup that resolves
  // whether a cross-module `!ref Alias.name` names a real exported instance.
  const forwardedExports = resources.filter(isExportTarget);
  const loadedModules = loadedModulesOf(resources);
  const moduleLoaded = (module: string): boolean => loadedModules.has(module);
  const exportedBy = new ScopedNameResolver(forwardedExports, MANIFEST_READING);
  const localResources = resources.filter((r) => !isForeign(r));

  const targets: ResourceManifest[] = [];
  const seen = new Set<string>();
  for (const r of resources) {
    if (!r.metadata?.name || isKindDocument(r) || r.kind === "Telo.Import" || isForeign(r))
      continue;
    const name = r.metadata.name as string;
    // `analyze()` guarantees both fields are present on non-system manifests.
    const meta = r.metadata as unknown as { source: string; sourceLine: number };
    const fingerprint = `${r.kind} ${name} ${meta.source} ${meta.sourceLine}`;
    if (seen.has(fingerprint)) continue;
    seen.add(fingerprint);
    targets.push(r);
  }
  if (!duplicatesJudged) diagnostics.push(...duplicateNameDiagnostics(resources, isForeign, moduleOf, order));
  // The dot rule that used to live here is now the strictest special case of
  // the identifier grammar in `validate-identifier-names.ts` — a dot is one of
  // several characters that make a name unreferenceable, and checking one of
  // them here while the rest went unchecked is what let a hyphenated name
  // through to silently evaluate as arithmetic.

  // What a bare name resolves to, scope first: a scope member is filed under
  // its scope, never at module level.
  const names = new ScopedNameResolver(targets, MANIFEST_READING);

  // A function in a slot constrained to a callable abstract satisfies it by
  // structure as well as by `extends` (`callable-slot.ts`). Built on first use:
  // most analyses hold no such slot.
  const callableSlotContext = callableSlotContextOf(resources, registry, aliases, aliasesByModule, shared);
  /** The positions `REF_SLOT_COMPUTED` claims for a resource — an expression at
   *  or above a reference slot in a field the kind evaluates — read
   *  from the one reader that owns the rule, so this pass cannot report a
   *  second, shapeless verdict about the same line. Memoized per resource: the
   *  walk below visits every site of it. */
  let computedRefSlotPaths: ReadonlySet<string> = new Set();
  const readComputedRefSlots = (r: ResourceManifest, definition?: ResourceDefinition): void => {
    computedRefSlotPaths = computedReferencePaths(r, definition, registry, aliases, aliasesByModule);
  };

  // A bound reference names any declaration the analysis holds, a dependency's
  // code included: a member through the scopes declared below, a module-level
  // one among every named declaration.
  const declaredBy = manifestNames(resources);
  const boundIn: ReferenceResolver<ResourceManifest> = {
    resolve: (name, module, within) => names.resolve(name, module, within),
    inModule: (name, module, importPath) => declaredBy.inModule(name, module, importPath),
  };
  const siteScope: ReferenceSiteScope = {
    registry,
    aliases,
    aliasesByModule,
    moduleLoaded,
    exportedIn: (name, module, importPath) => exportedBy.inModule(name, module, importPath),
    resolveLocal: (name, module, within) => names.resolve(name, module, within),
    boundIn,
    callableSlots: callableSlotContext,
  };

  // Phase 3 — per-ref validation. The walker supplies each ref site already
  // resolved against the schema-from-expanded reference reach, with its source
  // enclosure (`inScope`) and the scope manifests visible to it — so this
  // handler only validates, it does not re-walk.
  visitManifest(
    localResources,
    registry,
    {
      onResourceEnter: (e) => readComputedRefSlots(e.source as ResourceManifest, e.definition),
      onRef: (e) => {
        diagnostics.push(...judgedBy(referenceSiteDiagnostics(e.source, e, computedRefSlotPaths.has(e.concretePath), siteScope), registry));
      },
      onScope: (e) => {
        const r = e.source;
        // A set `telo check` did not prepare (the kernel's `prepare()`, an
        // editor's projection) holds no scope member as a declaration: its
        // scopes are declared here, as the walk reaches them.
        if (e.holder) {
          for (const scope of e.scopes) {
            names.declareScope({ holder: e.holder, field: scope.path }, scopeMembers(scope));
          }
        }
        diagnostics.push(...scopeEntryDiagnostics(r, e.scopeRefEntries));
        diagnostics.push(...scopeEntryKindDiagnostics(r, e.scopeKindEntries));
      },
    },
    { aliases, aliasesByModule, skip: isKindDocument, expand: true },
  );

  // Phase 3b — x-telo-schema-from validation.
  // For each field with a schemaFrom path expression, resolve the anchor ref to get the
  // concrete kind, navigate the JSON Pointer into that kind's definition schema, and
  // validate the field value against the resulting sub-schema. A failure the kind alone
  // decides (a malformed expression, an alias-qualified anchor naming nothing) is
  // reported once per resource at the declared pattern, whatever the resource wrote; a
  // failure that turns on a sibling anchor's value, at each concrete site.
  const reportedSlotFailures = new Set<string>();
  // The slot's schema comes from the shared reader, which the kernel decodes literals
  // through at creation. CEL leaves become schema-shaped placeholders and plain-encoded
  // literals are decoded before AJV runs: a slot anchored at a shared value-shape is
  // overwhelmingly written as expressions, so validating it raw reports every one of them.
  const schemaFromContext = (r: ResourceManifest) => ({
    defs: registry,
    aliases,
    aliasesByModule: aliasesByModule ?? new Map(),
    rootModules: new Set<string>(),
    types: listRequests(resources as ResourceManifest[]),
    conditions: judgeWithoutShapes,
    // In the reading resource's scope, as the kernel resolves it: a bare
    // name same module first, an alias through that module's import.
    resolveTarget: (ref: Record<string, any>, path?: string) => {
      if (typeof ref.name !== "string") return undefined;
      const scope = moduleAliasScope(r.metadata, aliases, aliasesByModule);
      return resolveReference(
        { resolve: (name, module, within) => names.resolve(name, module, within), inModule: (name, module, importPath) => exportedBy.inModule(name, module, importPath) },
        ref as ReferenceName,
        moduleOf(r),
        (alias) => scope.moduleForAlias(alias),
        scopeReadAt(r, path),
        r,
        boundIn,
      ) as Record<string, any> | undefined;
    },
  });
  const reportFailure = (r: ResourceManifest, failure: SchemaFromFailure) => {
    const key = `${r.kind}/${r.metadata!.name as string}\0${failure.code}\0${failure.message}`;
    if (reportedSlotFailures.has(key)) return;
    reportedSlotFailures.add(key);
    diagnostics.push(schemaFromFailureDiagnostic(r, failure));
  };
  visitManifest(
    localResources,
    registry,
    {
      onResourceEnter: ({ source: r }) => {
        for (const failure of schemaFromDeclaredFailures(r, registry, aliases, aliasesByModule, schemaFromContext(r))) {
          reportFailure(r, failure);
        }
      },
      onSchemaFrom: (e) => {
        const found = judgedBy(schemaFromSiteDiagnostics(e.source, e, registry, schemaFromContext(e.source)), registry);
        for (const failure of found.failures) reportFailure(e.source, failure);
        diagnostics.push(...found.diagnostics);
      },
    },
    { aliases, aliasesByModule, skip: isKindDocument },
  );

  return diagnostics;
}

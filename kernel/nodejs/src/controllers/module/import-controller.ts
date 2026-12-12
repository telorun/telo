import { refuseGeneratedValue } from "../../generated-secrets.js";
import {
  authoredModuleMetadata,
  DURABLE_DIRECTORY_TYPE,
  celResourceReads,
  foldIntegrity,
  isInjectedDeclaration,
  isCelEnvironmentDoc,
  isKindDocument,
  liftFragmentDefs,
  loadImportTarget,
  needSupplyOf,
  needTypeOf,
  exportDuplicateCode,
  exportDuplicates,
  exportDuplicateSentence,
  parseExportEntry,
  readLibraryLifecycle,
  reexportDuplicateCode,
  reexportDuplicateSentence,
  readNeeds,
  readResourceInputs,
  readSuppliedNeeds,
  readSuppliedResources,
  membersSlotOf,
  reservedImportAliasMessage,
  isResolvedReference,
  runtimeCodeOf,
  moduleLangOf,
  quoteKind,
  textParametersOfBlock,
} from "@telorun/analyzer";
import type { AnalysisDiagnostic, OwnValuePositions, ParsedExportEntry } from "@telorun/analyzer";
import { refuseExpansionConstructs } from "../../expansion-refusals.js";
import type { ResourceInstance, ResourceManifest } from "@telorun/sdk";
import { RuntimeError, TEARDOWN_LAST } from "@telorun/sdk";
import { publishedPropsOf } from "../../evaluation-context.js";
import type { BuiltinControllerContext } from "../../internal-context.js";
import { buildScopeConfig, type LoggingManifestBlock } from "../../logging/kernel-logging.js";
import { normalizeModuleInputs } from "../../declared-module-inputs.js";
import { importInputShapes, type ImportInputShapes } from "../../module-input-shapes.js";
import { SchemaValidator } from "../../schema-validator.js";
import { membersRefusal, settleMembersValue, type SchemaAccepts } from "../../members-values.js";
import { settleImportInputs, settleTextParameters, textParameterOrigins } from "./import-inputs.js";
import { importFailure } from "../../import-load-failure.js";
import { refuseReservedKindPrefix } from "../../reserved-kind-prefix.js";
import { refuseInPlaceCycleModuleInputs } from "../resource-definition/in-place-cycle-guard.js";
import { ModuleContext } from "../../module-context.js";
import { isDefaultPolicy, normalizeRuntime } from "../../runtime-registry.js";
import { loadLibraryTarget, resolveLibraryScope, type LibraryScope } from "./library-scope.js";
import { isDefinitionRegistered } from "../resource-definition/registered-definitions.js";
import { isNeedFulfilment, needFulfilment, type NeedFulfilment } from "../../need-fulfilment.js";
import { refuseUnusableDirectories } from "../../durable-directories.js";
import { markWrittenDeclaration } from "../../failure-location.js";
import { environmentNeed } from "./environment-needs.js";
import { importChoices } from "../../running-configuration.js";
import {
  assertNoSharedOverride,
  assertSharedInputsAgree,
  rootContextOf,
  sharedLibraries,
  type SharedLibrary,
} from "./shared-libraries.js";

/** The marker refusals of a library, judged once per library scope — the
 *  scope is cached per resolved URL, and its raw manifests never change. */
const markerRefusals = new WeakMap<object, AnalysisDiagnostic[]>();
function markerRefusalsOf(scope: object, judge: () => AnalysisDiagnostic[]): AnalysisDiagnostic[] {
  let found = markerRefusals.get(scope);
  if (!found) markerRefusals.set(scope, (found = judge()));
  return found;
}

/** A library's expansion refusals, judged once per library scope for the same
 *  reason. */
const expansionRefusals = new WeakMap<object, AnalysisDiagnostic[]>();
function expansionRefusalsOf(scope: object, judge: () => AnalysisDiagnostic[]): AnalysisDiagnostic[] {
  let found = expansionRefusals.get(scope);
  if (!found) expansionRefusals.set(scope, (found = judge()));
  return found;
}

export async function create(
  resource: any,
  ctx: BuiltinControllerContext,
): Promise<ResourceInstance> {
  const alias = resource.metadata.name as string;
  refuseReservedKindPrefix(alias, () => reservedImportAliasMessage(alias));

  // Resolve the instances this import hands DOWN to the target library's
  // declared `resources:` inputs BEFORE any loading happens. A borrowed
  // instance that is registered but not yet initialized is a DEFERRAL, not a
  // failure — raised as `ERR_LOCAL_REF_PENDING` so the multi-pass loop retries
  // and the init-failure classifier reads it as derived rather than as a root
  // cause. Resolving first is what keeps a deferral cheap: a fetch, a parse and
  // a full analysis pass would otherwise be redone on every pass.
  const borrowed = resolveBorrowedResources(resource, ctx);
  // The needs this import supplies, resolved and evaluated in the IMPORTER's
  // scope for the same reason: a fulfilment named here that is not created yet
  // is a deferral.
  const supplies = resolveNeedSupplies(resource, ctx);

  const rawSource: string = resource.module ?? resource.source;

  // Resolve relative source paths against the manifest's OWN file URL (stamped onto
  // `metadata.source` by the loader), not the parent module context's source. When a
  // Telo.Library imports another library via a relative path, that path is written
  // relative to the declaring library's file — not relative to whatever root manifest
  // happens to have imported the chain. Falling back to ctx.moduleContext.source for
  // manifests that somehow lack a stamped source keeps the old behaviour for edge cases.
  const base = (resource.metadata?.source as string | undefined) ?? ctx.moduleContext.source;

  // The loader's own per-import step, so an import no load walked (one in a scope
  // a controller builds programmatically) is resolved, loaded and refused exactly
  // as one it did reach. No alias is handed over: this one is guarded above, and an
  // import no `imports:` entry declares has no entry to locate its refusal at.
  //
  // Resolution goes through the kernel's helper — the loader's, plus the version
  // overrides of the load — so the URL is the canonical one the loader keyed
  // its caches under, without which `isImportValidatedAtLoad` silently misses.
  // A directly-authored Telo.Import may carry integrity as a sibling field; it is
  // folded into the ref as a `#sha256-...` fragment (the desugared inline imports
  // already inline it) so the source chain verifies the fetched bytes.
  const loaded = await loadImportTarget(
    { fromSource: base, source: rawSource },
    {
      resolve: (from, source) => ctx.resolveImportUrl(from, foldIntegrity(source, resource.integrity)),
      load: (url) => loadLibraryTarget(url, ctx),
    },
  );
  if ("failure" in loaded) throw importFailure([loaded.failure], base);
  const { resolvedUrl, identity } = loaded;

  // A `lifecycle: shared` library is instantiated ONCE per application. Only a
  // shared library is ever registered, so the registry HIT is itself the answer
  // to "is this one shared" — and the target is cached per URL, so a second
  // import of it costs no fetch, no parse and no analysis pass at all.
  const registry = sharedLibraries(ctx.moduleContext);
  const alreadyShared = registry.get(resolvedUrl);
  if (alreadyShared) {
    return borrowSharedLibrary(alreadyShared, alias, resource, borrowed, supplies, ctx);
  }

  // The library's scope is the kernel's own analysis registry seen from inside
  // the library (`resolveLibraryScope`, cached per URL). Normalizing in it
  // resolves the library's `!ref` sentinels — and its legacy `{ kind, name }`
  // references — to marked resolved references before its resources are
  // registered below, the step the root load performs via `analyzer.normalize`;
  // without it a `!ref` reaches its controller as a raw sentinel and Phase-5
  // injection, which recognizes only a marked reference, skips it.
  // Normalization still runs per site: it clones the manifests, and Phase-5
  // injection mutates a registered resource's ref fields in place, so two import
  // sites must never share manifest object identity.
  const scope = await resolveLibraryScope(resolvedUrl, identity.name, ctx);
  const { analyzer } = ctx.libraryAnalysisHost();
  const libraryRegistry = scope.registry;
  // An author-written `__ref` key, which only resolution may write, is refused
  // here as `telo check` refuses it at the library itself; the entry's own
  // modules are refused by the load's analysis, a library's are not part of it.
  // Its expansion constructs — a tag or a `...` splice where none may stand, a
  // tag's mapping of the wrong shape, a `!ref` outside the grammar — refused here
  // as `telo check` refuses them at the library itself.
  refuseExpansionConstructs(
    expansionRefusalsOf(scope, () =>
      analyzer.expansionRefusals(
        scope.rawManifests,
        libraryRegistry,
        ctx.libraryAnalysisHost().loadTimeDocuments,
      ),
    ),
  );
  // A stamp its author wrote — the load refused those of a library it reached —
  // refused before anything of the library is expanded or read.
  if (scope.writtenStamps.length > 0) {
    throw new RuntimeError(
      "ERR_METADATA_RESERVED_FIELD",
      scope.writtenStamps
        .map((message) => `Imported library '${identity.name}', reached through import '${alias}': ${message}`)
        .join("\n"),
    );
  }
  // A slot whose value branch could not finish validating its value holds no
  // verdict, refused under its own code before any reference form.
  const forms = markerRefusalsOf(scope, () => analyzer.referenceForms(scope.rawManifests, libraryRegistry));
  if (forms.length > 0) {
    const refused = forms.filter((d) => d.code === forms[0]!.code);
    throw new RuntimeError(runtimeCodeOf(String(refused[0]!.code)), refused.map((d) => d.message).join("\n"));
  }
  const libraryDocument = scope.rawManifests.find((m: any) => m.kind === "Telo.Library")! as any;
  refuseInPlaceCycleModuleInputs(libraryDocument);

  // Validate required inputs before injecting.
  validateRequiredInputs(libraryDocument.variables ?? {}, resource.variables ?? {}, "variables");
  validateRequiredInputs(libraryDocument.secrets ?? {}, resource.secrets ?? {}, "secrets");

  // Where this module instance sits in the import tree, which is what names its
  // needs: beneath the importer's own path, or — for a singleton — beneath the
  // library's name directly under the root.
  // A `Telo.Import` declared in a scope run sits beneath that run's holders.
  const scopeRun = ctx.scopeRunContext();
  const needPath = readLibraryLifecycle(libraryDocument) === "shared"
    ? [libraryDocument.metadata.name as string]
    : [...(ctx.moduleContext as unknown as ModuleContext).needPath, ...(scopeRun?.scopeHolders ?? []), alias];

  // The import's `variables:` / `secrets:`, evaluated ONCE against the
  // IMPORTER's config scope: each importer resolves its child's inputs from its
  // own already-settled config, so config flows app -> lib -> lib at any depth
  // and a leaf reads `variables.X` as a concrete lookup. The one evaluation
  // decides the library's choices and seeds both the child scope and the
  // snapshot value-flow surface, so they can never diverge.
  //
  // NOTE: `expandValue` evaluates against the importer's FULL context. The
  // config-only import contract — no resources/env in import inputs, and ports
  // only from an Application — is enforced by the analyzer, not here.
  const written = importBlocksOf(resource, ctx);
  const lang = moduleLangOf(libraryDocument);

  // The inputs the library's choices decide on are settled first, against
  // entries that reach no shape a configuration varies — the reading refuses a
  // choice over one — so the documents can be expanded for this import.
  // A shape of a module the library imports, which its kinds read, is decided
  // here too: through the library's own import of it, as the analysis reads it.
  const choices = importChoices(scope.choiceDocumentsAt(needPath), libraryRegistry, scope.targetsAt(needPath));
  const [writtenDeclarations] = libraryRegistry.withCanonicalSchemaTypeRefs([libraryDocument]) as Record<string, any>[];
  const dimensionEntries = {
    variables: pickEntries(writtenDeclarations!.variables, choices.inputNames.variables),
    secrets: pickEntries(writtenDeclarations!.secrets, choices.inputNames.secrets),
  };
  const dimensionInputs = settleImportBlocks(
    resource,
    written,
    dimensionEntries,
    alias,
    ctx,
    lang,
    importInputShapes(
      dimensionEntries,
      libraryDocument,
      alias,
      (id) => libraryRegistry.schemaForId(id),
      (id) => libraryRegistry.schemaForId(id),
      kernelSchemas(ctx),
      isolatedValidatorsOf(scope),
    ),
  );

  // What fulfils each need the library declares — the need table refused every
  // defect here at load; these are its backstops for a load that never ran it.
  const { bindings: needBindings, unrequired: unrequiredNeeds } = bindNeedSupplies(
    libraryDocument,
    supplies,
    scope.registry,
    alias,
    needPath,
    ctx,
  );

  // The library's documents as this import's inputs and bound needs decide
  // every choice in them, before any is registered: an unchosen branch never
  // exists here.
  const expanded = choices.expand({
    variables: dimensionInputs.variables,
    secrets: dimensionInputs.secrets,
    // A resource input's presence is read as a need's is: by name, `null`
    // when this import omits it.
    needs: new Map([
      ...[...needBindings].map(([name, binding]) => [name, binding?.fulfilment.fields ?? null] as const),
      ...readResourceInputs(libraryDocument).map(
        (input) => [input.name, borrowed.has(input.name) ? {} : null] as const,
      ),
    ]),
  });
  const libraryName = libraryDocument.metadata.name as string;
  const imported = (m: ResourceManifest) => {
    const module = (m.metadata as { module?: unknown } | undefined)?.module;
    return typeof module === "string" && module !== libraryName;
  };
  const manifests = analyzer.normalize(
    expanded.filter((m) => !imported(m)),
    libraryRegistry,
    scope.targetsAt(needPath),
  );
  // Every kernel read of a named shape for this library — its entries' first,
  // and those of the modules it imports its kinds read — goes through the
  // configuration these inputs decided.
  const view = libraryRegistry.forConfiguration([...manifests, ...expanded.filter(imported)]);
  const moduleManifest = manifests.find((m: any) => m.kind === "Telo.Library")!;
  const targetModule: string = moduleManifest.metadata.name;

  // Then the whole block, against the entries as this configuration declares
  // them — decoded, built and validated (`settleImportInputs`), the one decode
  // site an import is.
  const [declared] = libraryRegistry.withCanonicalSchemaTypeRefs([moduleManifest]) as Record<string, any>[];
  const libraryInputs = { variables: declared!.variables ?? {}, secrets: declared!.secrets ?? {} };
  const inputShapes = importInputShapes(
    libraryInputs,
    libraryDocument,
    alias,
    view.shapeLookup,
    (id) => libraryRegistry.schemaForId(id),
    kernelSchemas(ctx),
    isolatedValidatorsOf(scope),
  );
  const settledInputs = settleImportBlocks(resource, written, libraryInputs, alias, ctx, lang, inputShapes);
  const { variables: importVariables, secrets: importSecrets } = settledInputs;
  const declaredInputs = readResourceInputs(moduleManifest);
  validateResourceInputs(declaredInputs, borrowed, targetModule);
  // An optional input this import omits is referenced nowhere the expansion
  // kept — refused before any of the library's resources registers.
  const omittedRefusals = analyzer.omittedInputRefusals(
    manifests,
    libraryRegistry,
    new Set(declaredInputs.filter((input) => input.optional && !borrowed.has(input.name)).map((i) => i.name)),
  );
  if (omittedRefusals.length > 0) {
    throw new RuntimeError(
      "ERR_RESOURCE_INPUT_OPTIONAL_REFERENCED",
      `Import '${alias}' omits a resource input module '${targetModule}' references where it may be ` +
        `absent: ${omittedRefusals.join(" ")}`,
    );
  }

  const childCtx = new ModuleContext(
    // The LIBRARY's own manifest URL, not the importer's. `source` is what every
    // module-relative file reference is measured from — `ctx.resolveModuleFile`
    // for a controller, an `!include-*` embed for a manifest value — so carrying
    // the parent's here made a library read the CONSUMER's directory. That is
    // worse than a hard error: a consumer who happens to have a file at the same
    // relative path gets theirs silently. It also contradicted packaging, which
    // is per-module and had already put the library's file in the library's own
    // artifact.
    //
    // The MANIFEST URL, stamped by the loader — not `resolvedUrl`, which is the
    // import source as written (`./lib`, a directory). Resolving `assets/x` against
    // a directory URL with no trailing slash drops its last segment, which is how
    // the consumer's directory got read in the first place.
    ((moduleManifest.metadata as { source?: string } | undefined)?.source ?? resolvedUrl),
    importVariables,
    importSecrets,
    {},
    [],
    ctx.moduleContext.createInstance,
    ctx.moduleContext.emit,
  );
  // `module.<field>` inside the library reads the LIBRARY's own metadata. Its
  // version is its own — carrying the importer's would make a library reporting
  // `module.version` report whatever happened to import it.
  childCtx.setModuleMetadata(
    authoredModuleMetadata(moduleManifest.metadata as Record<string, unknown> | undefined),
  );
  childCtx.needPath = needPath;
  childCtx.declaredVariables = new Set(Object.keys(libraryInputs.variables));
  childCtx.setAnalysisView(view);
  // A built value holding a sensitive member (a URL's password) is redacted in the
  // library's context and the importer's — the import is a load-time site.
  if (settledInputs.redacted.length > 0) {
    childCtx.addRedactedValues(settledInputs.redacted);
    (ctx.moduleContext as unknown as ModuleContext).addRedactedValues(settledInputs.redacted);
  }

  // A singleton is spawned under the ROOT, never under whichever import reached
  // it first: otherwise tearing that importer down would close a library two
  // others still hold, and which importer that is depends on init order. It is
  // pinned last in the root's cascade so a borrower's own inverses still find it
  // alive — the context-level form of `TEARDOWN_LAST`.
  const isShared = readLibraryLifecycle(moduleManifest) === "shared";
  if (isShared) {
    assertNoSharedOverride(resource, alias, targetModule);
    childCtx.teardownPriority = TEARDOWN_LAST;
  }
  const child = isShared
    ? rootContextOf(ctx.moduleContext).spawnChild(childCtx)
    : ctx.moduleContext.spawnChild(childCtx);

  // A library references its own kinds via `Self.<Kind>` (e.g. when it declares an
  // instance to export). Register `Self` → the library's own module in the child context
  // so those resolve at runtime — ungated, since this is internal use, not an importer.
  // Its OWN NAME resolves the same kinds and for the same reason: `<module>.<Kind>` is
  // the canonical identity the registry keys on and every diagnostic prints, which the
  // analyzer resolves and the kernel did not — so that spelling passed `telo check` and
  // failed at boot with "no module imported with alias '<name>'".
  childCtx.registerUngatedAlias("Self", targetModule);
  childCtx.registerUngatedAlias(targetModule, targetModule);

  // Stamp the resolved controller policy on the child only when the import
  // specifies a `runtime:` field that resolves to something other than the
  // canonical default. Omitted, `auto`, and any list that normalizes to the
  // default shape (e.g. `[nodejs, any]` on the Node.js kernel) all leave the
  // child policy unstamped — they are equivalent forms of "no preference"
  // and stamping would make them observably distinct from the omitted form
  // for no behavioral gain.
  if (resource.runtime !== undefined) {
    const policy = normalizeRuntime(resource.runtime as string | string[]);
    if (!isDefaultPolicy(policy)) {
      (child as ModuleContext).setControllerPolicy(policy);
    }
  }

  // Resolve this import's effective logging configuration once, here, and stamp
  // it as a plain value on the child context — the same shape as the controller
  // policy above.
  //
  // The threshold attaches to the *import* rather than to a map keyed by module
  // name because module names collide (`std/sql` and `acme/sql` share
  // `metadata.name: sql`; the same module imported twice is two subsystems with
  // one name), while an alias is already uniqueness-enforced as a hard
  // DUPLICATE_IMPORT_ALIAS diagnostic. Resolving here means a leaf reads its
  // threshold as an O(1) lookup with no walk up the import chain at emit time —
  // and it is the same scalar a guest runtime caches across an FFI boundary, so
  // scoping and the FFI threshold cache are one mechanism. See §9 and §12.2.
  const parentScope =
    (ctx.moduleContext as unknown as ModuleContext).getLoggingConfig?.() ??
    ctx.kernelLoggingRootScope();
  // A singleton's scope is the LIBRARY's own name: it sits under the root rather
  // than under an importer, and naming it after whichever import was created
  // first would make a log line's scope depend on init order.
  const scopePath = isShared
    ? targetModule
    : parentScope.scope
      ? `${parentScope.scope}.${alias}`
      : alias;
  const importLogging = resource.logging
    ? (ctx.expandValue(resource.logging, {}) as LoggingManifestBlock)
    : undefined;
  (child as ModuleContext).setLoggingConfig({
    ...buildScopeConfig(importLogging, parentScope),
    scope: scopePath,
    module: targetModule,
    secretValues: child.secretValues,
  });

  // A borrowed instance is bound under the library's own name for it BEFORE its
  // resources are registered, so `!ref connection` and `resources.connection`
  // resolve exactly as a locally declared resource does — and so a library
  // declaring a resource that collides with an input name fails as the
  // duplicate it is.
  //
  // An EFFECT on the create frame, not bare statements: binding a borrowed
  // instance registers a publication mirror on the OWNER, and an import whose
  // `init()` fails is discarded and re-created on the next pass. Left
  // unregistered, each pass would append another mirror for the same pair and
  // keep the abandoned child context reachable from the live owner.
  if (borrowed.size > 0) {
    await ctx
      .effect(`borrowed resources ${alias}`, async () => {
        const inverses = [...borrowed].map(([name, entry]) =>
          childCtx.adoptBorrowedResource(
            name,
            entry.manifest,
            entry.instance,
            ctx.moduleContext as unknown as ModuleContext,
          ),
        );
        return {
          result: undefined,
          inverse: () => {
            for (const undo of inverses) undo?.();
          },
        };
      })
      .perform();
  }

  // Each need is bound under its name the same way, before the library's
  // resources register: `!ref <need>` resolves, `resources.<need>.<field>`
  // reads, and a resource named like a need fails as the duplicate it is.
  if (needBindings.size > 0) {
    await ctx
      .effect(`needs ${alias}`, async () => {
        const inverses = [...needBindings].map(([name, binding]) =>
          childCtx.bindNeed(name, binding, unrequiredNeeds.has(name)),
        );
        return {
          result: undefined,
          inverse: () => {
            for (const undo of inverses) undo();
          },
        };
      })
      .perform();
  }

  const policy = (child as ModuleContext).getControllerPolicy();
  const registered: ResourceManifest[] = [];
  for (const manifest of manifests) {
    // The kind-only stand-ins the loader synthesizes behind a `resources:` entry
    // are a DECLARATION for the analyzer, never an instantiation: the instance
    // is the importer's, already bound above.
    if (isInjectedDeclaration(manifest)) continue;
    // An evaluation environment is registered by the analysis and never created.
    if (isCelEnvironmentDoc(manifest)) continue;
    // A kind is registered once per kernel, so a definition an earlier import of
    // this library already registered is not created again. What differs per
    // import — the context a template body runs in — is resolved per instance.
    if (
      isKindDocument(manifest) &&
      isDefinitionRegistered(ctx.moduleContext, manifest, policy)
    ) {
      continue;
    }
    markWrittenDeclaration(manifest);
    child.registerManifest(manifest);
    registered.push(manifest);
  }
  // A library a scope run imports is created on the spot; only a load's import loads early.
  if (!ctx.scopeRunContext()) ctx.loadControllersEarly(registered, libraryRegistry, child as ModuleContext);

  // Initialize the child's resources in dependency order, mirroring the root
  // context (kernel.boot → setInitOrder). Without this, an imported library's
  // resources init in registration order, so a dependent can run Phase 5
  // injection before its dependency exists — e.g. a router whose inline route
  // handler is appended after it during inline-resource extraction would init,
  // and inject, before the handler is created, leaving the handler ref
  // unresolved. The order is computed in the library's OWN scope (its registry view),
  // so an anonymous child resolves against the declaring library, not the
  // consumer. setInitOrder ignores names it doesn't recognize, so a partial order
  // is safe. A cycle purely among a library's own resources is invisible to the
  // root graph (which stops at the import boundary), so this is the only place it
  // surfaces — throw it the same way the root does rather than silently falling
  // back to registration order (which would re-manifest as a confusing runtime
  // ERR_RESOURCE_NOT_INVOKABLE). `prepare` returns null order on a ref-validation
  // error too (already reported by analyze above); those we leave to fall back.
  const { order, cycleError } = analyzer.prepare(manifests, libraryRegistry);
  if (cycleError) {
    throw new RuntimeError(
      "ERR_CIRCULAR_DEPENDENCY",
      `Circular dependency in imported library '${targetModule}': ${cycleError}`,
    );
  }
  if (order) (child as ModuleContext).setInitOrder(order);

  // Link the target module context as a child of the declaring module context in
  // the lifecycle tree. This enables cascading teardown (parent → child order)
  // and makes the import hierarchy visible at runtime.
  // const declaringCtx: ModuleContext = ctx.getModuleContext(declaringModule);
  // const targetCtx: ModuleContext = (ctx as any).getModuleContext(targetModule);
  // if (!targetCtx.parent) {
  //   declaringCtx.spawnChild(targetCtx);
  // }

  // Try to evaluate the target module's exports.
  // Throws if resources.X is not yet populated — the kernel retry loop catches this and retries.
  // const evaluatedExports: any = child.expand(moduleManifest.exports ?? {});

  // `exports.kinds` entries are a bare kind name (locally defined) or `Alias.Kind` (a re-export
  // of an imported library's kind). `parseExportEntry` (shared with the analyzer) yields
  // `{name, alias?}` — `name` is the exported kind suffix, `alias` (when set) names this
  // library's own import it re-exports from.
  // A library that declares `exports.kinds` is gated to exactly that list (an empty list
  // exports nothing). One that declares none registers an unrestricted gate (`undefined`)
  // — the legacy permissive default, kept so already-published module versions, whose
  // manifests can no longer gain an `exports.kinds` block, stay importable. Flipping this
  // to a gated `[]` makes kinds private by default and is a breaking change for every such
  // version; it needs the ecosystem republished with explicit exports first.
  // The entries its `reexport: true` imports bring join both tables, keeping each
  // owner's kind identity; they gate nothing a library without `exports.kinds` declares.
  const computed = scope.reexports.entries;
  const declaredKinds = moduleManifest.exports?.kinds as string[] | undefined;
  const kindEntries = [
    ...(declaredKinds ?? []).map(parseExportEntry),
    ...computed.filter((e) => e.list === "kinds").map((e) => ({ name: e.name, alias: e.alias })),
  ];
  const exportedKindSuffixes =
    declaredKinds === undefined ? undefined : kindEntries.map((k) => k.name);
  // `exports.resources` entries are a bare name (`Db`, a locally-owned export) or a dotted
  // `Alias.Name` (re-export of an imported instance, under name `Name`) — same grammar as
  // `exports.kinds`.
  const exportEntries = ((moduleManifest.exports?.resources ?? []) as unknown[]).map((e) => {
    if (typeof e !== "string") {
      throw new RuntimeError(
        "ERR_INVALID_EXPORT",
        `Library '${targetModule}' exports.resources entries must be plain names ('Name' or ` +
          `'Alias.Name'); the '!ref' tag is not allowed in exports.resources.`,
      );
    }
    return parseExportEntry(e);
  });
  exportEntries.push(
    ...computed.filter((e) => e.list === "resources").map((e) => ({ name: e.name, alias: e.alias })),
  );
  const exportedResourceNames = exportEntries.map((e) => e.name);
  for (const name of exportedResourceNames) {
    if (name === "variables" || name === "secrets") {
      throw new RuntimeError(
        "ERR_INVALID_EXPORT",
        `Library exports.resources may not include the reserved name '${name}' — it would overwrite the import's '${name}' value-flow surface under resources.${alias}.`,
      );
    }
  }
  // One name exported twice resolves to one entry only; `telo check` reports the same.
  const [duplicate] = exportDuplicates(moduleManifest.exports);
  if (duplicate) {
    throw new RuntimeError(
      `ERR_${exportDuplicateCode(duplicate)}`,
      `Library '${targetModule}' exports.${duplicate.list}[${duplicate.index}]: ${exportDuplicateSentence(duplicate)}`,
    );
  }
  const [reexportDuplicate] = scope.reexports.duplicates;
  if (reexportDuplicate) {
    throw new RuntimeError(
      `ERR_${reexportDuplicateCode(reexportDuplicate)}`,
      `Library '${targetModule}' imports.${reexportDuplicate.entry.alias}: ${reexportDuplicateSentence(reexportDuplicate)}`,
    );
  }
  /** Build this library's resources and its export tables — the work an
   *  `init()` performs, hoisted so a SINGLETON can carry it on its registry
   *  entry rather than in one import's closure. Whichever import's `init()`
   *  runs first calls it; every other awaits the same promise. */
  const buildLibrary = async (): Promise<void> => {
    // Publish each borrowed reading into the child's `resources` scope before
    // anything reads it: a library resource's compile-eval fields are expanded
    // at CREATE time, inside `initializeResources` below.
    for (const name of borrowed.keys()) await childCtx.publishSnapshot(name);
    await child.initializeResources();
    // Build this import's flattened export tables now that its own imports are
    // registered (leaves-first), so a re-export (`!ref Alias.name` /
    // `Alias.Kind`) copies the source import's terminal getter / canonical kind
    // by reference — O(1) resolution at any depth.
    childCtx.buildExportTable(exportEntries, kindEntries, targetModule);
  };

  // The singleton, registered before any alias so a second import created in
  // the same pass finds it. `initialized` is filled by whichever import's
  // `init()` runs first — which is NOT necessarily the one that registered it,
  // so the builder travels with the entry.
  const entry: SharedLibrary | undefined = isShared
    ? {
        build: buildLibrary,
        url: resolvedUrl,
        module: targetModule,
        owner: alias,
        context: childCtx,
        child,
        variables: importVariables,
        secrets: importSecrets,
        resources: new Map([...borrowed].map(([name, b]) => [name, b.instance])),
        needs: supplies,
        declaredVariables: libraryInputs.variables,
        declaredSecrets: libraryInputs.secrets,
        inputShapes,
        lang: moduleLangOf(moduleManifest),
        exportEntries,
        kindEntries,
        exportedResourceNames,
        exportedKindSuffixes,
      }
    : undefined;
  if (entry) registry.set(resolvedUrl, entry);

  // The alias registrations are an EFFECT on the create frame, not bare calls:
  // an import whose `init()` fails is discarded and re-created on the next pass,
  // so an alias left registered would be re-registered against a module context
  // that already has it — and the abandoned child context would linger with no
  // owner. One effect, because the four registrations are one act: an alias
  // resolving kinds through a module whose instances are gone is not a state
  // this controller should be able to produce.
  await ctx
    .effect(`import alias ${alias}`, async () => {
      if (scopeRun) {
        // Instance names for the scope run only — never a module alias, so no
        // kind or module function resolves through it.
        const unregister = scopeRun.registerScopedImport(alias, {
          names: new Set(exportedResourceNames),
          terminal: (name) => childCtx.getTerminalExport(name),
        });
        return {
          result: undefined,
          inverse: () => {
            unregister();
            if (!isShared) ctx.moduleContext.detachChild(child);
          },
        };
      }
      ctx.registerModuleImport(alias, targetModule, exportedKindSuffixes);

      // Publish the child's exported instances to the parent so cross-module `!ref Alias.name`
      // (Phase 5 injection / boot targets) and `${{ resources.Alias.name }}` (CEL value-flow)
      // resolve. The gate is `exports.resources`; the child's terminal getter is read lazily —
      // it exists after this import's init() built the child's export table. Handing the parent
      // the child's TERMINAL getter (not a wrapper) keeps resolution O(1) across re-export hops.
      (ctx.moduleContext as ModuleContext).registerImportedScope(
        alias,
        exportedResourceNames,
        (name) => childCtx.getTerminalExport(name),
        // A CEL call through this alias to a name the library declares but does
        // not export is refused as unexported, not as naming nothing.
        (name) => childCtx.declaredManifestFor(name) !== undefined,
      );
      // Same for kinds: `kind: Alias.Kind` resolves through the child's exported-kind table,
      // covering both locally-defined and transitively re-exported kinds in O(1).
      (ctx.moduleContext as ModuleContext).registerImportedKindScope(alias, childCtx);

      return {
        result: undefined,
        inverse: () => {
          (ctx.moduleContext as ModuleContext).unregisterImport(alias);
          // The child context goes with the alias: it was spawned for this
          // import and nothing else can reach it once the alias is gone. A
          // SINGLETON is the exception — the root owns it and other imports may
          // still hold it, so only the alias is given up.
          if (!isShared) ctx.moduleContext.detachChild(child);
        },
      };
    })
    .perform();

  // Return a ResourceInstance whose snapshot() surfaces the exported values under
  // resources.<alias>: the import's variables/secrets plus each exported instance's own
  // snapshot keyed by name (the CEL value-flow surface for Provider-style exports).
  // The kernel's generic setResource() stores the result under resources.<alias>.
  return {
    snapshot: async () => {
      const exported: Record<string, unknown> = {};
      for (const name of exportedResourceNames) {
        // Through the shared publication policy, not the raw snapshot: an
        // exported instance's observed state stays withheld until it starts and
        // is validated against its `status:` on this side of the boundary too.
        const target = childCtx.getExported(name);
        if (target?.instance) {
          exported[name] = await publishedPropsOf(
            target.kind,
            name,
            target.instance,
            childCtx.effectiveKind,
          );
        }
      }
      return {
        variables: importVariables,
        secrets: importSecrets,
        ...exported,
      };
    },
    // The library's resources ARE this import's allocation, and tearing the
    // child context down is what undoes it — so the two are one effect rather
    // than an init/teardown pair the kernel had to trust were inverses.
    init: (importCtx) =>
      importCtx.effect("library resources", async () => {
        if (entry) {
          // Memoized on the ENTRY, so whichever import's `init()` runs first
          // does the work and every other awaits the same promise. It is not
          // necessarily the import that registered it: a root import registers
          // the singleton during the create sub-phase, while a nested import
          // inside another library borrows it during that library's init — and
          // the nested one's `init()` can then run first.
          await (entry.initialized ??= entry.build());
          // The root owns it wherever first reached: a scope run instantiating
          // it after boot puts it in the application's co-referrer tree.
          if (scopeRun) ctx.reindexCoReferrers();
          // No inverse: the ROOT owns a singleton, and an import that gave it up
          // would close a library its siblings still hold.
          return { result: undefined };
        }
        await buildLibrary();
        if (scopeRun) {
          // This run's own instance: its co-referrers are indexed for the run.
          let withdraw: () => void;
          try {
            withdraw = ctx.indexScopedLibrary(childCtx, {
              alias,
              holder: scopeRun.scopeHolders[scopeRun.scopeHolders.length - 1] ?? "",
              field: scopeRun.scopeField ?? "",
            });
          } catch (error) {
            await child.teardownResources();
            throw error;
          }
          // A `shared` library its build first instantiated is the root's.
          ctx.reindexCoReferrers();
          return {
            result: undefined,
            inverse: () => {
              withdraw();
              return child.teardownResources();
            },
          };
        }
        return { result: undefined, inverse: () => child.teardownResources() };
      }),
  };
}

/**
 * A second (or third) import of a library already instantiated as a singleton.
 *
 * Nothing is fetched, parsed or analyzed: the registry hit means the library is
 * built and shared, so this import only has to agree with it and register its
 * own alias. What it must NOT do is re-register the manifests, re-initialize the
 * resources, or claim any part of the teardown.
 */
function borrowSharedLibrary(
  entry: SharedLibrary,
  alias: string,
  resource: any,
  borrowed: Map<string, BorrowedResource>,
  supplies: ReadonlyMap<string, NeedSupplyValue>,
  ctx: BuiltinControllerContext,
): ResourceInstance {
  assertNoSharedOverride(resource, alias, entry.module);
  const settledInputs = settleImportBlocks(
    resource,
    importBlocksOf(resource, ctx),
    { variables: entry.declaredVariables, secrets: entry.declaredSecrets },
    alias,
    ctx,
    entry.lang,
    entry.inputShapes,
  );
  const { variables: importVariables, secrets: importSecrets } = settledInputs;
  if (settledInputs.redacted.length > 0) {
    (ctx.moduleContext as unknown as ModuleContext).addRedactedValues(settledInputs.redacted);
  }
  validateRequiredInputs(entry.declaredVariables, importVariables, "variables");
  validateRequiredInputs(entry.declaredSecrets, importSecrets, "secrets");
  assertSharedInputsAgree(entry, alias, importVariables, importSecrets, borrowed, supplies);

  const childCtx = entry.context;
  const exportedResourceNames = [...entry.exportedResourceNames];

  return {
    snapshot: async () => {
      const exported: Record<string, unknown> = {};
      for (const name of exportedResourceNames) {
        const target = childCtx.getExported(name);
        if (target?.instance) {
          exported[name] = await publishedPropsOf(
            target.kind,
            name,
            target.instance,
            childCtx.effectiveKind,
          );
        }
      }
      return { variables: importVariables, secrets: importSecrets, ...exported };
    },
    init: (importCtx) =>
      importCtx
        .effect(`import alias ${alias}`, async () => {
          const scopeRun = ctx.scopeRunContext();
          if (scopeRun) {
            return {
              result: undefined,
              inverse: scopeRun.registerScopedImport(alias, {
                names: new Set(exportedResourceNames),
                terminal: (name) => childCtx.getTerminalExport(name),
              }),
            };
          }
          ctx.registerModuleImport(
            alias,
            entry.module,
            entry.exportedKindSuffixes ? [...entry.exportedKindSuffixes] : undefined,
          );
          (ctx.moduleContext as ModuleContext).registerImportedScope(
            alias,
            exportedResourceNames,
            (name) => childCtx.getTerminalExport(name),
            (name) => childCtx.declaredManifestFor(name) !== undefined,
          );
          (ctx.moduleContext as ModuleContext).registerImportedKindScope(alias, childCtx);
          return {
            result: undefined,
            // Only the alias: the root owns the library and the imports that
            // instantiated it are still holding it.
            inverse: () => (ctx.moduleContext as ModuleContext).unregisterImport(alias),
          };
        })
        // The singleton may not be built yet — this import's `init()` can run
        // before the one that registered it. Start it if nobody has; otherwise
        // await the one promise everybody shares.
        .effect("shared library", async () => {
          await (entry.initialized ??= entry.build());
          return { result: undefined };
        }),
  };
}

/** An import's `variables:` / `secrets:`, evaluated in the importer's scope. */
function importBlocksOf(
  resource: any,
  ctx: BuiltinControllerContext,
): { variables: Record<string, unknown>; secrets: Record<string, unknown> } {
  return {
    variables: (ctx.expandValue(resource.variables, {}) as Record<string, unknown>) ?? {},
    secrets: (ctx.expandValue(resource.secrets, {}) as Record<string, unknown>) ?? {},
  };
}

/** The entries of `block` named in `names`. */
function pickEntries(block: Record<string, unknown> | undefined, names: ReadonlySet<string>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const name of names) if (block && Object.hasOwn(block, name)) out[name] = block[name];
  return out;
}

/** The kernel's own validator, for the shapes no configuration varies. */
function kernelSchemas(ctx: BuiltinControllerContext) {
  return {
    registered: ctx.registeredSchemas(),
    compile: (schema: Record<string, any>, ownValues?: OwnValuePositions) =>
      ctx.registeredSchemas().compile(schema, { persist: false, ownValues }),
  };
}

/** One validator per distinct set of shapes a library's imports validate
 *  against, kept with the library's scope. */
const isolatedValidators = new WeakMap<LibraryScope, Map<string, SchemaValidator>>();
function isolatedValidatorsOf(scope: LibraryScope) {
  return (shapes: ReadonlyMap<string, Record<string, any>>): SchemaValidator => {
    let byShapes = isolatedValidators.get(scope);
    if (!byShapes) isolatedValidators.set(scope, (byShapes = new Map()));
    const key = JSON.stringify([...shapes].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
    let validator = byShapes.get(key);
    if (!validator) {
      validator = new SchemaValidator();
      for (const [id, shape] of shapes) validator.addSchema(id, shape);
      byShapes.set(key, validator);
    }
    return validator;
  };
}

/** An import's evaluated `variables:` / `secrets:` (`written`), defaulted from
 *  the library's declaration, settled against it through `shapes`, and each in
 *  the numeric representation the library declares for it. */
function settleImportBlocks(
  resource: any,
  written: { readonly variables: Record<string, unknown>; readonly secrets: Record<string, unknown> },
  declared: { readonly variables: Record<string, unknown>; readonly secrets: Record<string, unknown> },
  alias: string,
  ctx: BuiltinControllerContext,
  libraryLang: string | null,
  shapes: ImportInputShapes,
): { variables: Record<string, unknown>; secrets: Record<string, unknown>; redacted: string[] } {
  // A text the import writes is the importing module's, in its language.
  const langs = {
    importer: ctx.langOfModuleFile(resource.metadata?.source ?? (ctx.moduleContext as ModuleContext).source),
    library: libraryLang,
  };
  const settle = (block: "variables" | "secrets") => {
    const entries = declared[block];
    const params = textParametersOfBlock(entries, block);
    const expanded = written[block];
    const origins = textParameterOrigins(params, resource[block], expanded, alias);
    const supplied = applyDefaults(expanded, entries);
    for (const name of origins.computed) delete supplied[name];
    shapes.refuseUnresolved(block, supplied);
    const settled = settleImportInputs(supplied, entries, block, alias, shapes.compile, acceptsWith(ctx), shapes.resolve);
    return {
      values: settleTextParameters(settled.values, expanded, params, origins, langs, alias, shapes.compile),
      redacted: settled.redacted,
    };
  };
  const variables = settle("variables");
  const secrets = settle("secrets");
  return {
    variables: normalizeModuleInputs(variables.values, declared.variables, shapes.resolve),
    secrets: normalizeModuleInputs(secrets.values, declared.secrets, shapes.resolve),
    redacted: [...variables.redacted, ...secrets.redacted],
  };
}

/**
 * Fill in library-declared `default:` values for any input the importer left
 * unset. Mirrors the root Application's env defaulting: a provided value (incl.
 * an explicit `null`) wins; otherwise the contract default applies. Returns a new
 * object — the resolved input map is never mutated in place.
 */
function applyDefaults(
  provided: Record<string, unknown>,
  schemaDefs: Record<string, any>,
): Record<string, unknown> {
  const out = { ...provided };
  for (const [key, def] of Object.entries(schemaDefs)) {
    if (typeof def !== "object" || def === null || !("default" in def)) continue;
    if (out[key] === undefined || out[key] === null) {
      out[key] = def.default;
    }
  }
  return out;
}

function validateRequiredInputs(
  schemaDefs: Record<string, any>,
  provided: Record<string, unknown>,
  kind: "variables" | "secrets",
): void {
  for (const [key, def] of Object.entries(schemaDefs)) {
    const isRequired = typeof def === "object" && def !== null && !("default" in def);
    if (isRequired && !(key in provided)) {
      throw new Error(`Required ${kind} input "${key}" not provided for module import`);
    }
  }
}


/** One instance handed down to a library's declared `resources:` input, with the
 *  manifest it was DECLARED with — the declaration is what a projected contract
 *  and a `status:` reading are resolved against, so it travels with the
 *  instance rather than being re-derived on the far side. */
interface BorrowedResource {
  manifest: ResourceManifest;
  instance: ResourceInstance;
}

/**
 * Resolve every `resources:` entry this import supplies to a live instance, in
 * the IMPORTER's scope.
 *
 * A name that is registered here but not yet initialized defers
 * (`ERR_LOCAL_REF_PENDING`); one that names nothing at all is a hard
 * `ERR_REF_UNRESOLVED`, since no later pass will produce it. The two are kept
 * apart because the init-failure classifier reads the first as derived — the
 * import never ran — and the second as the root cause it is.
 */
function resolveBorrowedResources(
  resource: any,
  ctx: BuiltinControllerContext,
): Map<string, BorrowedResource> {
  const out = new Map<string, BorrowedResource>();
  const alias = resource.metadata.name as string;
  for (const [name, value] of Object.entries(readSuppliedResources(resource))) {
    const ref = isResolvedReference(value) ? value : undefined;
    const targetName = ref?.name;
    if (!targetName) {
      throw new RuntimeError(
        "ERR_REF_UNRESOLVED",
        `Import '${alias}': resource input '${name}' must be a '!ref' to a resource this module declares.`,
      );
    }
    const targetAlias = ref?.alias;
    const instance =
      targetAlias && targetAlias !== "Self"
        ? ctx.moduleContext.resolveImportedInstance(targetAlias, targetName)
        : ctx.moduleContext.getInstance?.(targetName);
    if (!instance) {
      const label = targetAlias ? `${targetAlias}.${targetName}` : targetName;
      throw new RuntimeError(
        targetAlias && targetAlias !== "Self"
          ? "ERR_CROSS_MODULE_REF_PENDING"
          : "ERR_LOCAL_REF_PENDING",
        `Import '${alias}': resource input '${name}' → '${label}' is not available yet ` +
          `(deferring to a later init pass).`,
      );
    }
    const manifest =
      ctx.moduleContext.resolveDeclaredManifest?.(targetName, targetAlias) ??
      ({ kind: (ref as { kind?: string }).kind ?? "", metadata: { name: targetName } } as ResourceManifest);
    out.set(name, { manifest, instance });
  }
  return out;
}

/** The runtime half of `validate-resource-inputs`: a library reached through a
 *  programmatic load never passed `telo check`, so the boundary is enforced
 *  here too. Kind acceptance is deliberately NOT re-tested — that is a static
 *  question about declarations, and the kernel holds instances. */
function validateResourceInputs(
  declared: ReadonlyArray<{ name: string; kind: string; optional: boolean }>,
  supplied: ReadonlyMap<string, BorrowedResource>,
  targetModule: string,
): void {
  for (const entry of declared) {
    if (supplied.has(entry.name) || entry.optional) continue;
    throw new RuntimeError(
      "ERR_MANIFEST_VALIDATION_FAILED",
      `Required resource input "${entry.name}" (kind '${entry.kind}') not provided for import of ` +
        `module '${targetModule}'.`,
    );
  }
  const names = new Set(declared.map((d) => d.name));
  for (const name of supplied.keys()) {
    if (names.has(name)) continue;
    throw new RuntimeError(
      "ERR_MANIFEST_VALIDATION_FAILED",
      `Resource input "${name}" is not declared by module '${targetModule}'. Declared inputs: ` +
        `${declared.map((d) => d.name).join(", ") || "(none)"}.`,
    );
  }
}

/** One need an import supplies, resolved in the importer's scope: a fulfilment
 *  handed down whole (null for a need of the importer bound to nothing —
 *  `unrequired` when it is not optional, so the running configuration does not
 *  require it), or the evaluated values of a field-by-field supply. */
export type NeedSupplyValue =
  | { form: "whole"; source: string; fulfilment: NeedFulfilment | null; unrequired?: boolean }
  | { form: "fields"; values: Record<string, unknown> };

/**
 * Resolve every `needs:` entry this import supplies, in the IMPORTER's scope.
 *
 * Whole: the `!ref` names a need or a fulfilment the importer declares. A name
 * registered but not yet created defers (`ERR_LOCAL_REF_PENDING`); one naming
 * nothing is `ERR_REF_UNRESOLVED`. Field by field: the values are evaluated
 * here, once, after every resource they read has been created.
 */
function resolveNeedSupplies(
  resource: any,
  ctx: BuiltinControllerContext,
): Map<string, NeedSupplyValue> {
  const out = new Map<string, NeedSupplyValue>();
  const alias = resource.metadata.name as string;
  const importer = ctx.moduleContext as unknown as ModuleContext;
  const pending = (name: string, label: string): never => {
    throw new RuntimeError(
      "ERR_LOCAL_REF_PENDING",
      `Import '${alias}': need '${label}' reads '${name}', which is not available yet ` +
        `(deferring to a later init pass).`,
    );
  };
  for (const [name, value] of Object.entries(readSuppliedNeeds(resource))) {
    const supply = needSupplyOf(value);
    if (supply.form === "invalid") {
      throw new RuntimeError(
        "ERR_NEED_SLOT_MISMATCH",
        `Import '${alias}': need '${name}' must be a '!ref' to a need or fulfilment this module ` +
          `declares, or a map of the need type's fields.`,
      );
    }
    if (supply.form === "fields") {
      for (const read of celResourceReads({ fields: supply.fields } as unknown as ResourceManifest)) {
        if (importer.hasManifest(read) && !importer.resourceInstances.has(read)) pending(read, name);
      }
      const values = (ctx.expandValue(supply.fields, {}) as Record<string, unknown>) ?? {};
      out.set(name, { form: "fields", values });
      continue;
    }
    const target = supply.target;
    if (target.alias !== undefined && target.alias !== "Self") {
      throw new RuntimeError(
        "ERR_REF_UNRESOLVED",
        `Import '${alias}': need '${name}' → '${target.source}' names another module's resource. A ` +
          `need is supplied whole by a '!ref' to a need or fulfilment this module declares.`,
      );
    }
    if (importer.isAbsentNeed(target.name)) {
      out.set(name, {
        form: "whole",
        source: target.source,
        fulfilment: null,
        unrequired: importer.isUnrequiredNeed(target.name),
      });
      continue;
    }
    const instance = importer.resourceInstances.get(target.name)?.instance;
    if (!instance) {
      if (importer.hasManifest(target.name)) pending(target.name, name);
      throw new RuntimeError(
        "ERR_REF_UNRESOLVED",
        `Import '${alias}': need '${name}' → '${target.source}' names no need or fulfilment this ` +
          `module declares.`,
      );
    }
    if (!isNeedFulfilment(instance)) {
      throw new RuntimeError(
        "ERR_REFERENCE_KIND_MISMATCH",
        `Import '${alias}': need '${name}' → '${target.source}' is not a need or a fulfilment of ` +
          `a need type.`,
      );
    }
    out.set(name, { form: "whole", source: target.source, fulfilment: instance });
  }
  return out;
}

/**
 * Bind each need the library declares to what fulfils it: the fulfilment an
 * import handed down whole, a fulfilment built from its field-by-field supply
 * (owned by the importer, whose redaction set its sensitive values join), one
 * built from what the environment holds for a need nothing supplies (owned by
 * the library, whose context it is bound in), or — for an optional need with
 * none of those, or one the running configuration does not require — nothing.
 * The load bound such a need to `null` (`environmentNeed`), or the importer
 * forwards one it does not require; each is returned in `unrequired`.
 */
function bindNeedSupplies(
  moduleManifest: ResourceManifest,
  supplies: ReadonlyMap<string, NeedSupplyValue>,
  libraryRegistry: { resolveKind(kind: string): string | undefined; resolveDefinition(kind: string): any },
  alias: string,
  needPath: readonly string[],
  ctx: BuiltinControllerContext,
): {
  bindings: Map<string, { manifest: ResourceManifest; fulfilment: NeedFulfilment } | null>;
  unrequired: Set<string>;
} {
  const out = new Map<string, { manifest: ResourceManifest; fulfilment: NeedFulfilment } | null>();
  const unrequired = new Set<string>();
  const targetModule = moduleManifest.metadata.name as string;
  const needs = readNeeds(moduleManifest);
  const declared = new Set(needs.map((need) => need.name));
  for (const name of supplies.keys()) {
    if (declared.has(name)) continue;
    throw new RuntimeError(
      "ERR_NEED_UNDECLARED",
      `Import '${alias}' supplies need '${name}', which module '${targetModule}' does not declare. ` +
        `Declared needs: ${[...declared].join(", ") || "(none)"}.`,
    );
  }
  for (const need of needs) {
    const type = libraryRegistry.resolveKind(need.kind) ?? need.kind;
    const shownType = quoteKind(type, undefined, need.kind);
    const shape = needTypeOf(libraryRegistry.resolveDefinition(type));
    if (!shape) {
      throw new RuntimeError(
        "ERR_NEED_TYPE_UNRESOLVED",
        `Module '${targetModule}': need '${need.name}' names kind '${need.kind}', which is not a ` +
          `need type.`,
      );
    }
    const manifest = {
      kind: need.kind,
      metadata: { name: need.name, module: targetModule },
    } as unknown as ResourceManifest;
    const supply = supplies.get(need.name);
    if (!supply) {
      const path = [...needPath, need.name];
      const fromEnvironment = environmentNeed(ctx.moduleContext, path);
      if (fromEnvironment) {
        out.set(need.name, { manifest, fulfilment: needFulfilment(type, shape, fromEnvironment) });
        continue;
      }
      if (need.optional || fromEnvironment === null) {
        // The load read nothing for a need it requires only where the running
        // configuration does, so `null` for a required one is that verdict.
        if (!need.optional) unrequired.add(need.name);
        out.set(need.name, null);
        continue;
      }
      throw new RuntimeError(
        "ERR_NEED_UNMET",
        `Need '${path.join(".")}' (type ${shownType}, declared by module '${targetModule}') is ` +
          `required and nothing supplies it. Supply it at the import ('needs: { ${need.name}: … }'), ` +
          `or mark it 'optional: true'.`,
      );
    }
    if (supply.form === "whole") {
      if (supply.fulfilment === null) {
        if (!need.optional && supply.unrequired) unrequired.add(need.name);
        else if (!need.optional) {
          throw new RuntimeError(
            "ERR_NEED_FORWARD_INCOMPATIBLE",
            `Import '${alias}': need '${need.name}' is required by module '${targetModule}', and ` +
              `'${supply.source}' is an optional need nothing supplied.`,
          );
        }
        out.set(need.name, null);
        continue;
      }
      if (supply.fulfilment.type !== type) {
        throw new RuntimeError(
          "ERR_REFERENCE_KIND_MISMATCH",
          `Import '${alias}': need '${need.name}' is need type ` +
            `${quoteKind(type, ctx.moduleContext as ModuleContext)}, and '${supply.source}' ` +
            `is ${quoteKind(supply.fulfilment.type, ctx.moduleContext as ModuleContext)}.`,
        );
      }
      refuseGeneratedValue(
        `Import '${alias}': need '${need.name}'`,
        type,
        shape,
        need.parameters,
        supply.fulfilment.fields,
        (field) => `'${supply.source}' field '${field}'`,
        shownType,
      );
      out.set(need.name, { manifest, fulfilment: supply.fulfilment });
      continue;
    }
    for (const key of Object.keys(supply.values)) {
      if (key in shape.fields) continue;
      throw new RuntimeError(
        "ERR_NEED_FIELD_UNDECLARED",
        `Import '${alias}': need '${need.name}': field '${key}' is not declared by need type ` +
          `${shownType}. Fields: ${Object.keys(shape.fields).join(", ") || "(none)"}.`,
      );
    }
    const missing = shape.required.filter((field) => supply.values[field] === undefined);
    if (missing.length > 0) {
      throw new RuntimeError(
        "ERR_NEED_SLOT_MISMATCH",
        `Import '${alias}': need '${need.name}' does not yield the required field(s) ` +
          `${missing.map((f) => `'${f}'`).join(", ")} of need type ${shownType}.`,
      );
    }
    // A field of a type with members (a URL) reads its text, or an object of its
    // members whose expressions the importer evaluated, and is held to its slot's
    // arguments; anything else is the type's own refusal, naming the field.
    const values: Record<string, unknown> = { ...supply.values };
    for (const [field, schema] of Object.entries(shape.fields)) {
      const slot = membersSlotOf(schema);
      if (!slot || values[field] === undefined) continue;
      const settled = settleMembersValue(schema, slot, values[field], acceptsWith(ctx));
      if ("reason" in settled) {
        throw membersRefusal(
          slot,
          `Import '${alias}': need '${need.name}'`,
          `field '${field}' is not a ${slot.entry.name}: ${settled.reason}`,
        );
      }
      values[field] = settled.value;
    }
    try {
      ctx.validateSchema(
        values,
        liftFragmentDefs({
          type: "object",
          properties: shape.fields,
        }),
      );
    } catch (err) {
      throw new RuntimeError(
        "ERR_RESOURCE_SCHEMA_VALIDATION_FAILED",
        `Import '${alias}': need '${need.name}' does not match need type ${shownType}: ` +
          `${err instanceof Error ? err.message : String(err)}`,
      );
    }
    refuseGeneratedValue(
      `Import '${alias}': need '${need.name}'`,
      type,
      shape,
      need.parameters,
      values,
      (field) => `field '${field}'`,
      shownType,
    );
    if (type === DURABLE_DIRECTORY_TYPE) {
      refuseUnusableDirectories([
        {
          subject: `need '${[...needPath, need.name].join(".")}'`,
          directory: values.path,
          source: `the field-by-field supply at import '${alias}'`,
        },
      ]);
    }
    const fulfilment = needFulfilment(type, shape, values);
    // An anonymous fulfilment is the importer's, so its values are redacted
    // there as well as in every context it is bound to.
    (ctx.moduleContext as unknown as ModuleContext).addRedactedValues(fulfilment.sensitiveValues);
    out.set(need.name, { manifest, fulfilment });
  }
  return { bindings: out, unrequired };
}

/** A controller context's validator as the question an argument check asks. */
function acceptsWith(ctx: BuiltinControllerContext): SchemaAccepts {
  return (schema, value) => ctx.createSchemaValidator(schema).isValid(value);
}

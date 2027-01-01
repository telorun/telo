import {
  deriveContext,
  nowUnixNano,
  RuntimeError,
  UNCANCELLABLE_CONTEXT,
} from "@telorun/sdk";
import { BOOT_RUN_ENDED, StreamOwner } from "./held-streams.js";
import type { ScopeConfig } from "./logging/scope-config.js";
import { parseTraceParent } from "./logging/trace-parent.js";
import type {
  BootTarget,
  ControllerPolicy,
  Invocable,
  InvokeContext,
  Logger,
  ModuleContext as IModuleContext,
  ResourceInstance,
  ResourceManifest,
} from "@telorun/sdk";
import type { CelTimestamp, EmitEvent, InstanceFactory, TraceCarrier } from "@telorun/sdk";
import {
  errorTypeOf,
  isCompiledValue,
  membersEntryOfValue,
  plainScalar,
  redactedTextsOf,
} from "@telorun/sdk";
import { EVALUATION_NOW_KEY, MODULE_CALL_DISPATCH_KEY } from "@telorun/templating";
import { BesideValue, type BesideBuild } from "./beside-build.js";
import type { OutgoingGeneration } from "./outgoing-generation.js";
import { EvaluationContext, servingHolder, type StartedFrom } from "./evaluation-context.js";
import type { DispatchCaller } from "./failure-location.js";
import { startBootEntries } from "./boot-entries.js";
import { ModuleFunctionTable, splitQualifiedCall } from "./module-functions.js";
import { isNeedFulfilment, type NeedFulfilment } from "./need-fulfilment.js";
import { Holder } from "./holder.js";
import { moduleScopeId } from "./module-scope-id.js";
import { builtFor } from "./runtime-reads.js";
import { quoteKind, resolvedReference, type AnalysisRegistry, type KindSpelling } from "@telorun/analyzer";

/** Where a call through an import alias stands. */
export type ImportedFunctionTarget =
  | { readonly status: "no-import" }
  | { readonly status: "not-exported"; readonly declared: boolean }
  | { readonly status: "pending" }
  | {
      readonly status: "ready";
      readonly kind: string;
      readonly instance: ResourceInstance;
      readonly manifest?: ResourceManifest;
    };

function collectSecretValues(secrets: Record<string, unknown>): Set<string> {
  const values = new Set<string>();
  for (const value of Object.values(secrets)) {
    if (typeof value === "string" && value.length > 0) {
      values.add(value);
      continue;
    }
    // A secret of a type with members (a URL) is secret whole, written as its text,
    // and each sensitive member it holds is redacted on its own too.
    const text = membersEntryOfValue(value) ? plainScalar(value) : undefined;
    if (typeof text === "string" && text.length > 0) values.add(text);
    for (const held of redactedTextsOf(value)) values.add(held);
  }
  return values;
}

/** `resources` with `readings` in place of what was published under `replaced`. */
function withReadings(
  resources: Record<string, unknown>,
  replaced: Iterable<string>,
  readings: ReadonlyMap<string, unknown>,
): Record<string, unknown> {
  const next = { ...resources };
  for (const name of replaced) delete next[name];
  return Object.assign(next, Object.fromEntries(readings));
}

/** `lookupKind`'s refusal of a kind the import's `exports.kinds` does not list:
 *  carrying the resolved module and the kind's name, so a caller holding the
 *  definitions can first ask whether the module declares the kind at all. */
export class KindNotExportedError extends Error {
  /** @param module the module's identity; `names` names it in the message. */
  constructor(
    readonly kind: string,
    readonly module: string,
    readonly name: string,
    alias: string,
    exported: readonly string[],
    names: KindSpelling,
  ) {
    super(
      `Kind ${quoteKind(`${module}.${name}`, names, kind)} is not exported by module ` +
        `'${names.moduleNameOf?.(module) ?? module}' (imported as '${alias}'). ` +
        `Exported kinds: ${exported.join(", ")}`,
    );
  }
}

/**
 * Persistent, module-scoped context. Reserved CEL namespaces:
 * variables, secrets, needs, resources, ports (Application-only).
 *
 * Unlike the base EvaluationContext, ModuleContext is stateful and mutable:
 * variables/secrets/needs/resources accumulate during multi-pass initialization and
 * the context record is rebuilt on each mutation. Import aliases are tracked
 * here for alias-prefixed kind resolution (e.g. MyImport.Http.Route).
 *
 * Imported modules are surfaced under resources.<alias> alongside local
 * resources — no separate imports namespace needed.
 */
export class ModuleContext extends EvaluationContext implements IModuleContext {
  private _variables: Record<string, unknown>;
  private _secrets: Record<string, unknown>;
  private _resources: Record<string, unknown>;
  /** The module's own needs, each its fulfilment's fields or null. */
  private _needs: Record<string, unknown> = {};
  /** Resolved inbound ports (`ports.<name>` → integer). Application-only:
   *  populated on the root context from the Application's `ports` block;
   *  imported child modules keep this empty. */
  private _ports: Record<string, unknown> = {};
  /** The module doc's own `metadata`, published as `module.<field>` so a
   *  manifest can read its own version instead of restating it. Per module, not
   *  per application: an imported library's resources read the LIBRARY's
   *  metadata, which is the only reading that is true of them. */
  private _module: Record<string, unknown> = {};

  /** Maps import alias → real module name for kind resolution. */
  private readonly importAliases = new Map<string, string>();

  /** The aliases crossing no import boundary: `Self`, the module's own name, `Telo`. */
  private readonly ungatedAliases = new Set<string>();

  /** Maps import alias → allowed kind names, i.e. the target's `exports.kinds` gate.
   *  A registered set is authoritative: only listed kinds resolve, and an empty set
   *  exports nothing. An absent entry is unrestricted, which today covers two cases —
   *  `registerUngatedAlias` (aliases crossing no import boundary: `Self`, the `Telo`
   *  built-ins) and an import whose target declares no `exports.kinds` at all (the
   *  legacy permissive default, kept so already-published module versions stay
   *  importable). Only the latter disappears when kinds go private by default. */
  private readonly importedKinds = new Map<string, Set<string>>();

  /** Maps import alias → its child context's exported instances. Registered by the
   *  Telo.Import controller; read when resolving a cross-module `!ref Alias.name`
   *  reference (Phase 5 injection and boot targets). `names` is the import's
   *  `exports.resources` gate — only listed instances are reachable. `terminal`
   *  returns the child's pre-flattened terminal getter for a name (a closure that
   *  points directly at the OWNING context's instance, however many re-export hops
   *  away), so resolution stays O(1) regardless of re-export depth. */
  private readonly importedScopes = new Map<
    string,
    {
      names: Set<string>;
      /** Whether the library declares `name` at all, exported or not — what
       *  tells a call to an unexported function from one to nothing. */
      declares: (name: string) => boolean;
      terminal: (
        name: string,
      ) =>
        | (() =>
            | { kind: string; instance: ResourceInstance; manifest?: ResourceManifest }
            | undefined)
        | undefined;
    }
  >();

  /** This module's flattened export table: export name → terminal getter. A local
   *  export's getter reads this context's own `resourceInstances`; a re-export
   *  (`!ref Alias.name`) holds the SAME closure object as the owner's entry, copied
   *  by reference at build time so depth adds no resolution hops. Built once by the
   *  Telo.Import controller after this module's own imports have initialized. */
  private readonly exportedGetters = new Map<
    string,
    () => { kind: string; instance: ResourceInstance } | undefined
  >();

  /** This module's flattened exported-KIND table: exported kind suffix → canonical
   *  `<owningModule>.<Kind>`. A local exported kind maps to `<thisModule>.<Kind>`; a
   *  re-export (`exports.kinds: [Alias.Kind]`) copies the source import's already-canonical
   *  string, so depth adds no resolution hops. Built by `buildExportTable`. */
  private readonly exportedKinds = new Map<string, string>();

  /** Maps import alias → the imported library's context. Registered by the Telo.Import
   *  controller; consulted by `resolveKind` so an imported library's kinds — local OR
   *  transitively re-exported — resolve to their true owning module in O(1), and by
   *  `resolveKindScope` for the context that declares them. */
  private readonly importedKindScopes = new Map<string, ModuleContext>();

  /** Exported kind suffix → the context that declares it: this module for a local kind,
   *  the source import's declaring context for a re-export. Built with `exportedKinds`. */
  private readonly exportedKindScopes = new Map<string, ModuleContext>();

  /**
   * Resolved controller-selection policy for this module's `Telo.Definition`s.
   * Stamped by the parent `Telo.Import` controller from the import's `runtime:`
   * field; read by `Telo.Definition.init` (via `ResourceContext.getControllerPolicy`)
   * when invoking `ControllerLoader.load`. `undefined` means "no policy set" —
   * loader treats it as `auto`.
   */
  private _controllerPolicy: ControllerPolicy | undefined;

  /** The analysis registry as THIS module instance's running configuration holds
   *  it (`AnalysisRegistry.forConfiguration`): every kernel read of a named shape
   *  for a kind this module declares goes through it. */
  private readonly _analysisView = new BesideValue<AnalysisRegistry | undefined>(undefined);

  setAnalysisView(view: AnalysisRegistry | undefined): void {
    this._analysisView.set(view);
  }

  override moduleNameOf(identity: string): string {
    const view = this.analysisView;
    return view ? view.moduleNameOf(identity) : super.moduleNameOf(identity);
  }

  /** This module's view, else the nearest enclosing module's. */
  get analysisView(): AnalysisRegistry | undefined {
    const own = this._analysisView.get();
    if (own) return own;
    let cur = this.parent;
    while (cur) {
      if (cur instanceof ModuleContext) return cur.analysisView;
      cur = cur.parent;
    }
    return undefined;
  }

  /**
   * The effective logging configuration for this module context — threshold,
   * redaction, sampling, and the dotted import-alias path that identifies it.
   *
   * Stamped by the parent `Telo.Import` controller, which merges the import's
   * own `logging:` block over its parent's *once*, when the import graph is
   * built. Resolution therefore happens at load and the result is a plain value:
   * there is no per-record lookup and no walk up the import chain at emit time,
   * and it is the same scalar a guest runtime caches across an FFI boundary, so
   * scoping and the FFI threshold cache are one mechanism rather than two.
   * See kernel/specs/logging.md §12.2 and §9.
   */
  private _loggingConfig: ScopeConfig | undefined;

  constructor(
    source: string,
    variables: Record<string, unknown> = {},
    secrets: Record<string, unknown> = {},
    resources: Record<string, unknown> = {},
    private targets: BootTarget[] = [],
    createInstance: InstanceFactory = async () => null,
    emit: EmitEvent,
  ) {
    super(source, {}, createInstance, new Set(), emit);
    this._variables = variables;
    this._secrets = secrets;
    this._resources = resources;
    this._rebuildContext();
  }

  get variables(): Record<string, unknown> {
    return this._variables;
  }

  /** The names the module declares as `variables:`, held or not: a delegated expression may read
   *  a declared name that holds nothing, and no other. Unset, the names the module holds. */
  declaredVariables: ReadonlySet<string> | undefined;

  get secrets(): Record<string, unknown> {
    return this._secrets;
  }

  get needs(): Record<string, unknown> {
    return this._needs;
  }

  get resources(): Record<string, unknown> {
    return this._context.resources as Record<string, unknown>;
  }

  get ports(): Record<string, unknown> {
    return this._ports;
  }

  get module(): Record<string, unknown> {
    return this._module;
  }

  setVariables(vars: Record<string, unknown>): void {
    this._variables = vars;
    this._rebuildContext();
  }

  setPorts(ports: Record<string, unknown>): void {
    this._ports = ports;
    this._rebuildContext();
  }

  setModuleMetadata(metadata: Record<string, unknown>): void {
    this._module = metadata;
    this._rebuildContext();
  }

  /** The boot targets, and the Application declaration writing them — the
   *  caller a failure leaving a target's dispatch is located in. */
  setTargets(vars: BootTarget[], declaration?: ResourceManifest): void {
    this.targets = vars;
    this.targetsDeclaration = declaration;
  }

  private targetsDeclaration: ResourceManifest | undefined;

  setSecrets(secrets: Record<string, unknown>): void {
    this._secrets = secrets;
    this._rebuildContext();
  }

  setResource(name: string, props: Record<string, unknown>): void {
    if (this.besideReadings?.build.asking) this.besideReadings.readings.set(name, props);
    else this._resources = { ...this._resources, [name]: props };
    this._rebuildContext();
  }

  /** What the open build's resources published, which it reads over what runs. */
  private besideReadings: { readonly build: BesideBuild; readonly readings: Map<string, unknown> } | undefined;

  /** `view` is what the load `build` works for makes of this module, and
   *  `calls` are the functions of its imports the build replaces, each as a
   *  call names it. */
  override openBeside(build: BesideBuild, names: ReadonlySet<string>, view?: AnalysisRegistry, calls: Iterable<string> = []): void {
    this.besideReadings = { build, readings: new Map() };
    this._analysisView.open(build, view);
    this.functions.openBeside(build, new Set([...names, ...calls]));
    super.openBeside(build, names);
    this._rebuildContext();
  }

  override closeBeside(adopting?: OutgoingGeneration): void {
    super.closeBeside(adopting);
    this.functions.closeBeside(adopting);
    this._analysisView.close(adopting);
    const { readings } = this.besideReadings!;
    this.besideReadings = undefined;
    if (adopting) this._resources = withReadings(this._resources, this.besideNames, readings);
    this._rebuildContext();
  }

  /**
   * Drop a resource's published reading, so `resources.<name>` reads as absent.
   *
   * What makes an unwind observable to CEL. A compile-eval field is expanded at
   * create time, so a reader rebuilt while its provider's OLD reading was still
   * published would bake that stale value in and succeed — where on a fresh boot
   * the same expansion finds nothing and defers until the provider is back. This
   * is what makes the two agree.
   */
  override clearPublishedReading(name: string): void {
    if (this.besideReadings?.build.asking) return void this.besideReadings.readings.delete(name);
    if (!(name in this._resources)) return;
    const next = { ...this._resources };
    delete next[name];
    this._resources = next;
    this._rebuildContext();
  }

  setControllerPolicy(policy: ControllerPolicy | undefined): void {
    this._controllerPolicy = policy;
  }

  getControllerPolicy(): ControllerPolicy | undefined {
    return this._controllerPolicy;
  }

  setLoggingConfig(config: ScopeConfig | undefined): void {
    this._loggingConfig = config;
  }

  getLoggingConfig(): ScopeConfig | undefined {
    return this._loggingConfig;
  }

  protected override onResourceSnapshotted(name: string, snap: Record<string, unknown>): void {
    this.setResource(name, snap);
  }

  /**
   * A cross-module exported instance has no entry of its own here — it surfaces
   * under `resources.<alias>.<name>`, published by the `Telo.Import` that owns
   * it. So republishing such a name means republishing that import, which is
   * what makes an exported service's observed state readable once the IMPORTER's
   * `targets:` starts it.
   */
  override async publishSnapshot(name: string, instance?: ResourceInstance): Promise<void> {
    await super.publishSnapshot(name, instance);
    if (this.resourceInstances.has(name)) return;
    for (const [alias, scope] of this.importedScopes) {
      if (scope.names.has(name)) await super.publishSnapshot(alias);
    }
  }

  /**
   * Register an imported module under the given alias, gated to the kind names it
   * exports (its `exports.kinds`). Only listed kinds resolve; an empty list exports
   * nothing.
   *
   * `kinds` is `undefined` for exactly one case: the target declares no `exports.kinds`
   * at all, the legacy permissive default that keeps already-published module versions
   * importable. Every such call is a site to delete when kinds go private by default —
   * for an alias that crosses no import boundary use `registerUngatedAlias` instead, so
   * the two never get confused.
   */
  registerImport(alias: string, targetModule: string, kinds?: readonly string[]): void {
    this.importAliases.set(alias, targetModule);
    if (kinds !== undefined) {
      this.importedKinds.set(alias, new Set(kinds));
    }
  }

  /**
   * Undo every registration an alias made — the kind gate, the exported-instance
   * scope and the exported-kind resolver — as ONE operation, because they are
   * one act: an import controller registers all four in `create()` and an alias
   * left half-registered would resolve kinds through a module whose instances
   * are gone. This is the inverse of the create-frame effect that registers
   * them, so an import whose instance is discarded does not leave its alias
   * behind for the retry to collide with.
   */
  unregisterImport(alias: string): void {
    this.importAliases.delete(alias);
    this.ungatedAliases.delete(alias);
    this.importedKinds.delete(alias);
    this.importedScopes.delete(alias);
    this.importedKindScopes.delete(alias);
  }

  /**
   * Register an alias that crosses no import boundary and is therefore never gated:
   * `Self` (a library resolving its own kinds — `exports.kinds` gates importers, not
   * internal use) and the `Telo` built-in namespace. Distinct from an ungated
   * `registerImport` so that making kinds private by default cannot accidentally gate
   * these to nothing, which would break every built-in kind everywhere.
   */
  registerUngatedAlias(alias: string, targetModule: string): void {
    this.importAliases.set(alias, targetModule);
    this.ungatedAliases.add(alias);
  }

  /** The module's own kinds, ungated: `Self` and the name its file writes, each
   *  naming its identity — the key every table holds it under. */
  registerOwnModule(name: string, identity: string): void {
    this.registerUngatedAlias("Self", identity);
    this.registerUngatedAlias(name, identity);
    this._ownName = name;
  }

  private _ownName: string | undefined;

  /** `canonical` as this module spells it: through the first import, in
   *  registration order, that reaches it — undefined when none does. */
  override spellKind(canonical: string): string | undefined {
    const name = canonical.slice(canonical.lastIndexOf(".") + 1);
    for (const alias of this.importAliases.keys()) {
      if (this.ungatedAliases.has(alias)) continue;
      const allowed = this.importedKinds.get(alias);
      if (allowed !== undefined && !allowed.has(name)) continue;
      if (this.lookupKind(`${alias}.${name}`).canonical === canonical) return `${alias}.${name}`;
    }
    return undefined;
  }

  /** Register an import alias's exported instances for cross-module reference resolution.
   *  `names` is the gate (the import's `exports.resources`); `terminal` returns the child
   *  context's pre-flattened terminal getter for a name (existing only after the import's
   *  `init()` built the child's export table). */
  registerImportedScope(
    alias: string,
    names: string[],
    terminal: (
      name: string,
    ) =>
      | (() =>
          | { kind: string; instance: ResourceInstance; manifest?: ResourceManifest }
          | undefined)
      | undefined,
    declares: (name: string) => boolean,
  ): void {
    this.importedScopes.set(alias, { names: new Set(names), declares, terminal });
  }

  /** This module's terminal getter for an exported `name`, or undefined. Read by a parent
   *  import building its own (re-)export table — copying this closure by reference flattens
   *  the chain so resolution never walks hops. */
  getTerminalExport(
    name: string,
  ): (() => { kind: string; instance: ResourceInstance } | undefined) | undefined {
    return this.exportedGetters.get(name);
  }

  /** Every name this module exports an instance under. */
  exportedNames(): string[] {
    return [...this.exportedGetters.keys()];
  }

  /** O(1) resolution of an exported instance owned or re-exported by this module. */
  getExported(name: string): { kind: string; instance: ResourceInstance } | undefined {
    return this.exportedGetters.get(name)?.();
  }

  /** Register the library context an import alias reaches, for its exported kinds. */
  registerImportedKindScope(alias: string, library: ModuleContext): void {
    this.importedKindScopes.set(alias, library);
  }

  protected override holderFor(resource: ResourceManifest): Holder {
    const id = moduleScopeId(resource, this.needPath);
    return new Holder(id, moduleScopeId(resource, []), this, resource.metadata.name, this.opener);
  }

  /** The resource being built or served that makes the call, else the module's
   *  document. */
  protected override callerHere(): Holder | undefined {
    return builtFor(this)?.holder ?? servingHolder() ?? this.documentHolder();
  }

  /** The module's own document, where no import owns the context: the root's and
   *  a shared library's. */
  document: ResourceManifest | undefined;
  private ownHolder: Holder | undefined;

  /** The import that owns this module, else its document. */
  override documentHolder(): Holder | undefined {
    if (this.opener || !this.document) return this.opener;
    return (this.ownHolder ??= new Holder(
      moduleScopeId(this.document, this.needPath),
      moduleScopeId(this.document, []),
      this,
      this.document.metadata.name,
      undefined,
    ));
  }

  /** Whether `holder` is this module's document itself. */
  isOwnDocument(holder: Holder): boolean {
    return holder === this.ownHolder;
  }

  override async teardownResources(): Promise<void> {
    if (!this.opener) this.documentHolder()?.leave();
    await super.teardownResources();
  }

  /** The library context an import alias reaches — a `shared` library's one
   *  context under every alias reaching it — or undefined before the import has
   *  registered it. */
  importedLibrary(alias: string): ModuleContext | undefined {
    return this.importedKindScopes.get(alias);
  }

  /** This module's canonical kind for an exported suffix (local or re-exported), or undefined. */
  getExportedKind(suffix: string): string | undefined {
    return this.exportedKinds.get(suffix);
  }

  /** The context declaring an exported suffix (local or re-exported), or undefined. */
  getExportedKindScope(suffix: string): ModuleContext | undefined {
    return this.exportedKindScopes.get(suffix);
  }

  /** Build this module's flattened export tables from `exports.resources` / `exports.kinds`.
   *  A resource entry is a local export (no alias) or a re-export `Alias.Name` (alias set); a
   *  kind entry is a local kind (no alias) or a re-export `Alias.Kind` (alias set). A local
   *  export gets a fresh terminal getter / `<identity>.<Kind>` canonical, the module named
   *  `moduleName` in a refusal; a re-export copies the
   *  source import's terminal getter / already-canonical kind by reference, collapsing the chain
   *  to a single hop. Called once by the Telo.Import controller after this module's own imports
   *  have initialized (leaves-first), so re-export sources are already registered — an
   *  unresolvable re-export is therefore a permanent misconfiguration and throws here. */
  buildExportTable(
    entries: ReadonlyArray<{ name: string; alias?: string }>,
    kindEntries: ReadonlyArray<{ name: string; alias?: string }>,
    identity: string,
    moduleName: string,
  ): void {
    for (const entry of entries) {
      const name = entry.name;
      if (entry.alias && entry.alias !== "Self") {
        // A re-export resolves against this module's own imports, which have all initialized
        // by now (leaves-first) — so an unresolved source is a permanent misconfiguration, not
        // a transient miss. Surface it instead of silently dropping the export.
        const scope = this.importedScopes.get(entry.alias);
        if (!scope) {
          throw new RuntimeError(
            "ERR_INVALID_REEXPORT",
            `Library '${moduleName}' re-exports '${entry.alias}.${name}' but declares no import ` +
              `aliased '${entry.alias}'. Add it to this library's 'imports', or remove the ` +
              `'exports.resources' entry.`,
          );
        }
        const terminal = scope.terminal(name);
        if (!terminal) {
          throw new RuntimeError(
            "ERR_INVALID_REEXPORT",
            `Library '${moduleName}' re-exports '${entry.alias}.${name}', but the imported ` +
              `library '${entry.alias}' exports no instance named '${name}'.`,
          );
        }
        this.exportedGetters.set(name, terminal);
        continue;
      }
      this.exportedGetters.set(name, () => {
        const inst = this.resourceInstances.get(name);
        if (!inst) return undefined;
        // Canonicalize the authored kind to `<module>.<Kind>` so the cross-module ref shape
        // and event naming are scope-independent (matches resolve-ref-sentinels.ts).
        const rawKind = inst.resource.kind as string;
        const kind = rawKind.startsWith("Self.")
          ? `${identity}.${rawKind.slice("Self.".length)}`
          : rawKind;
        // The manifest rides along because a DECLARATION-derived contract
        // (`x-telo-schema-projection-from`) reads the target's own declaration,
        // and a re-export forwards this getter verbatim — so carrying it here
        // makes it reachable at any depth with no second table.
        return { kind, instance: inst.instance, manifest: inst.resource };
      });
    }
    for (const k of kindEntries) {
      if (k.alias && k.alias !== "Self") {
        const source = this.importedKindScopes.get(k.alias);
        if (!source) {
          throw new RuntimeError(
            "ERR_INVALID_REEXPORT",
            `Library '${moduleName}' re-exports kind '${k.alias}.${k.name}' but declares no ` +
              `import aliased '${k.alias}'. Add it to this library's 'imports', or remove the ` +
              `'exports.kinds' entry.`,
          );
        }
        // A source declaring no `exports.kinds` is ungated (no gate registered for the
        // alias): every kind it declares is reachable, as at check.
        const ungated = !this.importedKinds.has(k.alias);
        const ungatedOwner = ungated ? this.importAliases.get(k.alias) : undefined;
        const canonical =
          source.getExportedKind(k.name) ?? (ungatedOwner ? `${ungatedOwner}.${k.name}` : undefined);
        if (!canonical) {
          throw new RuntimeError(
            "ERR_INVALID_REEXPORT",
            `Library '${moduleName}' re-exports kind '${k.alias}.${k.name}', but the imported ` +
              `library '${k.alias}' exports no kind named '${k.name}'.`,
          );
        }
        this.exportedKinds.set(k.name, canonical);
        this.exportedKindScopes.set(k.name, source.getExportedKindScope(k.name) ?? source);
        continue;
      }
      this.exportedKinds.set(k.name, `${identity}.${k.name}`);
      this.exportedKindScopes.set(k.name, this);
    }
  }

  /** Resolve `Alias.name` to a live exported instance, gated by `exports.resources`.
   *  Returns undefined when the alias is unknown, the name isn't exported, or the import
   *  hasn't built its export table yet (the injection path defers and retries). O(1). */
  override resolveImportedInstance(alias: string, name: string): ResourceInstance | undefined {
    const scope = this.importedScopes.get(alias);
    if (!scope || !scope.names.has(name)) return undefined;
    return scope.terminal(name)?.()?.instance;
  }

  /** The manifest half of `resolveImportedInstance` — what a name was DECLARED
   *  with, for a contract typed from a referenced declaration. */
  override resolveImportedManifest(alias: string, name: string): ResourceManifest | undefined {
    const scope = this.importedScopes.get(alias);
    if (!scope || !scope.names.has(name)) return undefined;
    return scope.terminal(name)?.()?.manifest;
  }

  /** The declaration `name` of module `moduleName` this module reaches: one of
   *  its own, or an instance an import of that module exports. */
  declarationInModule(moduleName: string, name: string): ResourceManifest | undefined {
    if (this.importAliases.get("Self") === moduleName) return this.resolveDeclaredManifest(name);
    for (const [alias, target] of this.importAliases) {
      if (alias === "Self" || target !== moduleName) continue;
      const found = this.resolveImportedManifest(alias, name);
      if (found) return found;
    }
    return undefined;
  }

  /** Like `resolveImportedInstance`, but returns the `{kind, name}` ref (canonical kind)
   *  for controllers that resolve step/handler invokes to refs rather than live instances
   *  (e.g. Telo.Sequence via `ensureKindRef`). The alias is reattached by the caller. */
  resolveImportedRef(alias: string, name: string): { kind: string; name: string } | undefined {
    const scope = this.importedScopes.get(alias);
    if (!scope || !scope.names.has(name)) return undefined;
    const entry = scope.terminal(name)?.();
    return entry ? resolvedReference(entry.kind, name) : undefined;
  }

  /** Where a call through import `alias` to `name` stands — the module-call half
   *  of `resolveImportedInstance`, which answers only for a name it can serve. */
  importedFunctionTarget(alias: string, name: string): ImportedFunctionTarget {
    const scope = this.importedScopes.get(alias);
    if (!scope) return { status: this.hasManifest(alias) ? "pending" : "no-import" };
    if (!scope.names.has(name)) return { status: "not-exported", declared: scope.declares(name) };
    const entry = scope.terminal(name)?.();
    return entry
      ? { status: "ready", kind: entry.kind, instance: entry.instance, manifest: entry.manifest }
      : { status: "pending" };
  }

  hasImport(alias: string): boolean {
    return this.importAliases.has(alias);
  }

  /** The module's own name, which a call spells beside `Self`. */
  ownModuleName(): string | undefined {
    return this._ownName;
  }

  /** The module's identity, which `Self` names. */
  ownModule(): string | undefined {
    return this.importAliases.get("Self");
  }

  /** The names this module's CEL calls resolve through — `Self`, its own name, its
   *  import aliases and `Telo` — the set its expressions were compiled with. */
  callNames(): ReadonlySet<string> {
    return new Set([...this.importAliases.keys(), "Telo"]);
  }

  /** The dispatch table every CEL expression of this module calls through. */
  readonly functions = new ModuleFunctionTable();

  /** A call through `Self` or the module's own name depends on the callee; one
   *  through an import alias on the import; one through `Telo` on nothing, since
   *  no built-in module declares a function resource. */
  override moduleCallHolder(qualified: string): string | undefined {
    const { receiver, name } = splitQualifiedCall(qualified);
    if (receiver === "Self" || receiver === this.ownModuleName()) return name;
    if (receiver === "Telo") return undefined;
    return receiver;
  }

  protected override onResourceWithdrawn(name: string, reason: string): void {
    this.functions.withdraw(name, reason);
  }

  protected override onResourceStanding(name: string): void {
    this.functions.restore(name);
  }

  /**
   * Evaluate a function body with its parameters and nothing else in scope — no
   * `variables`, `secrets`, `needs`, `resources`, `ports`, `module`, `steps` or
   * `request` — plus this module's dispatch table, which is how the body reaches
   * the functions its module can call. A body depending on its arguments alone
   * is what lets it be typed from its signature and rebuilt precisely by its call
   * edges.
   */
  evaluateFunctionBody(body: unknown, args: Record<string, unknown>, now?: CelTimestamp): unknown {
    if (!isCompiledValue(body)) return body;
    return body.call({
      ...args,
      [MODULE_CALL_DISPATCH_KEY]: this.functions.dispatch,
      ...(now === undefined ? {} : { [EVALUATION_NOW_KEY]: now }),
    });
  }

  /**
   * The recording door — see the contract in `@telorun/sdk`. A resolution made
   * while a resource is created or initialized binds that resource to the target,
   * which no reference of its declaration tells; one made later is resolved again
   * next time and binds nothing. `declaredBy` means the name came out of a
   * declared ref slot, so the edge is in the manifest already.
   */
  getInstance(name: string, declaredBy?: { kind: string; name: string }): unknown {
    const reader = declaredBy ? undefined : builtFor(this);
    if (reader) this.byNameRead?.(reader, this, name);
    return this.lookupInstance(name);
  }

  private lookupInstance(name: string): unknown {
    const entry = this.resourceInstances.get(name);
    if (!entry) {
      // Withdrawn by the runtime, which only a resource being rebuilt beside it waits for.
      const withdrawal =
        builtFor(this)?.context === this ? undefined : this.withdrawalOf(name, `Resolving '${name}'`);
      if (withdrawal) throw withdrawal;
      // A name this module DID declare but that has no instance is never an
      // unknown name — reporting it as "not found ... available resources:
      // <imports>" reads as a typo in a name declared right there. Which of the
      // two real situations it is depends on whether this context is still
      // initializing:
      //
      //  - mid-init: a dependency-ordering deferral. Defer exactly as Phase-5
      //    injection does, so the multi-pass loop retries and the failure is
      //    attributed to the dependency.
      //  - after init: no later pass is coming (a resource registered into the
      //    module after the loop drained its queue stays pending forever), so
      //    promising one would send the developer after a retry that will never
      //    happen. Say what is actually true.
      if (this.hasManifest(name)) {
        if (this.state !== "Initialized") {
          throw new RuntimeError(
            "ERR_LOCAL_REF_PENDING",
            `Local reference '${name}' is registered but not initialized yet (deferring to a later init pass)`,
          );
        }
        throw new RuntimeError(
          "ERR_RESOURCE_NOT_FOUND",
          `Resource '${name}' is declared in this module but was never initialized, so it cannot be dispatched. ` +
            `A resource registered after the module's init loop finished is never created — declare it at module scope, ` +
            `or inside the '${name}'-owning scope's own resource list.`,
        );
      }
      throw new Error(
        `Resource '${name}' not found in module context. Available resources: ${[...this.resourceInstances.keys()].join(", ")}`,
      );
    }
    return entry?.instance;
  }

  getInvocable<TInput = Record<string, any>, TOutput = any>(
    name: string,
  ): Invocable<TInput, TOutput> {
    const instance = this.getInstance(name);

    if (typeof (instance as any)?.invoke !== "function") {
      throw new Error(`Resource '${name}' does not have an invoke() method.`);
    }
    return instance as Invocable<TInput, TOutput>;
  }

  /**
   * Resolve a fully-qualified kind like "Acme.Server" to its real kind "acme.Server".
   * Splits on the first dot, looks up the prefix in importAliases, validates against
   * importedKinds (if set), and reconstructs the resolved kind. When the alias is not
   * present locally, walks up the lifecycle parent chain so children inherit ancestors'
   * imports (notably the root's `Telo` built-in). Sibling modules — being absent from the
   * chain — remain isolated.
   * Throws with a clear message if the alias is unknown or the kind is not exported.
   */
  resolveKind(kind: string): string {
    return this.lookupKind(kind).canonical;
  }

  /**
   * The module context that DECLARES `kind`, reached through the spelling this module
   * wrote it with — the same walk as {@link resolveKind}, answering where rather than
   * what. `A.Greet` and `B.Greet` are one canonical kind when `A` and `B` import the same
   * library, and two contexts: a template body or an inherited `base:` mapping must run in
   * the one its instance's kind came through, or an isolated import reads another import's
   * variables. Undefined for a kind no module context declares (the `Telo` built-ins);
   * throws as {@link resolveKind} does for a kind that does not resolve.
   */
  resolveKindScope(kind: string): ModuleContext | undefined {
    return this.lookupKind(kind).scope;
  }

  private lookupKind(kind: string): { canonical: string; scope: ModuleContext | undefined } {
    const dot = kind.indexOf(".");
    if (dot === -1) {
      throw new Error(`Kind '${kind}' must be fully qualified (e.g. 'Module.KindName')`);
    }
    const prefix = kind.slice(0, dot);
    const suffix = kind.slice(dot + 1);
    const realModule = this.importAliases.get(prefix);
    if (!realModule) {
      let cur = this.parent;
      while (cur) {
        if (cur instanceof ModuleContext) return cur.lookupKind(kind);
        cur = cur.parent;
      }
      const known = [...this.importAliases.keys()].join(", ") || "(none)";
      throw new Error(
        `Kind '${kind}': no module imported with alias '${prefix}'. Known aliases: ${known}`,
      );
    }
    const allowed = this.importedKinds.get(prefix);
    if (allowed !== undefined && !allowed.has(suffix)) {
      throw new KindNotExportedError(kind, realModule, suffix, prefix, [...allowed], this);
    }
    const library = this.importedKindScopes.get(prefix);
    if (!library) {
      // `Self` and the module's own name declare its own kinds; `Telo` declares none.
      return {
        canonical: `${realModule}.${suffix}`,
        scope: realModule === this.importAliases.get("Self") ? this : undefined,
      };
    }
    // Re-export override: if this import's exported-kind table maps the suffix to a DIFFERENT
    // owning module, the kind is transitively re-exported (`exports.kinds: [Alias.Kind]`) —
    // resolve to its true owner. A local kind maps to `${realModule}.${suffix}` (no override),
    // and a module without `exports.kinds` has an empty table (nothing re-exported). Built
    // deferred, so before the import inits this returns the un-overridden kind, whose controller
    // miss makes the init loop retry until the table is ready.
    const reExported = library.getExportedKind(suffix);
    return {
      canonical:
        reExported && reExported !== `${realModule}.${suffix}` ? reExported : `${realModule}.${suffix}`,
      scope: library.getExportedKindScope(suffix) ?? library,
    };
  }

  /** A module context IS the alias table, so it answers the resolver seam
   *  directly rather than inheriting one from a parent it does not have. Public
   *  because a template body's nested kind is written in the DEFINING library's
   *  scope and its controller has to resolve it there. */
  override kindResolver = (kind: string): string => this.resolveKindSafe(kind);

  protected override resolveKindSafe(kind: string): string {
    // `resolveKind` throws for unqualified / ungated kinds — an expected signal,
    // not a failure: a capability probe that can't resolve falls back to the raw
    // kind (lookup misses → treated as non-service → keeps its ALS scope).
    try {
      return this.resolveKind(kind);
    } catch {
      return kind;
    }
  }

  protected override traceRootScope(): Record<string, unknown> {
    // Mask secret values (keep keys so availability is visible, never the value).
    const secrets: Record<string, unknown> = {};
    for (const key of Object.keys(this._secrets)) secrets[key] = "[secret]";
    return {
      variables: this._variables,
      secrets,
      needs: this.maskedNeeds(),
      resources: this._resources,
      ports: this._ports,
      module: this._module,
    };
  }

  /** `needs` with each sensitive field masked as a secret is. */
  private maskedNeeds(): Record<string, unknown> {
    return Object.fromEntries(
      Object.entries(this._needs).map(([name, fields]) => {
        const bound = this.resourceInstances.get(name)?.instance;
        if (!isNeedFulfilment(bound)) return [name, fields];
        const masked = { ...bound.fields };
        for (const field of bound.sensitiveFields) if (field in masked) masked[field] = "[secret]";
        return [name, masked];
      }),
    );
  }

  private _rebuildContext(): void {
    const contextOver = (resources: Record<string, unknown>): Record<string, unknown> => ({
      variables: this._variables,
      secrets: this._secrets,
      needs: this._needs,
      resources,
      ports: this._ports,
      module: this._module,
      // Unspellable in CEL, so reachable only through a module call's dispatch.
      [MODULE_CALL_DISPATCH_KEY]: this.functions.dispatch,
    });
    this._context = contextOver(this._resources);
    const beside = this.besideReadings;
    this.besideContext = beside && {
      build: beside.build,
      value: contextOver(withReadings(this._resources, this.besideNames, beside.readings)),
    };
    this.refreshSecretValues();
  }

  /**
   * Values this context redacts beyond its own `secrets:` — the sensitive fields
   * of every need fulfilment that reaches it.
   *
   * The redaction set is ONE object for the context's lifetime, refilled in
   * place: a logging scope holds it by reference from the moment the scope is
   * configured, and a fulfilment bound after that must still reach every line
   * the scope writes.
   */
  private readonly redactedValues = new Set<string>();

  addRedactedValues(values: Iterable<string>): void {
    let added = false;
    for (const value of values) {
      if (typeof value !== "string" || value.length === 0 || this.redactedValues.has(value)) continue;
      this.redactedValues.add(value);
      added = true;
    }
    if (added) this.refreshSecretValues();
  }

  private refreshSecretValues(): void {
    const values = this._secretValues;
    values.clear();
    for (const value of collectSecretValues(this._secrets)) values.add(value);
    for (const value of this.redactedValues) values.add(value);
  }

  /** Where this module instance sits in the import tree — the prefix of each of
   *  its needs' paths: empty at the root, `[...importer, alias]` for an
   *  isolated import, `[<LibraryName>]` for a shared library. */
  needPath: readonly string[] = [];

  /** Needs bound to no fulfilment — an optional need nothing supplied, or one
   *  the configuration the application started in does not require. */
  private readonly absentNeeds = new Set<string>();
  /** Of those, the needs that are not optional. */
  private readonly unrequiredNeeds = new Set<string>();
  /** Every need this module declares that is bound, absent ones included. */
  private readonly boundNeeds = new Set<string>();

  /**
   * Bind a need this module declares to the fulfilment that satisfies it, or —
   * for an optional need nothing supplies, or one the running configuration
   * does not require (`unrequired`) — to nothing, so `needs.<need>` reads `null`.
   *
   * Borrowed, never owned: a fulfilment belongs to whoever supplied it, so this
   * context never tears it down. Its reading is its fields, fixed once it
   * exists, so it is set here directly rather than mirrored. Returns the
   * inverse, for the reason {@link adoptBorrowedResource} does.
   */
  bindNeed(
    name: string,
    binding: { manifest: ResourceManifest; fulfilment: NeedFulfilment } | null,
    unrequired = false,
  ): () => void {
    this.boundNeeds.add(name);
    if (binding === null) {
      this.absentNeeds.add(name);
      if (unrequired) this.unrequiredNeeds.add(name);
      this.setNeed(name, null);
      return () => {
        this.boundNeeds.delete(name);
        this.absentNeeds.delete(name);
        this.unrequiredNeeds.delete(name);
        this.clearNeed(name);
      };
    }
    this.resourceInstances.set(name, { resource: binding.manifest, instance: binding.fulfilment });
    this.borrowedResources.add(name);
    this.declaredManifests.set(name, binding.manifest);
    this.addRedactedValues(binding.fulfilment.sensitiveValues);
    this.setNeed(name, binding.fulfilment.snapshot());
    return () => {
      this.boundNeeds.delete(name);
      this.borrowedResources.delete(name);
      this.resourceInstances.delete(name);
      this.declaredManifests.delete(name);
      this.clearNeed(name);
    };
  }

  private setNeed(name: string, fields: Record<string, unknown> | null): void {
    this._needs = { ...this._needs, [name]: fields };
    this._rebuildContext();
  }

  private clearNeed(name: string): void {
    const next = { ...this._needs };
    delete next[name];
    this._needs = next;
    this._rebuildContext();
  }

  /** Whether `name` is a need of this module — its place in the need table is
   *  then `[...needPath, name]`. */
  isNeed(name: string): boolean {
    return this.boundNeeds.has(name);
  }

  /** A need this module declares is one of its names, an optional one bound
   *  to nothing included. */
  override declaresName(name: string): boolean {
    return super.declaresName(name) || this.isNeed(name);
  }

  /** Whether `name` is a need of this module bound to nothing. */
  isAbsentNeed(name: string): boolean {
    return this.absentNeeds.has(name);
  }

  /** Whether `name` is a need of this module that is not optional, bound to
   *  nothing because the running configuration does not require it. */
  isUnrequiredNeed(name: string): boolean {
    return this.unrequiredNeeds.has(name);
  }

  override async invoke<TInputs>(
    kind: string,
    name: string,
    inputs: TInputs,
    ctx?: InvokeContext,
    caller?: DispatchCaller,
  ): Promise<any> {
    const result = await super.invoke(kind, name, inputs, ctx, caller);
    // Same publication path as the post-init capture and `setStatus()`:
    // one shape, one target, so a declared `status:` is a guarantee on every
    // path rather than on some of them.
    await this.publishSnapshot(name);
    return result;
  }

  override async run(name: string, ctx?: InvokeContext, caller?: DispatchCaller, calledAt?: string, from?: StartedFrom) {
    const resource = this.resourceInstances.get(name);
    if (!resource) {
      const withdrawal = this.withdrawalOf(name, `Run ${name}`);
      if (withdrawal) throw withdrawal;
      throw new Error(
        `Target resource ${name} not found in module context. Available resources: ${[...this.resourceInstances.keys()].join(", ")}`,
      );
    }
    // Delegate execution to the base run(), which enters the target through its
    // role's entry point; the check above keeps the module-scoped message.
    await super.run(name, ctx, caller, calledAt, from);
  }

  /** The logger a boot entry's step reports on, set by the kernel. */
  bootLog!: () => Logger;

  async runTargets(ctx?: InvokeContext, appName?: string, traceParent?: TraceCarrier) {
    // Open a trace span for the application's boot run so the app itself is a
    // trace participant: every target dispatches under `targetCtx`, parenting to
    // this span instead of becoming a detached root. The span is gated on tracing
    // (zero cost otherwise) and rides the boot cancellation token unchanged.
    const tracing = this.tracer?.enabled === true;
    const appSpanId = tracing ? this.tracer!.next() : undefined;
    // The boot run continues the span of whoever started the application, else
    // roots a fresh trace; targets inherit it via `targetCtx`.
    const upstream = tracing && traceParent ? parseTraceParent(traceParent.traceparent, traceParent.tracestate) : undefined;
    const appTraceId = tracing ? (upstream?.traceId ?? this.tracer!.newTraceId()) : undefined;
    const releaseUpstream = upstream
      ? this.tracer!.continueUpstream(upstream.traceId, upstream.traceFlags, upstream.traceState)
      : undefined;
    const appRootScope = tracing ? this.traceRootScope() : undefined;
    const appStartTime = tracing ? nowUnixNano() : undefined;
    const appLabel = appName ?? "application";
    const finishApp = (outcome: "ok" | "failed" | "cancelled", err?: unknown) =>
      this.exportSpan({
        name: `run ${appLabel}`,
        traceId: appTraceId,
        spanId: appSpanId,
        parentSpanId: upstream?.parentSpanId,
        startTime: appStartTime,
        endTime: nowUnixNano(),
        outcome,
        attributes: {
          "telo.resource.kind": "Telo.Application",
          "telo.resource.name": appLabel,
          "error.type": outcome === "failed" ? errorTypeOf(err) : undefined,
          "telo.cancellation.reason":
            outcome === "cancelled" ? (err instanceof Error ? err.message : String(err)) : undefined,
        },
      });
    const appSpan = (
      phase: "start" | "end",
      outcome: "ok" | "failed" | "cancelled" | undefined,
    ) =>
      this.tracePayload(
        "Telo.Application",
        appLabel,
        appSpanId,
        upstream?.parentSpanId,
        appTraceId,
        "run",
        phase,
        outcome,
        phase === "end" && appRootScope ? { context: appRootScope } : {},
      );
    // One owner for the whole boot run, closed when the last target returns: a
    // scoped stream a target leaves behind is cancelled then.
    const bootOwner = new StreamOwner(undefined, BOOT_RUN_ENDED);
    const targetCtx: InvokeContext = deriveContext(
      ctx ?? UNCANCELLABLE_CONTEXT,
      tracing
        ? { invocationId: appSpanId, parentInvocationId: undefined, traceId: appTraceId, owner: bootOwner }
        : { owner: bootOwner },
    );

    const caller: DispatchCaller = {
      kind: "Telo.Application",
      name: appLabel,
      module: this.source,
      ...(this.targetsDeclaration ? { declaration: this.targetsDeclaration } : {}),
    };
    if (tracing) await this.emit(`${appLabel}.Running`, appSpan("start", undefined));
    try {
      await startBootEntries(this, this.targets, caller, targetCtx, this.bootLog(), undefined);
      if (tracing) {
        await this.emit(`${appLabel}.Run`, appSpan("end", "ok"));
        finishApp("ok");
      }
    } catch (err) {
      if (tracing) {
        const cancelled = (err as { code?: unknown })?.code === "ERR_INVOKE_CANCELLED";
        await this.emit(
          `${appLabel}.${cancelled ? "RunCancelled" : "RunFailed"}`,
          appSpan("end", cancelled ? "cancelled" : "failed"),
        );
        finishApp(cancelled ? "cancelled" : "failed", err);
      }
      throw err;
    } finally {
      releaseUpstream?.();
      bootOwner.produce();
    }
  }
}

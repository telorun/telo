/**
 * What one load made of the application's files: its graph, the analysis of it,
 * the kinds registered of it and the files of its modules. A reconcile fills a
 * state of its own while the application goes on reading the one it runs, so a
 * refused load leaves nothing behind and an adopted one takes over at once.
 */
import { AsyncLocalStorage } from "node:async_hooks";
import { AnalysisRegistry, type CoReferrerCall, type DeclarationRequests, type InstanceInputsOf, type JudgedLoad, type LibraryInstanceDocuments, type LoadedGraph, type ManifestAnalysis, type NeedTable } from "@telorun/analyzer";
import type { ResourceManifest } from "@telorun/sdk";
import { BesideValue } from "./beside-build.js";
import { EmbeddedFiles } from "./embedded-files.js";
import { declarationsOf, type ModuleDeclarations } from "./library-loads.js";
import type { ModuleArtifact } from "./bundle/module-artifact.js";
import type { EnsuredEntryState } from "./bundle/source-staging.js";
import type { InputDemand } from "./application-env.js";
import { BundlePreparations } from "./controller-loaders/bundle-preparations.js";
import type { SiblingLibraryMap } from "./controller-loaders/sibling-libraries.js";
import { ControllerRegistry } from "./controller-registry.js";
import { RegisteredDefinitions } from "./controllers/resource-definition/registered-definitions.js";
import type { LibraryEntry } from "./controllers/module/library-scope.js";
import type { NativeFileModule, ResolvedNativeEntry } from "./module-file-resolution.js";
import type { ModuleContext } from "./module-context.js";
import { registryKindNames } from "./module-names.js";
import type { OutgoingGeneration } from "./outgoing-generation.js";
import { RemoteModuleFiles } from "./remote-module-files.js";
import type { IncludeCache } from "./resolve-include-sentinels.js";
import { SchemaValidator } from "./schema-validator.js";

/** The values a module instance's own inputs and needs settled to, as its
 *  expressions read them. */
export type SettledInputs = Pick<ModuleContext, "variables" | "secrets" | "needs" | "module">;

export class LoadedState {
  graph: LoadedGraph | undefined;
  readonly registry = new AnalysisRegistry();
  /** Names a module identity in a kernel message by the name the registry records. */
  readonly kindNames = registryKindNames(this.registry);
  /** Which kinds are registered already, so an import skips them. */
  readonly definitions = new RegisteredDefinitions();
  /** Each imported library as the load reads it, by its resolved URL. */
  readonly libraries = new Map<string, LibraryEntry>();
  /** What each library instance whose choices its inputs decided runs, by module. */
  readonly libraryInstances = new Map<string, LibraryInstanceDocuments[]>();
  staticManifests: ResourceManifest[] = [];
  /** The load-time flattened set — the entry plus every library's forwarded
   *  declarations and exports. Kept apart from {@link staticManifests}, which
   *  becomes the entry-only normalized set, because an import normalizes its
   *  library against these as cross-module targets. */
  loadTimeManifests: ResourceManifest[] = [];
  /** The load-time flattened set as written, every choice still in it — what a
   *  library's own choices are judged against at its import. */
  loadTimeDocuments: ResourceManifest[] = [];
  /** The running configuration's declarations and the registration the load's
   *  analysis read: a declaration handed in after load is judged against them. */
  get analysis(): JudgedLoad | undefined {
    return this.load;
  }
  set analysis(load: JudgedLoad | undefined) {
    this.load = load;
    this.heldAnalysis = undefined;
  }
  private load: JudgedLoad | undefined;
  private heldAnalysis: HeldAnalysis | undefined;
  /** What the entry module declares, signed at load time — see
   *  `ManifestDiffOptions.previousSignatures` for why it cannot be later. */
  declarations: ModuleDeclarations = declarationsOf([], []);
  documentSignature = "";
  /** The module files its document's own needs name. */
  readonly documentFiles = new EmbeddedFiles();
  /** The registry as the root module's running configuration holds it. */
  view: AnalysisRegistry | undefined;
  /** The need table of the running configuration, which the environment is read
   *  against and every need is bound from. */
  needTable: NeedTable | undefined;
  /** The need table read over every option of every import's `needs:` — what
   *  some configuration may read from the environment. */
  needsAcrossConfigurations: NeedTable | undefined;
  /** The root ports no listen endpoint reaches in the running configuration. */
  undeclaredListeners: ReadonlySet<string> = new Set();
  /** Which of the application's inputs the running configuration demands —
   *  derived from the load's analysed set only when an input is missing or
   *  `--help` asks, since a load supplying everything needs no verdict. */
  inputDemand: InputDemand | undefined;
  /** `!include-*` reads, keyed by resolved URI, so two resources embedding the
   *  same asset read it once. The values are retained by the resources holding
   *  them anyway, so this deduplicates rather than retains. */
  readonly includeCache: IncludeCache = new Map();
  /** Every `callsCoReferrers` the registered kinds declare, with the registry's
   *  definition generation it was read at. */
  coReferrerCalls: { generation: number; calls: CoReferrerCall[] } | undefined;
  /** The declarations a named type resolves against, for the graph and set they
   *  were read off, and what they ask of one another. */
  typeDeclarations: { graph: LoadedGraph | undefined; manifests: ResourceManifest[]; declarations: Record<string, any>[] } | undefined;
  typeRequests: { declarations: Record<string, any>[]; requests: DeclarationRequests } | undefined;
  /** Per-module artifact handles, keyed by canonical manifest source; empty for a
   *  graph of purely local / manifest-only modules. */
  readonly moduleArtifacts = new Map<string, ModuleArtifact>();
  readonly remoteModuleFiles = new RemoteModuleFiles();
  /** Per-module sibling-library resolution, keyed by the same canonical manifest
   *  source: which bare specifiers this module's controller bundles import, and
   *  which module's library layer each resolves to. */
  readonly siblingLibraries = new Map<string, SiblingLibraryMap>();
  /** Each module's `native:` / `sources:` blocks, keyed by the source of every
   *  file of the module — owner and `include:` partials alike, since a
   *  definition's `metadata.source` names the file that declared it. */
  readonly nativeFileModules = new Map<string, NativeFileModule>();
  /** The owner sources each module imports directly, by its owner's source. */
  readonly directImports = new Map<string, string[]>();
  /** Each module file's `lang:` — the language the texts it writes are in — by
   *  the file's source, partials included. */
  readonly moduleLangs = new Map<string, string | null>();
  /** Each loaded module's own document, by module identity: what a kind refusal
   *  reads the module's migrations off. */
  readonly moduleDocuments = new Map<string, ResourceManifest>();
  /** Resolved native entries per module and name; a rejection is dropped so a
   *  file staged after a failed lookup resolves on the next ask. */
  readonly nativeEntries = new Map<string, Promise<ResolvedNativeEntry>>();
  readonly stagedEntryMatches = new Map<string, Promise<EnsuredEntryState>>();
  /** What this load has prepared for its controller bundles. */
  readonly bundlePreparations = new BundlePreparations();

  constructor(
    public controllers: ControllerRegistry = new ControllerRegistry(),
    /** What every value is validated with, over the named shapes the load's
     *  resources register. */
    readonly validator: SchemaValidator = new SchemaValidator(),
    /** The application's own context. */
    private readonly root: () => ModuleContext | undefined = () => undefined,
  ) {}

  /** What each library instance's inputs settled to, by module. */
  private readonly settledInputs = new Map<string, { readonly path: string; readonly inputs: SettledInputs }[]>();

  /** `needs` is what each need of the instance is bound to, given apart since
   *  its context binds them later. */
  settleInstance(module: string, { needPath, variables, secrets, module: metadata }: ModuleContext, needs: SettledInputs["needs"]): void {
    const path = needPath.join("\0");
    const others = (this.settledInputs.get(module) ?? []).filter((each) => each.path !== path);
    this.settledInputs.set(module, [...others, { path, inputs: { variables, secrets, needs, module: metadata } }]);
    // Something was read of an instance that had not settled: it may be this one.
    if (this.heldAnalysis?.awaitsInputs()) this.heldAnalysis = undefined;
  }

  /** The inputs of the instance that wrote `holder`: the one at its import
   *  path, else the only one of its module settled so far, which `sole` says. */
  private inputsOf(holder: ResourceManifest): { readonly inputs: SettledInputs; readonly sole?: true } | undefined {
    const { module, importPath } = holder.metadata as { module?: string; importPath?: readonly string[] };
    const root = this.root();
    if (module === undefined || module === root?.ownModule()) return root && { inputs: root };
    const settled = this.settledInputs.get(module) ?? [];
    return (
      settled.find((each) => each.path === importPath?.join("\0")) ??
      (settled.length === 1 ? { inputs: settled[0]!.inputs, sole: true } : undefined)
    );
  }

  /** What the declarations of {@link analysis} read of one another: held while
   *  the load, the registered kinds and what each library instance runs stay
   *  what it was built over. Undefined where the state holds no load. */
  get manifestAnalysis(): ManifestAnalysis | undefined {
    const { load, heldAnalysis: held, registry, libraryInstances } = this;
    if (!load) return undefined;
    const generation = registry.definitionGeneration;
    if (held?.generation === generation && sameEntries(held.libraryInstances, libraryInstances)) return held.analysis;
    // A copy, since an import initialized later adds what its library runs.
    const instances = new Map(libraryInstances);
    let awaits = false;
    const inputsOf: InstanceInputsOf = (holder) => {
      const found = this.inputsOf(holder);
      // Another import's may yet settle to something else.
      if (!found || found.sole) awaits = true;
      const inputs = found?.inputs;
      return inputs && { variables: inputs.variables, secrets: inputs.secrets, needs: inputs.needs, module: inputs.module };
    };
    const analysis = registry.analysisOf(load.manifests, instances, inputsOf);
    this.heldAnalysis = { analysis, generation, libraryInstances: instances, awaitsInputs: () => awaits };
    return analysis;
  }
}

/** An analysis and what it was built over. */
interface HeldAnalysis {
  readonly analysis: ManifestAnalysis;
  readonly generation: number;
  readonly libraryInstances: ReadonlyMap<string, LibraryInstanceDocuments[]>;
  /** Whether it read a value of an instance that had not settled its inputs. */
  awaitsInputs(): boolean;
}

function sameEntries<V>(a: ReadonlyMap<string, V>, b: ReadonlyMap<string, V>): boolean {
  if (a.size !== b.size) return false;
  for (const [key, value] of a) if (b.get(key) !== value) return false;
  return true;
}

/** The work done for one load that is to replace the one that runs. */
export class LoadCycle {
  private open = true;

  /** What `body` does, and what that starts, reads the cycle's own load. */
  run<T>(body: () => T): T {
    return cycles.run({ cycle: this, outer: cycles.getStore() }, body);
  }

  /** Whether the caller works for this cycle, until it ends. */
  get asking(): boolean {
    if (!this.open) return false;
    for (let at = cycles.getStore(); at; at = at.outer) if (at.cycle === this) return true;
    return false;
  }

  end(): void {
    this.open = false;
  }
}

/** The cycles the caller works for: a child application's within its parent's. */
interface ActiveCycle {
  readonly cycle: LoadCycle;
  readonly outer: ActiveCycle | undefined;
}

const cycles = new AsyncLocalStorage<ActiveCycle>();

/** The load one kernel runs, the one a reconcile is making, and the ones what
 *  it replaced goes on reading. */
export class LoadedStates {
  private readonly held: BesideValue<LoadedState>;
  private cycle: LoadCycle | undefined;

  constructor(private readonly root: () => ModuleContext | undefined) {
    this.held = new BesideValue(new LoadedState(undefined, undefined, root));
  }

  /** The state of whoever asks. */
  get current(): LoadedState {
    return this.held.get();
  }

  /** The state of the load that runs, whoever asks. */
  get running(): LoadedState {
    return this.held.running;
  }

  /** `body`, whose load fills a state of its own until it is adopted. */
  async replacing<T>(body: () => Promise<T>): Promise<T> {
    const cycle = new LoadCycle();
    this.cycle = cycle;
    this.held.open(cycle, new LoadedState(this.running.controllers, this.running.validator.fork(), this.root));
    try {
      return await cycle.run(body);
    } finally {
      this.close();
    }
  }

  /** The state the cycle made is what runs from here on; `leaving` keeps the one it replaces. */
  adopt(leaving: OutgoingGeneration): void {
    this.close(leaving);
  }

  private close(leaving?: OutgoingGeneration): void {
    this.held.close(leaving);
    this.cycle?.end();
    this.cycle = undefined;
  }
}

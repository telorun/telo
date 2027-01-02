/**
 * What one load makes of the library instances that stand: each one's
 * declarations, read again from the files that load holds, and what they hold
 * and read of one another.
 */
import {
  AnalysisRegistry,
  declarationSignature,
  isInjectedDeclaration,
  isCelEnvironmentDoc,
  isKindDocument,
  isModuleKind,
  libraryGraph,
  nodeIdFor,
  readResourceInputs,
  registerLoadedGraph,
  type LoadReads,
  type RegisteredGraph,
  type StaticAnalyzer,
} from "@telorun/analyzer";
import type { ResourceManifest } from "@telorun/sdk";
import {
  libraryChoices,
  libraryDeclarations,
  libraryInitOrder,
  refuseMalformedLibrary,
  refuseOmittedInputs,
  type LibraryDeclarations,
  type LibraryInstance,
} from "./controllers/module/library-instance.js";
import { resolveLibraryScope, type LibraryHost, type LibraryScope } from "./controllers/module/library-scope.js";
import type { ModuleContext } from "./module-context.js";
import { importChoices, type ImportChoices } from "./running-configuration.js";

/** What a load declares in one module instance. */
export interface ModuleDeclarations {
  /** Every resource by name, the ones an importer hands down left out. */
  readonly resources: ReadonlyMap<string, ResourceManifest>;
  /** Every kind document by name. */
  readonly kinds: ReadonlyMap<string, ResourceManifest>;
  /** The names in the order they are created in. */
  readonly order: readonly string[];
  /** The signature of a resource, taken before anything of it is resolved. */
  signature(name: string): string | undefined;
}

export interface LibraryLoad extends ModuleDeclarations {
  readonly scope: LibraryScope;
  readonly view: LibraryDeclarations["view"];
  readonly documentSignature: string;
}

export function declarationsOf(manifests: readonly ResourceManifest[], order: readonly string[]): ModuleDeclarations {
  const resources = new Map<string, ResourceManifest>();
  const kinds = new Map<string, ResourceManifest>();
  const signatures = new Map<string, string>();
  for (const manifest of manifests) {
    if (isModuleKind(manifest.kind) || isInjectedDeclaration(manifest) || isCelEnvironmentDoc(manifest)) continue;
    const { name } = manifest.metadata;
    (isKindDocument(manifest) ? kinds : resources).set(name, manifest);
    signatures.set(name, declarationSignature(manifest));
  }
  return { resources, kinds, order, signature: (name) => signatures.get(name) };
}

/** An analysis of a library alone, which names the library's own declarations by
 *  no import path. */
export interface LibraryAnalysis {
  readonly reads: LoadReads;
  surelyStarted(started: ReadonlySet<string>): ReadonlySet<string>;
}

/** The signature of each root declaration of `declarations`, by its node id. */
export function signaturesOf(declarations: ModuleDeclarations): { get(id: string): string | undefined } {
  const byId = new Map([...declarations.resources, ...declarations.kinds].map(([name, manifest]) => [nodeIdFor(manifest), name]));
  return {
    get: (id) => {
      const name = byId.get(id);
      return name === undefined ? undefined : declarations.signature(name);
    },
  };
}

export class LibraryLoads {
  private readonly loads = new Map<ModuleContext, Promise<LibraryLoad>>();
  private readonly analyses = new Map<string, LibraryAnalysis>();
  /** Each library registered as the entry of a load of its own, by its source. */
  private readonly libraries = new Map<string, RegisteredGraph & { registry: AnalysisRegistry; choices: ImportChoices }>();

  constructor(
    private readonly host: LibraryHost,
    private readonly analyzer: StaticAnalyzer,
  ) {}

  /** What the load declares in `instance`, refusing what an import of it would
   *  refuse; `alias` names the import a refusal tells. */
  of(instance: LibraryInstance, alias: string): Promise<LibraryLoad> {
    let load = this.loads.get(instance.context);
    if (!load) this.loads.set(instance.context, (load = this.load(instance, alias)));
    return load;
  }

  private async load({ url, moduleName, moduleIdentity, context, inputs }: LibraryInstance, alias: string): Promise<LibraryLoad> {
    const scope = await resolveLibraryScope(url, moduleName, this.host);
    const analysisHost = this.host.libraryAnalysisHost();
    refuseMalformedLibrary(scope, analysisHost, alias, moduleName);
    analysisHost.settleInstance(moduleIdentity, context, Object.fromEntries(inputs.needs ?? []));
    const { manifests, view } = libraryDeclarations(scope, libraryChoices(scope, context.needPath), context.needPath, inputs, analysisHost);
    const document = manifests.find((manifest) => isModuleKind(manifest.kind))!;
    const omitted = readResourceInputs(document).filter((input) => input.optional && !inputs.suppliedResources?.has(input.name));
    refuseOmittedInputs(this.analyzer, manifests, scope.registry, new Set(omitted.map(({ name }) => name)), alias, moduleName);
    const order = libraryInitOrder(this.analyzer, manifests, scope.registry, moduleName) ?? [];
    return { ...declarationsOf(manifests, order), scope, view, documentSignature: declarationSignature(document) };
  }

  /** The library of `instance` analysed in the configuration its inputs decide. */
  analysis({ inputs }: LibraryInstance, { scope }: LibraryLoad): LibraryAnalysis {
    let library = this.libraries.get(scope.source);
    if (!library) {
      const registry = new AnalysisRegistry();
      const registered = registerLoadedGraph(libraryGraph(scope.graph, scope.source), registry);
      this.libraries.set(scope.source, (library = { ...registered, registry, choices: importChoices(registered.manifests, registry, []) }));
    }
    const { registry, registration, moduleDocuments, applicationSources, choices } = library;
    const key = `${scope.source}\0${decidedBy(choices, inputs)}`;
    let analysis = this.analyses.get(key);
    if (!analysis) {
      const expanded = choices.expand(inputs);
      const { analyzer } = this;
      analysis = {
        reads: analyzer.readsOf({ manifests: expanded, registration, moduleDocuments, applicationSources }),
        surelyStarted: (started) => registry.analysisOf(expanded).surelyStarted(started),
      };
      this.analyses.set(key, analysis);
    }
    return analysis;
  }
}

/** The values of `inputs` a choice reads. */
function decidedBy({ inputNames }: ImportChoices, inputs: LibraryInstance["inputs"]): string {
  const of = (names: ReadonlySet<string>, values: (name: string) => unknown) => [...names].sort().map((name) => [name, values(name)]);
  return JSON.stringify(
    [
      of(inputNames.variables, (name) => inputs.variables[name]),
      of(inputNames.secrets, (name) => inputs.secrets[name]),
      of(inputNames.needs, (name) => inputs.needs?.get(name)),
      of(inputNames.resources, (name) => inputs.suppliedResources?.has(name) === true),
    ],
    (_key, value) => (typeof value === "bigint" ? `${value}n` : value),
  );
}

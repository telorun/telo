/**
 * What another load of a running application changed, in every module context
 * that stands: the declarations of each, the libraries an import leads to, the
 * kinds they register and the files their resources embedded.
 */
import { foldIntegrity, isKindDocument, libraryGraph, moduleIdentitiesOf, type AnalysisRegistry, type LoadedGraph } from "@telorun/analyzer";
import type { ResourceManifest } from "@telorun/sdk";
import { KindReach } from "./kind-reach.js";
import { libraryInstanceOf } from "./controllers/module/library-instance.js";
import { sharedLibraries } from "./controllers/module/shared-libraries.js";
import type { LibraryAnalysis, LibraryLoad, LibraryLoads, ModuleDeclarations } from "./library-loads.js";
import type { LoadedState } from "./loaded-state.js";
import type { ModuleContext } from "./module-context.js";
import { modulesThatMoved } from "./reconcile.js";
import type { SearchedLoad } from "./reconcile-search.js";
import type { HeldLoad } from "./early-bound-edges.js";
import type { Holder } from "./holder.js";
import { moduleScopeId } from "./module-scope-id.js";
import { instancesOf } from "./standing-instances.js";
import { kindNode, moduleNode, type StandingModules } from "./standing-modules.js";

/** One load with what it holds of the root module, as edges are compared against it. */
export interface HeldState {
  readonly state: LoadedState;
  readonly libraries: LibraryLoads;
  readonly held: HeldLoad;
}

/** One load as a search and a build read it. */
export class ReadLoad implements SearchedLoad {
  readonly root: HeldLoad;
  readonly kinds: KindReach;
  private readonly loads = new Map<ModuleContext, LibraryLoad>();
  private readonly signatures = new Map<string, string | undefined>();

  constructor(
    private readonly from: HeldState,
    private readonly rootContext: ModuleContext,
  ) {
    const { held, state } = from;
    this.kinds = new KindReach(state.registry);
    this.root = {
      get reads() {
        return held.reads;
      },
      signatures: { get: (id: string) => held.signatures.get(id) ?? this.signatures.get(id) },
      contractOf: (read) => held.contractOf(read),
      declarationKindsOf: (read) => held.declarationKindsOf(read),
      surelyStarted: (started) => held.surelyStarted(started),
    };
  }

  /** Read what the library of `context` is in this load. */
  async read(context: ModuleContext): Promise<LibraryLoad> {
    const load = await this.from.libraries.of(libraryInstanceOf(context)!, context.needPath[context.needPath.length - 1]!);
    this.loads.set(context, load);
    for (const [name, declaration] of [...load.resources, ...load.kinds]) {
      this.signatures.set(moduleScopeId(declaration, context.needPath), load.signature(name));
    }
    return load;
  }

  /** Read every library of `modules` not read yet. */
  async cover(modules: StandingModules): Promise<void> {
    for (const context of modules.contexts) if (context !== modules.root && !this.loads.has(context)) await this.read(context);
  }

  declared(context: ModuleContext): ModuleDeclarations {
    if (context === this.rootContext) return this.from.state.declarations;
    return this.loads.get(context) ?? standingDeclarations(context);
  }

  analysis(context: ModuleContext): LibraryAnalysis {
    return this.from.libraries.analysis(libraryInstanceOf(context)!, this.loads.get(context)!);
  }

  /** The registry as `context` reads it in this load. */
  viewOf(context: ModuleContext): AnalysisRegistry | undefined {
    return context === this.rootContext ? this.from.state.view : (this.loads.get(context)?.view ?? context.analysisView);
  }
}

/** What stands in a library the load was not read for: one that goes whole. */
function standingDeclarations(context: ModuleContext): ModuleDeclarations {
  const declared = context.ownDeclarations();
  const isKind = ([, declaration]: [string, ResourceManifest]) => isKindDocument(declaration);
  return {
    resources: new Map(declared.filter((each) => !isKind(each))),
    kinds: new Map(declared.filter(isKind)),
    order: [],
    signature: () => undefined,
  };
}

export interface LoadChanges {
  /** The application document changed, which nothing but a restart applies. */
  readonly document: boolean;
  /** What changed, came or went. */
  readonly changed: Set<string>;
  readonly previous: ReadLoad;
  readonly next: ReadLoad;
  /** The shared library each import of the next load leads to, by its place. */
  readonly targets: ReadonlyMap<string, ModuleContext>;
}

/** What `next` changed of what `previous` made `modules` run. */
export async function loadChanges(
  before: HeldState,
  after: HeldState,
  modules: StandingModules,
  resolveImport: (from: string, source: string) => Promise<string>,
  /** The local applications a resource runs, whose files it does not answer for. */
  applicationsOf: (holder: Holder) => ReadonlySet<string>,
): Promise<LoadChanges> {
  const { root } = modules;
  const previous = new ReadLoad(before, root);
  const next = new ReadLoad(after, root);
  const changed = new Set<string>();
  const targets = new Map<string, ModuleContext>();
  const found = (document: boolean): LoadChanges => ({ document, changed, previous, next, targets });
  if (before.state.documentSignature !== after.state.documentSignature) return found(true);
  if (await before.state.documentFiles.changed()) return found(true);

  const shared = new Map([...sharedLibraries(root).values()].map((library) => [library.url, library.context]));
  /** The modules whose kinds two readings of them told apart. */
  const compared = new Set<string>();
  // An importer before what it imports: a library whose every import is replaced goes with them.
  const whole = new Set<ModuleContext>();
  for (const context of [...modules.contexts].reverse()) {
    if (context !== root) {
      const imports = modules.importsOf(context);
      if (imports.length > 0 && imports.every((by) => changed.has(by) || whole.has(modules.at(by).context))) {
        whole.add(context);
        continue;
      }
      const [was, is] = [await previous.read(context), await next.read(context)];
      const moved =
        was.documentSignature !== is.documentSignature ||
        is.scope.identity !== context.ownModule() ||
        JSON.stringify(was.scope.reexports.entries) !== JSON.stringify(is.scope.reexports.entries);
      if (moved) {
        for (const by of imports) changed.add(by);
        if (imports.length === 0) changed.add(moduleNode(context));
        whole.add(context);
      }
    }
    const module = context.ownModule();
    const [was, is] = [previous.declared(context), next.declared(context)];
    if (module !== undefined) compared.add(module);
    for (const name of new Set([...was.kinds.keys(), ...is.kinds.keys()])) {
      if (was.signature(name) !== is.signature(name)) changed.add(kindNode(`${module}.${name}`));
    }
    if (whole.has(context)) continue;
    for (const name of new Set([...was.resources.keys(), ...is.resources.keys()])) {
      if (was.signature(name) !== is.signature(name)) changed.add(modules.key(context, name));
    }
    for (const [name, declaration] of is.resources) {
      if (declaration.kind !== "Telo.Import") continue;
      const place = modules.key(context, name);
      const url = await targetOf(declaration, context, resolveImport);
      const reached = shared.get(url);
      if (reached) targets.set(place, reached);
      const library = modules.library(context, name);
      if (library && libraryInstanceOf(library)!.url !== url) changed.add(place);
    }
    for (const { name, holder } of instancesOf(context)) {
      if (holder?.embedded && (await holder.embedded.changed(applicationsOf(holder)))) changed.add(modules.key(context, name));
    }
  }

  const moved = new Set(modulesThatMoved(before.state.graph!, after.state.graph!));
  // No instance of such a library stands to be read twice, so all of it may have changed.
  for (const { graph, registry } of [before.state, after.state]) {
    const identities = moduleIdentitiesOf(graph!);
    for (const source of moved) {
      const module = identities.identityOf(source);
      if (module === undefined || compared.has(module)) continue;
      for (const kind of registry.allKinds()) if (kind.startsWith(`${module}.`)) changed.add(kindNode(kind));
    }
  }
  for (const [context, holder] of scopedImportsOf(after.state.graph!, moved, changed, modules)) {
    const { resources, kinds } = next.declared(context);
    if (resources.has(holder)) changed.add(modules.key(context, holder));
    else if (kinds.has(holder)) changed.add(kindNode(`${context.ownModule()}.${holder}`));
  }
  return found(false);
}

/** The module the import `declaration` leads to in `graph`. */
export function importedSource(graph: LoadedGraph, { metadata }: ResourceManifest): string | undefined {
  return graph.importEdges.get(metadata.source as string)?.get(metadata.name)?.targetSource;
}

function targetOf(declaration: ResourceManifest, context: ModuleContext, resolve: (from: string, source: string) => Promise<string>): Promise<string> {
  const { source, integrity, metadata } = declaration as ResourceManifest & { source: string; integrity?: string };
  return resolve((metadata.source as string | undefined) ?? context.source, foldIntegrity(source, integrity));
}

/** The top-level holder of every scoped import of a standing module whose library,
 *  or one beneath it, is among `moved`: each run of its scope makes one anew. */
function scopedImportsOf(
  graph: LoadedGraph,
  moved: ReadonlySet<string>,
  changed: ReadonlySet<string>,
  modules: StandingModules,
): [ModuleContext, string][] {
  const found: [ModuleContext, string][] = [];
  if (!graph.scopedImportEdges || (moved.size === 0 && changed.size === 0)) return found;
  const identities = moduleIdentitiesOf(graph);
  for (const [source, module] of graph.modules) {
    const identity = identities.identityOf(source);
    const contexts = modules.contexts.filter((context) => context.ownModule() === identity);
    if (contexts.length === 0) continue;
    for (const file of [module.owner, ...module.partials]) {
      for (const edge of graph.scopedImportEdges.get(file.source) ?? []) {
        if (![...libraryGraph(graph, edge.targetSource).modules.keys()].some((each) => moved.has(each))) continue;
        for (const context of contexts) found.push([context, edge.holders[0]!.name]);
      }
    }
  }
  return found;
}

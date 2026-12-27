/**
 * A written canonical schema id, `telo:<Name>/<Type>` as a manifest writes it,
 * is a written reference like `telo://<Alias>/<Type>`: `<Name>` is a module
 * NAME, resolved from where the writer stands to the identity of the module it
 * means (`module-identity.ts`) — the id canonicalization mints. The rule reads
 * names and graph structure only, never what a module declares, so it answers
 * alike in every configuration:
 *
 *  1. the writer's own name means the writer;
 *  2. else the targets of the writer's own `imports:` entries and scoped imports
 *     carrying `<Name>` — one is the answer, two or more are ambiguous;
 *  3. else the modules of the graph carrying `<Name>` — one is the answer, two
 *     or more are ambiguous.
 *
 * A minted id is an identity and is never read here. In a graph whose names are
 * unique every answer is the name itself.
 *
 * Browser-safe.
 */
import type { ImportEdge, LoadedGraph, ScopedImportEdge } from "./loaded-types.js";
import { declaredModuleName, moduleIdentitiesOf, type ModuleIdentities, type ModuleIdentityGraph } from "./module-identity.js";

/** What the rule reads of a graph. */
export interface WrittenModuleGraph {
  /** The name module identity `identity` carries, when the graph holds it. */
  nameOf(identity: string): string | undefined;
  /** The distinct identities the `imports:` entries and scoped imports of
   *  the module `writer` reach. */
  importTargetsOf(writer: string): readonly string[];
  /** Every identity of the graph carrying `name`, in claim order. */
  modulesNamed(name: string): readonly string[];
  /** The canonical source of the module `identity`. */
  sourceOf(identity: string): string | undefined;
}

/** One module a written id may mean. */
export interface WrittenModuleCandidate {
  readonly identity: string;
  readonly source: string | undefined;
}

/** The module a written id names, or every module it may name when the rule
 *  finds two or more at one step. */
export type WrittenModuleAnswer =
  | { readonly identity: string }
  | { readonly ambiguous: readonly WrittenModuleCandidate[] };

/** The module the name `name`, written in a canonical id by the module
 *  `writer`, means; undefined when no module of the graph carries it. */
export function writtenModuleOf(
  name: string,
  writer: string | undefined,
  graph: WrittenModuleGraph,
): WrittenModuleAnswer | undefined {
  if (writer !== undefined && graph.nameOf(writer) === name) return { identity: writer };
  const imported = writer === undefined ? [] : graph.importTargetsOf(writer).filter((target) => graph.nameOf(target) === name);
  const step = imported.length > 0 ? imported : graph.modulesNamed(name);
  if (step.length === 0) return undefined;
  if (step.length === 1) return { identity: step[0]! };
  return { ambiguous: step.map((identity) => ({ identity, source: graph.sourceOf(identity) })) };
}

/** The identity a written id's module resolves to, when it resolves to one. */
export function writtenModuleIdentity(answer: WrittenModuleAnswer | undefined): string | undefined {
  return answer && "identity" in answer ? answer.identity : undefined;
}

/** What {@link loadedWrittenModules} reads of a loaded graph: a graph a
 *  host builds by hand may carry no identity record, whose modules are then
 *  keyed by their sources. */
export type WrittenModuleSource = Pick<LoadedGraph, "modules" | "importEdges"> &
  Partial<Pick<LoadedGraph, "rootSource" | "scopedImportEdges" | "overrides" | "moduleIdentities">>;

/** The rule's reading of a loaded graph, and the key it names each module by:
 *  its identity, or its source where the graph carries no identity record. */
export interface LoadedWrittenModules {
  readonly graph: WrittenModuleGraph;
  keyOf(source: string): string | undefined;
}

/**
 * A module read with no graph around it: its own name names it, and no other
 * module is known. Enough to ask whether a written id names the writer itself,
 * which rule 1 alone decides — a name rules 2 and 3 answer is never the
 * writer's own.
 */
export function standaloneWrittenModule(identity: string, name: string): WrittenModuleGraph {
  return {
    nameOf: (key) => (key === identity ? name : undefined),
    importTargetsOf: () => [],
    modulesNamed: () => [],
    sourceOf: () => undefined,
  };
}

/** Each graph's reading, with the identity record it was made of. A graph read
 *  while it loads holds none yet: its modules are keyed by their sources and may
 *  still grow, so that reading is never kept. */
const graphs = new WeakMap<object, { identities: ModuleIdentities; read: LoadedWrittenModules }>();

/** What the rule reads of a loaded graph, over its module identities and its
 *  import edges. */
export function loadedWrittenModules(graph: WrittenModuleSource): LoadedWrittenModules {
  const identities =
    graph.moduleIdentities ?? (graph.rootSource !== undefined ? moduleIdentitiesOf(graph as ModuleIdentityGraph) : undefined);
  const known = graphs.get(graph.modules);
  if (known && known.identities === identities) return known.read;
  const keyOf = (source: string): string | undefined =>
    identities ? identities.identityOf(source) : graph.modules.has(source) ? source : undefined;
  const names = new Map<string, string>();
  const sources = new Map<string, string>();
  const byName = new Map<string, string[]>();
  const imports = new Map<string, string[]>();
  for (const [source, mod] of graph.modules) {
    const key = keyOf(source);
    const name = declaredModuleName(mod);
    if (key === undefined || name === undefined || names.has(key)) continue;
    names.set(key, name);
    sources.set(key, source);
    byName.set(name, [...(byName.get(name) ?? []), key]);
    const targets = new Set<string>();
    for (const file of [mod.owner, ...mod.partials]) {
      const edges: ImportEdge[] = [
        ...(graph.importEdges.get(file.source)?.values() ?? []),
        ...((graph.scopedImportEdges?.get(file.source) ?? []) as ScopedImportEdge[]),
      ];
      for (const edge of edges) {
        const target = keyOf(edge.targetSource);
        if (target !== undefined) targets.add(target);
      }
    }
    imports.set(key, [...targets]);
  }
  // Claim order: the record lists identities as they were claimed.
  if (identities) {
    const order = new Map<string, number>();
    let index = 0;
    for (const [identity] of identities.entries()) order.set(identity, index++);
    for (const list of byName.values()) list.sort((a, b) => (order.get(a) ?? 0) - (order.get(b) ?? 0));
  }
  const read: LoadedWrittenModules = {
    graph: {
      nameOf: (key) => names.get(key),
      importTargetsOf: (writer) => imports.get(writer) ?? [],
      modulesNamed: (name) => byName.get(name) ?? [],
      sourceOf: (key) => sources.get(key),
    },
    keyOf,
  };
  if (identities) graphs.set(graph.modules, { identities, read });
  return read;
}

/**
 * The written-id answers of every module some registered graph holds, each
 * read in the first graph registered that holds it — so a library a host loads
 * after the load keeps the load's answers for every module the load reached.
 */
export class WrittenModules {
  private readonly graphByWriter = new Map<string, WrittenModuleGraph>();

  /** Every module `graph` holds answers through it, unless an earlier graph holds it. */
  register(graph: LoadedGraph): void {
    const read = loadedWrittenModules(graph);
    for (const source of graph.modules.keys()) {
      const identity = read.keyOf(source);
      if (identity !== undefined && read.graph.nameOf(identity) !== undefined && !this.graphByWriter.has(identity)) {
        this.graphByWriter.set(identity, read.graph);
      }
    }
  }

  /** What `name`, written in a canonical id by the module `writer`, means;
   *  undefined for a writer no registered graph holds. */
  readonly answer = (name: string, writer: string | undefined): WrittenModuleAnswer | undefined => {
    const graph = writer === undefined ? undefined : this.graphByWriter.get(writer);
    return graph ? writtenModuleOf(name, writer, graph) : undefined;
  };
}

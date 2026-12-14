import type { ResourceManifest } from "@telorun/sdk";
import { isExpansionSentinel } from "@telorun/templating";
import { AnalysisRegistry } from "../src/analysis-registry.js";
import { StaticAnalyzer } from "../src/analyzer.js";
import { expandChoices } from "../src/choice-expansion.js";
import { readChoices } from "../src/choice-reading.js";
import { choiceScopeOf } from "../src/choice-scope.js";
import { completeAssignment } from "../src/graph-configurations.js";
import type { ModuleGraph } from "../src/module-graph.js";
import { isModuleKind } from "../src/module-kinds.js";
import type { ModuleDocuments } from "../src/module-documents.js";
import type { AnalysisOptions } from "../src/types.js";
import { registeredNeedTable } from "../src/validate-needs.js";

/** A loaded manifest set, as the corpus loaders return one. */
export interface LoadedSet {
  readonly manifests: ResourceManifest[];
  readonly moduleDocuments: readonly ModuleDocuments[];
  readonly applicationSources?: AnalysisOptions["applicationSources"];
}

/** What a module graph draws, compared: every edge by where it leaves, where
 *  it lands, where it is written and its class; every box's ports. */
export function drawn(graph: ModuleGraph): { edges: string[]; ports: string[] } {
  return {
    edges: graph.edges.map((e) => JSON.stringify([e.from, e.to ?? null, e.path, e.class])).sort(),
    ports: graph.nodes.map((n) => JSON.stringify([n.id, n.ports])).sort(),
  };
}

/** The analysis of `loaded`, on a registry of its own, and what drawing it
 *  takes. */
export function analysed(loaded: LoadedSet) {
  const options: AnalysisOptions = {
    moduleDocuments: loaded.moduleDocuments as ModuleDocuments[],
    ...(loaded.applicationSources ? { applicationSources: loaded.applicationSources } : {}),
  };
  const registry = new AnalysisRegistry();
  new StaticAnalyzer().analyze(loaded.manifests, options, registry);
  const analysis = registry.analysisOf(loaded.manifests);
  const root = loaded.manifests.find((m) => isModuleKind(m.kind));
  const entryModule = root?.metadata?.name as string | undefined;
  return { options, registry, analysis, root, entryModule };
}

/** `loaded`'s module graph drawn in `configuration`, and the oracle: the same
 *  configuration's expansion analysed alone, as a set no choice varies, on a
 *  registry of its own, and drawn as written. `loaded` is analysed once for
 *  every configuration asked of the returned function. */
export function drawingsOf(loaded: LoadedSet): {
  readonly dimensions: ReturnType<typeof analysed>["analysis"]["graphConfigurations"]["dimensions"];
  at(configuration: Record<string, unknown>): { configured: ModuleGraph; oracle: ModuleGraph };
} {
  const { options, registry, analysis, root, entryModule } = analysed(loaded);
  const declarations = loaded.manifests.filter((m) => !isExpansionSentinel(m));
  // The configuration's expansion as the analysis expands it: the oracle reads
  // the same decisions, never another reading of them.
  const reading = readChoices(
    declarations,
    loaded.manifests.filter(isExpansionSentinel),
    choiceScopeOf(declarations, registry, undefined, registeredNeedTable(declarations, registry, options.moduleDocuments)),
  );
  return {
    dimensions: analysis.graphConfigurations.dimensions,
    at: (configuration) => {
      const drawOptions = { ...(root ? { root } : {}), ...(entryModule ? { entryModule } : {}), configuration };
      const configured = analysis.moduleGraph(registry.moduleGraphDeps(loaded.manifests, drawOptions), drawOptions);
      const assignment = completeAssignment(analysis.graphConfigurations, configuration);
      const expanded = expandChoices(loaded.manifests, reading.decide(assignment), undefined, true).manifests;
      const alone = new AnalysisRegistry();
      new StaticAnalyzer().analyze(expanded, options, alone);
      const aloneRoot = expanded.find((m) => isModuleKind(m.kind) && m.metadata?.name === entryModule);
      const aloneOptions = { ...(aloneRoot ? { root: aloneRoot } : {}), ...(entryModule ? { entryModule } : {}) };
      const oracle = alone.analysisOf(expanded).moduleGraph(alone.moduleGraphDeps(expanded, aloneOptions), aloneOptions);
      return { configured, oracle };
    },
  };
}

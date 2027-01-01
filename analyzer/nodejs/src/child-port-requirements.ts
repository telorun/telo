import { isExpansionSentinel } from "@telorun/templating";
import { AnalysisRegistry } from "./analysis-registry.js";
import { choiceScopeOf } from "./choice-scope.js";
import { readChoices } from "./choice-reading.js";
import { registerLoadedGraph } from "./graph-registration.js";
import { inputRequirements } from "./input-requirements.js";
import type { LoadedGraph } from "./loaded-types.js";
import { needGraphFromLoadedGraph, needGraphScopeOf, resolveNeedTable } from "./need-table.js";
import { moduleIdentityOfDocument } from "./module-identity.js";

const requiredByChild = new WeakMap<LoadedGraph, ReadonlySet<string>>();

/**
 * The ports a child application requires in every configuration, from its own
 * requirements: its graph registered alone, its choices and need table read as a
 * run of it reads them, once per child graph. A child's own children are never
 * loaded, so this does not recurse.
 */
export function requiredInEveryConfiguration(child: LoadedGraph): ReadonlySet<string> {
  let known = requiredByChild.get(child);
  if (!known) requiredByChild.set(child, (known = readRequiredPorts(child)));
  return known;
}

function readRequiredPorts(child: LoadedGraph): ReadonlySet<string> {
  const registry = new AnalysisRegistry();
  const { manifests, moduleDocuments } = registerLoadedGraph(child, registry);
  const root = manifests.find((m) => m.kind === "Telo.Application");
  const table = resolveNeedTable(needGraphFromLoadedGraph(child, needGraphScopeOf(registry, moduleIdentityOfDocument(root))));
  const declarations = manifests.filter((m) => !isExpansionSentinel(m));
  const choices = readChoices(declarations, manifests.filter(isExpansionSentinel), choiceScopeOf(declarations, registry, undefined, table, moduleDocuments));
  const out = new Set<string>();
  for (const input of inputRequirements(manifests, choices, table, moduleDocuments).inputs) {
    if (input.block === "ports" && input.required && !input.requiredWhen) out.add(input.name);
  }
  return out;
}

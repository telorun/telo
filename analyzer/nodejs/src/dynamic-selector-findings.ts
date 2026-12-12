/**
 * `X_TELO_REF_DYNAMIC_SELECTOR` over every configuration at once: each edge of
 * the conditioned call graph whose use a case map's selector written in CEL
 * decides, reported at the selector where the edge holds — and once in each
 * branch no configuration takes, at its witness. The graph is the one reader
 * of a selector: which case holds (`resolveUseAtSite`) and where the selector
 * stands (`selectorOf`). Scoped to the entry's own modules: a published
 * dependency's manifest is not the consumer's to fix.
 *
 * A finding is in the raw form a configuration's own takes, about the node it
 * is reported at — placement moves it to where it is written.
 *
 * Browser-safe.
 */
import type { ConditionedCallGraph, GraphWorld, HeldGraphEdge } from "./conditioned-call-graph.js";
import type { ChoiceDecider, ConditionedDeclaration, ConditionedExpansion } from "./conditioned-expansion.js";
import { aboutDeclaration } from "./placement.js";
import type { Condition } from "./presence-condition.js";
import { placeByUnionKeysBy } from "./region-part.js";
import { pathText } from "./template-expansion.js";
import { DiagnosticSeverity, type AnalysisDiagnostic } from "./types.js";
import { readDeadBranches, type PassTable } from "./union-passes.js";
import { dynamicSelectorMessage } from "./validate-ref-slots.js";
import type { DeadBranchRun, WorldReader } from "./world-reader.js";

type Keys = readonly (string | number)[];

export interface DynamicSelectorPassInputs {
  readonly union: ConditionedExpansion;
  readonly graph: ConditionedCallGraph;
  readonly rootModules: ReadonlySet<string>;
  readonly deadBranches: readonly DeadBranchRun[];
}

export function dynamicSelectorPass(inputs: DynamicSelectorPassInputs): PassTable {
  const { graph } = inputs;
  const sites = dynamicEdges(inputs);
  return {
    found: entries(inputs, graph.conditionWorld(), sites).map((entry) => ({
      held: entry.held,
      render: (read: WorldReader<Condition>) => entry.render(read),
    })),
    dead: readDeadBranches("dynamicSelectors", inputs.deadBranches, (branch) =>
      entries(inputs, graph.witnessWorld(branch.world), sites)
        .filter((entry) => entry.held)
        .map((entry) => ({ branch, render: (read: ChoiceDecider) => entry.render(read) })),
    ),
  };
}

/** An edge a selector written in CEL decides, with its owner's place. */
interface DynamicEdge {
  readonly edge: HeldGraphEdge;
  readonly selector: Keys;
  /** Where the owner stands in the edge's declaration. */
  readonly base: Keys;
}

/** Every edge of the entry's own modules a selector written in CEL decides. */
function dynamicEdges(inputs: DynamicSelectorPassInputs): DynamicEdge[] {
  const { graph, rootModules } = inputs;
  const out: DynamicEdge[] = [];
  for (const edge of graph.edges) {
    if (edge.edge.unresolvedReason !== "dynamic") continue;
    const owner = graph.readingsOf(edge.owner).find((reading) => reading.declaration === edge.declaration);
    if (!owner || owner.node.type !== "resource") continue;
    const module = (owner.node.manifest.metadata as { module?: string } | undefined)?.module;
    if (module && !rootModules.has(module)) continue;
    const selector = graph.selectorOf(edge);
    if (selector) out.push({ edge, selector, base: owner.keys });
  }
  return out;
}

function entries<T>(
  inputs: DynamicSelectorPassInputs,
  world: GraphWorld<T>,
  sites: readonly DynamicEdge[],
): { held: T; render(read: ChoiceDecider): AnalysisDiagnostic[] }[] {
  const { union, graph } = inputs;
  const out: { held: T; render(read: ChoiceDecider): AnalysisDiagnostic[] }[] = [];
  for (const { edge, selector, base } of sites) {
    const held = world.at(edge);
    if (world.logic.isFalse(held)) continue;
    out.push({
      held,
      render: (read) => {
        const owner = graph.identityBy(edge.owner, read);
        const declaration = edge.declaration;
        const selectorPath = pathIn(union, declaration, base, selector, read);
        const found: AnalysisDiagnostic = {
          severity: DiagnosticSeverity.Error,
          code: "X_TELO_REF_DYNAMIC_SELECTOR",
          source: "telo-analyzer",
          message: dynamicSelectorMessage(selectorPath, pathIn(union, declaration, base, edge.keys, read)),
          data: {
            resource: { kind: owner.kind, name: owner.name },
            filePath: (owner.manifest.metadata as { source?: string } | undefined)?.source,
            path: selectorPath,
          },
        };
        return [base.length > 0 ? aboutDeclaration(found, edge.owner) : found];
      },
    });
  }
  return out;
}

/** The projected path of the place at `keys` of `declaration`, relative to the
 *  node standing at `base` there, where `read` decides the choices. */
function pathIn(union: ConditionedExpansion, declaration: ConditionedDeclaration, base: Keys, keys: Keys, read: ChoiceDecider): string {
  const at = placeByUnionKeysBy(union, declaration, keys, read).at;
  const own = base.length === 0 ? [] : placeByUnionKeysBy(union, declaration, base, read).at;
  return pathText(at.slice(own.length));
}

/**
 * The passes over a module's whole population of declarations, each read once
 * over every configuration at once and once in each branch no configuration
 * takes: an import alias a kind's contexts shadow, and a library's export
 * entries naming nothing. Each holds a finding where its declarations are
 * present (`validate-module-call-names.ts`, `validate-exports.ts` own the rules).
 *
 * Browser-safe.
 */
import type { ResourceManifest } from "@telorun/sdk";
import type { AliasResolver } from "./alias-resolver.js";
import { takenAt, type ConditionedExpansion } from "./conditioned-expansion.js";
import type { ConditionedCallGraph } from "./conditioned-call-graph.js";
import type { DefinitionRegistry } from "./definition-registry.js";
import { BOOLEAN_LOGIC, type LoopLogic } from "./dependency-graph.js";
import type { FindingOrder } from "./finding-order.js";
import { kindContextNames } from "./kind-context-names.js";
import { moduleImports } from "./module-imports.js";
import type { NamedShapeReader } from "./named-shape-reader.js";
import { FALSE, TRUE, type Condition } from "./presence-condition.js";
import { fixedFindings, readDeadBranches, type PassTable } from "./union-passes.js";
import { exportFindings } from "./validate-exports.js";
import { moduleCallNameFindings, type HeldContextName } from "./validate-module-call-names.js";
import type { DeadBranchRun } from "./world-reader.js";

export interface ModuleCallNamePassInputs {
  readonly union: ConditionedExpansion;
  readonly graph: ConditionedCallGraph;
  readonly defs: DefinitionRegistry;
  readonly aliases: AliasResolver;
  readonly aliasesByModule: ReadonlyMap<string, AliasResolver>;
  readonly rootModules: ReadonlySet<string>;
  /** The named shapes, as the analysis reads them. */
  readonly shapes: NamedShapeReader;
  readonly order: FindingOrder;
  readonly deadBranches: readonly DeadBranchRun[];
}

/** `IMPORT_ALIAS_SHADOWS_CONTEXT`: one pass over the call graph's resource
 *  nodes — every declaration, whether at top level, extracted, a scope member
 *  or a forward view — each with the names its kind's contexts declare. */
export function moduleCallNamePass(inputs: ModuleCallNamePassInputs): PassTable {
  const { union, graph, defs, aliases, aliasesByModule, rootModules, shapes, order } = inputs;
  const { space } = union;
  const imports = moduleImports(union.declarations.map((d) => d.manifest));
  const resourceNodes = graph.nodes.filter((node) => node.node.type === "resource");
  // Each class's names are computed once, however many kinds reach it.
  const named = new Map<object, readonly HeldContextName<Condition>[]>();
  const namesOf = (schema: Record<string, any>): readonly HeldContextName<Condition>[] => {
    let known = named.get(schema);
    if (!known) {
      known = kindContextNames(schema, shapes, (id) => defs.schemaForId(id)).map(({ name, condition }) => ({ name, held: condition }));
      named.set(schema, known);
    }
    return known;
  };
  const find = <T>(
    logic: LoopLogic<T>,
    heldOf: (node: (typeof resourceNodes)[number]) => T,
    namesAt: (schema: Record<string, any>) => readonly HeldContextName<T>[],
  ) => {
    const byId = new Map<string, { manifest: ResourceManifest; held: T }>();
    for (const node of resourceNodes) {
      const known = byId.get(node.id);
      const held = heldOf(node);
      byId.set(node.id, { manifest: (node.node as { manifest: ResourceManifest }).manifest, held: known ? logic.or(known.held, held) : held });
    }
    return moduleCallNameFindings<T>({
      logic,
      declarations: [...byId.values()],
      imports,
      registry: defs,
      aliases,
      aliasesByModule,
      rootModules,
      order,
      namesOf: namesAt,
    });
  };
  const live = graph.conditionWorld();
  return {
    found: fixedFindings(
      find(live.logic, (node) => live.at(node), namesOf).map(({ diagnostic, held }) => ({ diagnostic, condition: held })),
    ),
    dead: readDeadBranches("moduleCallNames", inputs.deadBranches, (branch) => {
      const world = graph.witnessWorld(branch.world);
      return find(
        world.logic,
        (node) => world.at(node),
        (schema) => namesOf(schema).map(({ name, held }) => ({ name, held: space.holds(held, branch.world.assignment) })),
      )
        .filter(({ held }) => held)
        .map(({ diagnostic }) => ({ branch, render: () => [diagnostic] }));
    }),
  };
}

export interface ExportPassInputs {
  readonly union: ConditionedExpansion;
  readonly defs: DefinitionRegistry;
  readonly aliases: AliasResolver;
  readonly rootModules: ReadonlySet<string>;
  readonly deadBranches: readonly DeadBranchRun[];
}

/** `EXPORT_KIND_UNKNOWN` / `EXPORT_RESOURCE_UNKNOWN`: each entry of a library's
 *  export lists, held where no declaration of the name it gives is present. */
export function exportPass(inputs: ExportPassInputs): PassTable {
  const { union, defs, aliases, rootModules } = inputs;
  const { space } = union;
  const logic: LoopLogic<Condition> = {
    TRUE,
    FALSE,
    and: (a, b) => space.and(a, b),
    or: (a, b) => space.or(a, b),
    not: (a) => space.not(a),
    isFalse: (a) => a === FALSE,
  };
  const entries = exportFindings<Condition>({
    logic,
    declarations: union.declarations.map((d) => ({ manifest: d.manifest, held: d.unreachable ? FALSE : d.condition })),
    registry: defs,
    aliases,
    rootModules,
  });
  return {
    found: entries.filter((entry) => entry.held !== FALSE).map((entry) => ({ held: entry.held, render: (read) => entry.render((held) => read.holds(held)) })),
    dead: readDeadBranches("exports", inputs.deadBranches, (branch) =>
      exportFindings<boolean>({
        logic: BOOLEAN_LOGIC,
        declarations: union.declarations.map((d) => ({
          manifest: d.manifest,
          held: takenAt(space, d.condition, d.path, branch.world.assignment, branch.world.forcing),
        })),
        registry: defs,
        aliases,
        rootModules,
      })
        .filter((entry) => entry.held)
        .map((entry) => ({ branch, render: () => entry.render((held) => held) })),
    ),
  };
}

import type { ResourceDefinition, ResourceManifest } from "@telorun/sdk";
import type { AliasResolver } from "./alias-resolver.js";
import type { DefinitionRegistry } from "./definition-registry.js";
import { isEntryOwned } from "./entry-ownership.js";
import { observedStateOf } from "./capability-roster.js";
import { importerDefResolver } from "./extends-resolution.js";
import {
  OBSERVED_MAPPING_FIELD,
  observedEntriesReached,
  observedEntryReads,
  observedStateFactsOf,
  observedStateProblem,
} from "./observed-state-mapping.js";
import { templateBodies } from "./template-body.js";
import { DiagnosticSeverity, type AnalysisDiagnostic } from "./types.js";
import { reportsFromInit } from "./validate-observed-state.js";
import { printedKindOf } from "./kind-spelling.js";

const SOURCE = "telo-analyzer";

/**
 * A kind document's observed state: `OBSERVED_STATE_UNREPORTED` for a `status:`
 * on a kind whose role never reports observed state, and for a templated kind's
 * `status:`, own or inherited, that nothing maps; `OBSERVED_STATE_UNDECLARED` (a
 * mapping with no `status:` along `extends`) — all twinned by the kernel when the
 * kind registers — and `OBSERVED_STATE_NEVER_RUN` for a status read of an entry
 * the kind's dispatch never reaches. What the mapping's expressions type as is
 * the CEL check's.
 */
export function validateObservedStateMapping(
  manifests: readonly ResourceManifest[],
  registry: DefinitionRegistry,
  aliases: AliasResolver,
  aliasesByModule: Map<string, AliasResolver>,
  rootModules: ReadonlySet<string>,
): AnalysisDiagnostic[] {
  const diagnostics: AnalysisDiagnostic[] = [];
  const resolveDef = importerDefResolver(registry, aliases);
  for (const m of manifests) {
    if (m.kind !== "Telo.Definition" && m.kind !== "Telo.Abstract") continue;
    const name = m.metadata?.name as string | undefined;
    if (!name || !isEntryOwned(m, rootModules)) continue;
    const filePath = (m.metadata as { source?: string } | undefined)?.source;
    const resource = { kind: m.kind, name };
    const label = `${printedKindOf(m)}/${name}`;
    const definition = m as unknown as ResourceDefinition;

    const facts = observedStateFactsOf(definition, resolveDef);
    const problem = observedStateProblem(definition, facts, label);
    if (problem) {
      diagnostics.push({
        severity: DiagnosticSeverity.Error,
        code: problem.code,
        source: SOURCE,
        message: problem.message,
        data: { resource, filePath, path: problem.path },
      });
      continue;
    }
    // A kind never dispatched starts nothing its mapping could read.
    if (observedStateOf(facts.capability) === "none") continue;

    const observed = (m as Record<string, unknown>)[OBSERVED_MAPPING_FIELD];
    if (observed === undefined || observed === null) continue;
    const statusReads = observedEntryReads(observed).filter((read) => read.status);
    if (statusReads.length === 0) continue;
    const entries = new Map<string, ResourceDefinition | undefined>();
    for (const body of templateBodies(m, registry, aliases, { aliasesByModule, rootModules })) {
      const entryName = body.manifest.metadata?.name;
      if (typeof entryName === "string") entries.set(entryName, body.definition);
    }
    const reached = observedEntriesReached(m, registry, { aliases, aliasesByModule });
    const reported = new Set<string>();
    for (const read of statusReads) {
      // A read of a name the body does not declare as a plain entry is the
      // CEL check's (`CEL_UNKNOWN_FIELD`), or a family's, which an expansion decides.
      if (!entries.has(read.name) || reached.has(read.name) || reported.has(read.name)) continue;
      if (reportsFromInit(registry.effectiveKindOf(entries.get(read.name))?.capability)) continue;
      reported.add(read.name);
      diagnostics.push({
        severity: DiagnosticSeverity.Error,
        code: "OBSERVED_STATE_NEVER_RUN",
        source: SOURCE,
        message:
          `${label}: 'observed:' reads '${read.name}', which reports its observed state only while it is running, ` +
          `and nothing this kind dispatches to starts it. Name it in 'targets:' or the dispatch slot, or invoke it ` +
          `from a step of an entry that runs.`,
        data: { resource, filePath, path: read.path },
      });
    }
  }
  return diagnostics;
}

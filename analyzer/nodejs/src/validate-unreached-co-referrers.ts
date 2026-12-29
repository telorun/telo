import type { ResourceManifest } from "@telorun/sdk";
import type { CallGraph, CallGraphEdge, ResourceGraphNode } from "./call-graph.js";
import { messageSubject } from "./declaration-label.js";
import { registryCoReferrerCalls } from "./co-referrer-stand-ins.js";
import { scopedCoReferrerCalls } from "./co-referrers.js";
import type { DefinitionRegistry } from "./definition-registry.js";
import { shownReference } from "./validate-co-referrers.js";
import { pointerToPath } from "./resource-rule.js";
import { DiagnosticSeverity, type AnalysisDiagnostic } from "./types.js";
import { printedKindOf, printedModuleName } from "./kind-spelling.js";

export const CO_REFERRER_UNREACHED = "CO_REFERRER_UNREACHED";

/**
 * `CO_REFERRER_UNREACHED` over one configuration's call graph — a module-scope
 * declaration of the entry's own modules that would be a co-referrer (its kind
 * is one a registered `callsCoReferrers` names, or extends it, and it holds a
 * reference at that call's slot) whose target no `callsCoReferrers` dispatch
 * anywhere in the application names, so it is never called. Judged only under an Application root: a library's handler is
 * reached by whoever imports it. When a dispatch names another instance of the
 * same declaration, the target's module is imported more than once as isolated.
 * Over every configuration it is the `unreachedCoReferrers` pass
 * (`co-referrer-findings.ts`).
 */
export function unreachedCoReferrerDiagnostics(
  graph: CallGraph,
  defs: DefinitionRegistry,
  rootModules: ReadonlySet<string>,
  /** A declaration's canonical kind, resolved in its module's scope. */
  kindOf: (manifest: ResourceManifest) => string | undefined,
): AnalysisDiagnostic[] {
  const resolve = (kind: string) => defs.resolve(kind);
  const calls = registryCoReferrerCalls(defs);
  if (calls.length === 0) return [];

  const dispatches = graph.edges.filter((edge) => edge.callsCoReferrers);
  const out: AnalysisDiagnostic[] = [];
  for (const node of graph.nodes.values()) {
    if (node.type !== "resource" || node.scoped) continue;
    const module = moduleOf(node.manifest);
    if (!module || !rootModules.has(module)) continue;
    if (graph.edgesTo(node.id).some((edge) => edge.coReferrer)) continue;
    const kind = kindOf(node.manifest);
    if (!kind) continue;
    const written = new Map<string, CallGraphEdge>();
    for (const edge of graph.edgesFrom(node.id)) {
      if (edge.nested || edge.moduleCall || edge.coReferrer || written.has(edge.path)) continue;
      written.set(edge.path, edge);
    }
    for (const call of scopedCoReferrerCalls(kind, new Set(written.keys()), calls, resolve)) {
      const slot = pointerToPath(call.slot);
      const edge = written.get(slot)!;
      const targetNode = edge.to ? graph.nodes.get(edge.to) : undefined;
      if (targetNode?.type !== "resource") continue;
      const target = shownReference(node.manifest, slot) ?? edge.toName;
      const sameCall = dispatches.filter(
        (dispatch) => dispatch.callsCoReferrers!.kind === call.kind && dispatch.callsCoReferrers!.slot === call.slot,
      );
      const twin = sameCall.some((dispatch) => {
        const named = dispatch.to ? graph.nodes.get(dispatch.to) : undefined;
        return (
          named?.type === "resource" &&
          named.id !== targetNode.id &&
          named.name === targetNode.name &&
          moduleOf(named.manifest) === moduleOf(targetNode.manifest)
        );
      });
      out.push(unreachedCoReferrerDiagnostic(node, target, slot, twin ? moduleOf(targetNode.manifest) ?? "" : undefined));
    }
  }
  return out;
}

/** `CO_REFERRER_UNREACHED` at `node`'s `slot`, naming `target` as written; with
 *  `twinModule`, a dispatch names another instance of the target, whose module
 *  that is. */
export function unreachedCoReferrerDiagnostic(
  node: Pick<ResourceGraphNode, "kind" | "name" | "manifest">,
  target: string,
  slot: string,
  twinModule: string | undefined,
): AnalysisDiagnostic {
  const head = `${messageSubject(node.manifest, `${printedKindOf(node.manifest)} '${node.name}'`)} names ${target} at '${slot}', but no dispatch through a 'callsCoReferrers' slot names that ${target}`;
  const message =
    twinModule !== undefined
      ? `${head}: the dispatch names another instance of it, because module '${printedModuleName(twinModule)}' is imported more than once as isolated. Declare that library 'lifecycle: shared' so every import reaches one instance.`
      : `${head} in this application, so it is never called.`;
  return {
    severity: DiagnosticSeverity.Warning,
    code: CO_REFERRER_UNREACHED,
    source: "telo-analyzer",
    message,
    data: {
      resource: { kind: node.kind, name: node.name },
      filePath: (node.manifest.metadata as { source?: string } | undefined)?.source,
      path: slot,
    },
  };
}

function moduleOf(manifest: ResourceManifest): string | undefined {
  return (manifest.metadata as { module?: string } | undefined)?.module;
}

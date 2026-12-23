/**
 * What a run starts, by declaration — the cover of `OBSERVED_STATE_NEVER_RUN`
 * for one set of declarations, and the outline's started services.
 *
 * Browser-safe.
 */
import { graphDeclarationOf, readBootTargets, type BootTargetsInput } from "./boot-targets.js";
import { reExportedOwner, type CallGraph, type ResourceGraphNode } from "./call-graph.js";
import type { NeverRunWording } from "./observed-state-never-run.js";
import type { AnalysisDiagnostic } from "./types.js";

/**
 * The declarations a run starts, matched by declaration and never by name:
 * what the start walk records (`boot-targets.ts`) — one reach over
 * control-transferring edges from the root `targets:` items, the injected
 * declarations (a Library checked on its own: its exported resources too) and
 * what an edge of a declaration that is neither a service nor a runnable
 * reaches, a started service or runnable following its own edges. A
 * declaration is a graph node's identity ({@link graphDeclarationOf}); a
 * re-exported copy stands for the declaration it re-exports.
 */
export interface StartedDeclarations {
  /** Whether the declaration `declaration` is started. */
  starts(declaration: string): boolean;
  /** The declarations a boot surely starts — each reached from the root
   *  `targets:` or from one of `started`, whose own entries are read as made,
   *  through `Telo.Target`s and no `when:` — with `started` themselves. */
  surelyStarted(started: ReadonlySet<string>): ReadonlySet<string>;
  /** How a read of `declaration`, named `name`, that nothing starts is worded. */
  wordingOf(name: string, declaration: string): NeverRunWording;
  /** The start walk's `TARGET_DUPLICATE` findings. */
  readonly duplicates: readonly AnalysisDiagnostic[];
}

/** What {@link startedDeclarations} reads: one configuration's set and its
 *  call graph — passed in, never built here, one build per analysis. */
export type StartedDeclarationsInput = BootTargetsInput;

/** {@link StartedDeclarations} of one configuration's set. */
export function startedDeclarations(input: StartedDeclarationsInput): StartedDeclarations {
  const owners = reExportOwners(input.graph);
  const own = (id: string) => owners.get(id) ?? id;
  const boot = readBootTargets(input, own);
  const started = new Map<string, string>();
  for (const [id, { name }] of boot.started) if (!started.has(own(id))) started.set(own(id), name);
  const byName = new Map<string, string[]>();
  for (const [id, name] of started) (byName.get(name) ?? byName.set(name, []).get(name)!).push(id);
  const namedBy = new Map<string, { target: string; label: string }[]>();
  for (const [id, namings] of boot.namedBy) {
    const list = namedBy.get(own(id)) ?? namedBy.set(own(id), []).get(own(id))!;
    for (const { target, label } of namings) list.push({ target: own(target), label });
  }
  const declared = (resource: string) => [...(boot.recordedAs.get(resource) ?? [])].map(own);
  return {
    starts: (declaration) => started.has(own(declaration)),
    surelyStarted: (already) => {
      const sure = new Set([...already].map(own));
      const starters = new Set(
        [...boot.recordedAs.keys()].filter((resource) => declared(resource).some((declaration) => sure.has(declaration))),
      );
      for (let grew = true; grew; ) {
        grew = false;
        for (const entry of boot.entries) {
          if (!entry.sure || starters.has(entry.to) || !(entry.from === undefined || starters.has(entry.from))) continue;
          starters.add(entry.to);
          for (const declaration of declared(entry.to)) sure.add(declaration);
          grew = true;
        }
      }
      return sure;
    },
    wordingOf: (name, declaration) => {
      const target = own(declaration);
      const naming = namedBy.get(target)?.find((each) => !started.has(each.target));
      if (naming) return { target: naming.label };
      return (byName.get(name) ?? []).some((id) => id !== target) ? { another: true } : {};
    },
    duplicates: boot.duplicates.map((d) => d.render(undefined)),
  };
}

export { graphDeclarationOf };

/** Each re-exported copy's node id, to the node of the declaration it stands for. */
function reExportOwners(graph: CallGraph): Map<string, string> {
  const byName = new Map<string, ResourceGraphNode[]>();
  for (const node of graph.nodes.values()) {
    if (node.type !== "resource" || node.scoped) continue;
    const list = byName.get(node.name);
    if (list) list.push(node);
    else byName.set(node.name, [node]);
  }
  const out = new Map<string, string>();
  for (const list of byName.values()) {
    for (const node of list) {
      const owner = reExportedOwner(node.manifest, list, (n) => n.manifest);
      if (owner) out.set(node.id, owner.id);
    }
  }
  return out;
}

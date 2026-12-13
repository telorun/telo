import type { GraphNode, ModuleGraph } from "@telorun/analyzer";
import type { RefWrite } from "../ref-write";
import { hostOf, hostPath } from "./ownership";

/**
 * The writes that delete these edges: each one empties the slot it came from,
 * since an edge is not a thing of its own but a slot holding a name.
 *
 * What emptying means follows from the slot. An array item is spliced out, so a
 * bare `targets:` entry goes; a field of an entry is cleared, so a gated entry or
 * an invoke step keeps its row, its `when:` and `inputs:`, with an empty socket.
 */
export function edgeClearWrites(
  graph: ModuleGraph,
  edgeIds: readonly string[],
  isEditableModule: (module: string) => boolean,
  /** What emptying a node's slot clears, when more than the slot itself. */
  clearedPath: (node: GraphNode, concretePath: string) => string = (_, concretePath) => concretePath,
): RefWrite[] {
  const writes: RefWrite[] = [];
  for (const id of edgeIds) {
    const edge = graph.edges.find((candidate) => candidate.id === id);
    if (!edge) continue;
    const from = graph.nodeById(edge.from);
    // A data read or a function call is not a slot — there is nothing to
    // clear, and the CEL it came from is edited where it was written.
    if (!from || edge.class === "data" || edge.call !== undefined) continue;
    if (from.module && !isEditableModule(from.module)) continue;
    // A card has no document: its slot is a path inside the box holding it.
    const { host, prefix } = hostOf(graph, from);
    writes.push({ source: { kind: host.kind, name: host.name }, concretePath: hostPath(prefix, clearedPath(from, edge.path)), target: null });
  }
  return writes;
}

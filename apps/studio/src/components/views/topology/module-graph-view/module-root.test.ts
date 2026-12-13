import type { GraphEdge, GraphNode, ModuleGraph } from "@telorun/analyzer";
import { describe, expect, it } from "vitest";
import { isRootDrawn, leavesModuleRoot, withoutModuleRoot } from "./module-root";

const node = (id: string, over: Partial<GraphNode> = {}): GraphNode =>
  ({ id, kind: "x.Kind", name: id, ownership: "named", ports: [], rows: [], rowArrays: [], ...over }) as GraphNode;

const edge = (from: string, to: string, over: Partial<GraphEdge> = {}): GraphEdge =>
  ({
    id: `${from}->${to}`,
    from,
    to,
    toName: to,
    class: "flow",
    use: ["call"],
    slot: "slot",
    path: "slot",
    ...over,
  }) as GraphEdge;

const graphOf = (root: GraphNode, nodes: GraphNode[], edges: GraphEdge[]) =>
  ({ root, nodes: [root, ...nodes], edges }) as unknown as ModuleGraph;

describe("the module root on the canvas", () => {
  const application = node("app", {
    root: true,
    ownership: "root",
    rowArrays: [{ field: "targets", kind: "target" }],
    rows: [{ id: "t0", kind: "target", path: "targets[0]", array: "targets", index: 0, depth: 0 }],
  });
  const library = node("lib", {
    root: true,
    ownership: "root",
    rowArrays: [{ field: "exports.resources", kind: "export" }],
  });
  const boot = edge("app", "server", { boot: true, slot: "targets[]", path: "targets[0]", row: "t0" });

  it("is drawn as the Targets or Exports node only where the canvas asks for it", () => {
    const app = graphOf(application, [node("server")], [boot]);
    expect(isRootDrawn(app, true)).toBe(true);
    expect(isRootDrawn(app, false)).toBe(false);
    expect(isRootDrawn(graphOf(library, [], []), true)).toBe(true);
    expect(isRootDrawn(graphOf(library, [], []), false)).toBe(false);
    expect(isRootDrawn(graphOf(node("body", { root: true }), [], []), true)).toBe(false);
    const dispatch = node("body", {
      root: true,
      rows: [
        { id: "d", kind: "reference", name: "invoke", path: "invoke", array: "invoke", index: 0, depth: 0, dispatch: { path: "invoke", refs: [] } },
      ],
    });
    expect(isRootDrawn(graphOf(dispatch, [], []), true)).toBe(true);
    expect(isRootDrawn(null, true)).toBe(false);
  });

  it("keeps the edges leaving it when drawn, and drops them and the root when not", () => {
    const graph = graphOf(application, [node("server")], [boot]);
    const ids = new Set(["app", "server"]);
    expect(leavesModuleRoot(graph, boot, true)).toBe(false);
    expect([...withoutModuleRoot(graph, ids, true)]).toEqual(["app", "server"]);
    expect(leavesModuleRoot(graph, boot, false)).toBe(true);
    expect([...withoutModuleRoot(graph, ids, false)]).toEqual(["server"]);
  });

  it("draws no edge from a slot of the root outside its list", () => {
    const sink = edge("app", "console", { boot: true, slot: "logging.sinks[]", path: "logging.sinks[0]" });
    const graph = graphOf(application, [node("server"), node("console")], [boot, sink]);
    expect(leavesModuleRoot(graph, sink, true)).toBe(true);
    expect(leavesModuleRoot(graph, boot, true)).toBe(false);
  });
});

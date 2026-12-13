import type { GraphEdge, GraphNode, ModuleGraph } from "@telorun/analyzer";
import { makeTaggedSentinel } from "@telorun/templating";
import { describe, expect, it } from "vitest";
import { writeConcretePath } from "../../../../lib/concrete-path";
import { edgeClearWrites } from "./edge-delete";

const root = { id: "app", kind: "Telo.Application", name: "app", root: true } as GraphNode;
const edge = (id: string, path: string): GraphEdge =>
  ({ id, from: "app", to: id, toName: id, class: "flow", use: ["call"], slot: "targets[]", path, boot: true }) as GraphEdge;
const edges = [edge("bare", "targets[0]"), edge("gated", "targets[1].ref"), edge("step", "targets[2].invoke")];
const graph = { root, nodes: [root], edges, nodeById: () => root } as unknown as ModuleGraph;

const ref = (name: string) => makeTaggedSentinel("ref", name);
const written = () => ({
  targets: [
    ref("bare"),
    { ref: ref("gated"), when: "ok" },
    { invoke: ref("step"), inputs: { output: "Hello" } },
  ],
});

function afterDeleting(...ids: string[]) {
  const fields: Record<string, unknown> = written();
  for (const write of edgeClearWrites(graph, ids, () => true)) {
    expect(write.target).toBeNull();
    writeConcretePath(fields, write.concretePath, null);
  }
  return fields.targets;
}

describe("deleting an edge that leaves a targets entry", () => {
  it("removes a bare entry, which is its own slot", () => {
    expect(afterDeleting("bare")).toEqual(written().targets.slice(1));
  });

  it("empties a gated entry or an invoke step and keeps its row", () => {
    expect(afterDeleting("gated", "step")).toEqual([
      ref("bare"),
      { when: "ok" },
      { inputs: { output: "Hello" } },
    ]);
  });

  it("writes nothing for an edge of a module that cannot be edited", () => {
    const foreign = { ...root, module: "Lib" } as GraphNode;
    const locked = { ...graph, nodeById: () => foreign } as unknown as ModuleGraph;
    expect(edgeClearWrites(locked, ["bare"], () => false)).toEqual([]);
  });
});

describe("deleting an edge that leaves an export entry", () => {
  const library = { id: "lib", kind: "Telo.Library", name: "lib", root: true } as GraphNode;
  const exported = (index: number, name: string): GraphEdge =>
    ({
      id: `export${index}`,
      from: "lib",
      to: name,
      toName: name,
      class: "holds",
      use: [],
      slot: "exports.resources",
      path: `exports.resources[${index}]`,
    }) as GraphEdge;
  const exportsGraph = {
    root: library,
    nodes: [library],
    edges: [exported(0, "db"), exported(1, "Store.cache")],
    nodeById: () => library,
  } as unknown as ModuleGraph;

  it("removes that name and keeps the others as plain strings", () => {
    const fields: Record<string, unknown> = { exports: { resources: ["db", "Store.cache"] } };
    for (const write of edgeClearWrites(exportsGraph, ["export0"], () => true)) {
      writeConcretePath(fields, write.concretePath, null);
    }
    expect(fields).toEqual({ exports: { resources: ["Store.cache"] } });
  });
});

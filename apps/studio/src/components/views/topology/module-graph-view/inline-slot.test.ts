import type { GraphNode, GraphPort, GraphRow, ModuleGraph } from "@telorun/analyzer";
import { describe, expect, it } from "vitest";
import { inlineSlotRefusal } from "./inline-slot";

const node = (id: string, over: Partial<GraphNode> = {}): GraphNode =>
  ({ id, kind: "Acme.Thing", name: id, ownership: "named", ports: [], rows: [], rowArrays: [], ...over }) as GraphNode;

const port = (slot: string, over: Partial<GraphPort> = {}): GraphPort => ({
  slot,
  refs: [],
  capabilities: [],
  array: false,
  class: "flow",
  slots: [{ path: slot }],
  acceptsInline: true,
  ...over,
});

function graphOf(nodes: GraphNode[], root?: GraphNode): ModuleGraph {
  return {
    ...(root ? { root } : {}),
    nodes: root ? [root, ...nodes] : nodes,
    edges: [],
    regions: [],
    kinds: [],
    nodeById: (id: string) => (root?.id === id ? root : nodes.find((n) => n.id === id)),
    edgesFrom: () => [],
    edgesTo: () => [],
  } as unknown as ModuleGraph;
}

const titled = (_node: GraphNode, field: string) => (field === "targets" ? "Boot order" : field);

describe("whether a reference may be moved into its slot", () => {
  const root = node("app", {
    kind: "Telo.Application",
    name: "Acme",
    root: true,
    ownership: "root",
    rows: [
      {
        id: "app#target:job",
        kind: "target",
        path: "targets[0]",
        array: "targets",
        index: 0,
        depth: 0,
        target: "job",
        dispatch: { path: "targets[0]", refs: ["Acme.Job"], acceptsInline: false },
      } as GraphRow,
    ],
  });

  it("refuses a slot that names a resource, by the slot's title", () => {
    expect(inlineSlotRefusal(graphOf([], root), { kind: "Telo.Application", name: "Acme" }, "targets[0]", "job", titled, "0.150.0")).toBe(
      "Boot order names a resource — a declaration cannot be written there, so 'job' stays a document of its own.",
    );
  });

  it("allows a slot that takes a declaration, inside a card too", () => {
    const holder = node("holder", { ports: [port("inner", { slots: [{ path: "inner", inline: true, targetNode: "card" }] })] });
    const card = node("card", { name: "", ownership: "inline", owner: "holder", ownerSite: "inner", ports: [port("next")] });
    expect(inlineSlotRefusal(graphOf([holder, card]), { kind: "Acme.Thing", name: "holder" }, "inner.next", "job", titled, "0.150.0")).toBeUndefined();
  });

  it("sends an older engine's module to the source view, naming its version", () => {
    const legacy: GraphPort = { ...port("next") };
    delete legacy.acceptsInline;
    const holder = node("holder", { ports: [legacy] });
    expect(inlineSlotRefusal(graphOf([holder]), { kind: "Acme.Thing", name: "holder" }, "next", "job", titled, "0.140.0")).toBe(
      "Telo 0.140.0 does not say which slots take a declaration — edit this module in the source view.",
    );
  });
});

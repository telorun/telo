// Every declaration written inline in a real sample application, and in each
// template body its closure declares, is drawn only as a card in the slot
// holding it — never as a box of its own.
import type { GraphNode, ModuleGraph } from "@telorun/analyzer";
import { readdirSync, statSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { moduleGraphFromData } from "../../../../language/module-graph-from-data";
import { engineModel } from "./__tests__/todo-starter";
import { slotCanvas, type SlotLayout } from "./box-geometry";
import { layoutWithElk } from "./elk-layout";
import { dockOf, drawsSlots, ownershipIndex } from "./ownership";

// Vitest runs from `apps/studio`.
const REPO = resolve(process.cwd(), "../..");

/** Each application and library manifest of the starters, examples and blueprints. */
function sampleManifests(): string[] {
  const out: string[] = [];
  const walk = (dir: string): void => {
    for (const entry of readdirSync(`${REPO}/${dir}`)) {
      if (entry.startsWith(".") || entry === "node_modules" || entry === "tests" || entry === "__fixtures__") continue;
      const path = `${dir}/${entry}`;
      if (statSync(`${REPO}/${path}`).isDirectory()) walk(path);
      else if (entry === "telo.yaml") out.push(path);
    }
  };
  for (const dir of ["starters/apps", "examples", "blueprints"]) walk(dir);
  return out.sort();
}

type Placement = "card" | "held" | "module bar" | "box" | "both" | "neither";

/** Where the canvas puts each inline declaration, every slot and card open. */
async function inlinePlacements(graph: ModuleGraph) {
  const slotMode = drawsSlots(graph);
  const slots = slotMode
    ? slotCanvas({ graph, isOpen: () => true, isSlotOpen: () => true })
    : undefined;
  const layout = await layoutWithElk({
    graph,
    isOpen: () => true,
    ownedBy: ownershipIndex(graph, slotMode),
    drawn: [],
    sourcePathOf: () => undefined,
    ...(slots ? { slots } : {}),
  });
  const boxes = new Set(layout.placed.map((placed) => placed.node.id));
  /** Each drawn card, by the node whose slot holds it. */
  const cardHolder = new Map<string, string>();
  /** Cards the line cap held back ("+N more"). */
  const cut = new Set<string>();
  const walk = (holder: SlotLayout): void => {
    for (const card of holder.cards) {
      cardHolder.set(card.node.id, holder.node.id);
      walk(card.layout);
    }
    for (const held of holder.cut.cards) cut.add(held);
  };
  for (const placed of slots ? slots.index.values() : []) if (!placed.layout.card) walk(placed.layout);
  /** Inside a card the cap held back. */
  const heldBack = (node: GraphNode): boolean => {
    for (let at: GraphNode | undefined = node; at; at = dockOf(graph, at)?.owner) if (cut.has(at.id)) return true;
    return false;
  };
  return graph.nodes
    .filter((node): node is GraphNode & { owner: string } => node.ownership === "inline" && !!node.owner)
    .map((node) => {
      const box = boxes.has(node.id);
      const card = cardHolder.get(node.id) === node.owner;
      // The module root draws its list alone; its other slots are the module bar's.
      const dock = dockOf(graph, node);
      const placement: Placement =
        box && card
          ? "both"
          : box
            ? "box"
            : card
              ? "card"
              : heldBack(node)
                ? "held"
                : dock?.owner.root && !dock.row
                  ? "module bar"
                  : "neither";
      const owner = graph.nodeById(node.owner);
      return {
        kind: node.kind,
        holder: owner ? `${owner.kind} '${owner.name}'` : node.owner,
        site: node.ownerSite,
        placement,
      };
    });
}

describe("inline declarations on the sample applications' canvases", () => {
  it(
    "are drawn only as cards in the slots holding them",
    async () => {
      const offenders: string[] = [];
      const seenTemplates = new Set<string>();
      let inline = 0;
      const census = async (where: string, graph: ModuleGraph) => {
        for (const each of await inlinePlacements(graph)) {
          inline++;
          if (each.placement === "box" || each.placement === "both" || each.placement === "neither") {
            offenders.push(`${where}: ${each.kind} in ${each.holder} at ${each.site}: ${each.placement}`);
          }
        }
      };
      for (const manifest of sampleManifests()) {
        const { model } = await engineModel(undefined, `/repo/${manifest}`);
        if (!model.moduleGraph) continue;
        await census(manifest, moduleGraphFromData(model.moduleGraph));
        for (const [kindId, template] of Object.entries(model.templates)) {
          if (seenTemplates.has(kindId)) continue;
          seenTemplates.add(kindId);
          await census(`${manifest} template ${kindId}`, moduleGraphFromData(template.graph));
        }
      }
      expect(offenders).toEqual([]);
      expect(inline).toBeGreaterThan(0);
    },
    600_000,
  );
});

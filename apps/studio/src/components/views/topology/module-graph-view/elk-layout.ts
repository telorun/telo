import type { GraphEdge, GraphNode, ModuleGraph } from "@telorun/analyzer";
import ELK, { type ELK as Elk, type ElkExtendedEdge, type ElkNode } from "elkjs/lib/elk-api.js";
import ElkWorker from "elkjs/lib/elk-worker.min.js?worker";
import { assignRanks, detachedBoxes, topLevelNodes } from "./placement";
import {
  contentHeight,
  handleOffsets,
  MIRROR_HEIGHT,
  MIRROR_WIDTH,
  NEST_DEPTH_LIMIT,
  NEST_PAD,
  NODE_WIDTH,
  type IsOpen,
  type SlotCanvas,
  type SlotLayout,
} from "./box-geometry";

/**
 * Layout and edge routing, by ELK.
 *
 * The hand-rolled version placed boxes in columns and let the renderer draw
 * straight-ish edges between them, which failed in the two ways a picture of a
 * real application fails: an edge leaving a step ROW pointed at a box whose
 * vertical position had nothing to do with that row, and every edge crossed
 * whatever boxes lay between its ends. Both are the same missing thing — nobody
 * was solving for position and route together.
 *
 * ELK is given what it needs to solve it: **fixed ports** at the exact y each
 * handle is rendered at (so a step's edge leaves its own row and the target is
 * placed to suit), **hierarchy** for `with:` scope members (a card drawn in a
 * slot is part of its box's own leaf, see `slotLayout`), and **orthogonal
 * routing** (so an edge goes around a box instead of through it).
 *
 * What stays ours is the MEANING: which nodes exist, which edges are drawn, and
 * how far along the flow each one sits. ELK decides geometry and nothing else.
 */

/**
 * The solver, on a worker of its own wherever the page can start one, so no
 * layout runs on the main thread: the package's own worker build, the same
 * solver the in-process bundle runs, so the layout is the same. Started once,
 * on the first layout; without workers (a test's DOM) it runs in process.
 */
let solver: Promise<(graph: ElkNode) => Promise<ElkNode>> | null = null;

function solverOf(): Promise<(graph: ElkNode) => Promise<ElkNode>> {
  solver ??=
    typeof Worker === "function"
      ? Promise.resolve(onWorker())
      : import("elkjs/lib/elk.bundled.js").then(({ default: InProcess }) => {
          const elk: Elk = new InProcess();
          return (graph: ElkNode) => elk.layout(graph);
        });
  return solver;
}

/** A layout on the worker fails when the worker does — the solver answers
 *  nothing then, so every layout races the worker's failure. */
function onWorker(): (graph: ElkNode) => Promise<ElkNode> {
  let fail: (error: Error) => void = () => undefined;
  const failed = new Promise<never>((_, reject) => (fail = reject));
  // Reported by every layout raced against it, not by itself.
  failed.catch(() => undefined);
  const elk = new ELK({
    workerFactory: () => {
      const worker = new ElkWorker();
      worker.addEventListener("error", (event) =>
        fail(new Error(`The layout worker failed: ${event.message || "it could not be started"}`)),
      );
      return worker;
    },
  });
  return (graph) => Promise.race([elk.layout(graph), failed]);
}

const LAYOUT_OPTIONS: Record<string, string> = {
  "elk.algorithm": "layered",
  // Work reads left to right, which is the order the manifest reads in.
  "elk.direction": "RIGHT",
  // Route around boxes rather than through them — the whole reason for ELK.
  "elk.edgeRouting": "ORTHOGONAL",
  "elk.layered.spacing.nodeNodeBetweenLayers": "80",
  "elk.spacing.nodeNode": "28",
  "elk.spacing.edgeNode": "16",
  "elk.spacing.edgeEdge": "12",
  "elk.layered.spacing.edgeNodeBetweenLayers": "24",
  // Crossing minimisation is what pulls a target level with the row that feeds
  // it, once the ports below say where that row is.
  "elk.layered.crossingMinimization.strategy": "LAYER_SWEEP",
  "elk.layered.nodePlacement.strategy": "NETWORK_SIMPLEX",
  // Deterministic: the same manifest lays out the same way every time, which is
  // what makes "an unrelated edit moves nothing" true.
  "elk.randomSeed": "1",
  "elk.partitioning.activate": "true",
  // One component, so the partitions above apply to EVERY box. Separated
  // components are packed after layout with no regard for a partition, which
  // put a connection held only through collapsed chips — so with no drawn edge
  // at all — in the leftmost column, ahead of the application that boots the
  // work standing on it.
  "elk.separateConnectedComponents": "false",
};

/**
 * A column is HOP DISTANCE from the way in, and it is pinned rather than hoped
 * for.
 *
 * ELK's default layering minimises total edge length, which is a different
 * question from "how far along the flow is this": on the agent starter it put
 * a boot target three columns out from the application that boots it, and a
 * console handler three columns past the sequence that calls it — both one hop
 * away, both drawn as though they were deep in the chain. The ranks were
 * already computed and never handed over.
 *
 * Partitions are ordinal layer constraints — a node in partition `i` is placed
 * before every node in partition `i + 1` — so a node's partition IS its rank.
 */
function partitionsFor(
  graph: ModuleGraph,
  drawn: readonly GraphEdge[],
  extra: readonly GraphNode[],
  links: readonly (readonly [string, string])[],
  rootId: string | undefined,
): { partitions: Map<string, number>; detached: Set<string> } {
  const ranks = assignRanks(graph, drawn, true);
  const out = new Map<string, number>();
  for (const node of graph.nodes) out.set(node.id, ranks.get(node.id) ?? 0);
  // A mirror has no hop distance of its own — it is not a place work reaches,
  // it is a restatement of one. Its column is one past whoever calls it, which
  // is what puts it beside that row instead of in the target's own column.
  const callerOf = new Map<string, string>();
  for (const edge of drawn) if (edge.to) callerOf.set(edge.to, edge.from);
  for (const node of extra) {
    out.set(node.id, (out.get(callerOf.get(node.id) ?? "") ?? 0) + 1);
  }
  // What no drawn edge connects to the root goes right of everything attached,
  // its own columns counted from there, so each group is one step from the
  // divider and not scattered among the boxes it has nothing to do with.
  const ids = [...topLevelNodes(graph).map((n) => n.id), ...extra.map((n) => n.id)];
  const detached = rootId ? detachedBoxes(ids, drawn, links, rootId) : new Set<string>();
  if (detached.size > 0) {
    let attachedMax = -1;
    for (const id of ids) if (!detached.has(id)) attachedMax = Math.max(attachedMax, out.get(id) ?? 0);
    for (const id of detached) out.set(id, attachedMax + 1 + (out.get(id) ?? 0));
  }
  return { partitions: out, detached };
}

export interface PlacedNode {
  node: GraphNode;
  /** Relative to the parent box for a nested node, absolute otherwise — which is
   *  what xyflow's `parentId` expects. */
  x: number;
  y: number;
  /** Absolute on the canvas, whatever the nesting. What a caller comparing two
   *  layouts needs: a nested box can keep its relative position while its owner
   *  moves, so the relative one says nothing about whether it moved on screen. */
  absoluteX: number;
  absoluteY: number;
  width: number;
  height: number;
  parent?: string;
  depth: number;
}

export interface ModuleGraphLayout {
  placed: PlacedNode[];
  byId: ReadonlyMap<string, PlacedNode>;
  ownedBy: ReadonlyMap<string, GraphNode[]>;
  /** Absolute canvas points an edge is routed through, by edge id. */
  routes: ReadonlyMap<string, { x: number; y: number }[]>;
  width: number;
  height: number;
  /** The top-level boxes nothing connects to the module root: laid out right of
   *  the rest, with a divider between. Empty when no root is drawn. */
  detached?: ReadonlySet<string>;
  /** The slot layouts this layout was solved over — what the renderer draws. */
  slots?: SlotCanvas;
}

/** The handle an edge leaves from, as the renderer spells it — or undefined when
 *  it docks on the box itself. Mirrors `sourceHandleOf` in the view; passed in
 *  so the layout and the renderer cannot disagree about which port to solve for. */
export type SourcePathOf = (edge: GraphEdge) => string | undefined;

export interface ElkLayoutInput {
  graph: ModuleGraph;
  isOpen: IsOpen;
  ownedBy: ReadonlyMap<string, GraphNode[]>;
  /** Node ids to lay out. A box put away by a collapsed branch is not placed at
   *  all — leaving it in and hiding it afterwards would have the solver reserve
   *  space for something nobody sees. */
  visible?: ReadonlySet<string>;
  /** Edges the view actually draws — routing anything else would spend the
   *  solver's effort on lines nobody sees. */
  drawn: readonly GraphEdge[];
  /** Boxes to place that are not in the graph — the mirrors standing in for a
   *  shared resource at each call site past the first. Laid out like any other
   *  node so the SOLVER puts each one beside the row that reaches it; placing
   *  them by hand would be a second layout mechanism running against ELK's. */
  extra?: readonly GraphNode[];
  sourcePathOf: SourcePathOf;
  /** The drawn module root, where there is one: what a box must connect to, by
   *  some drawn edge, to count as attached. */
  rootId?: string;
  /** A canvas drawn with slots: each box is one leaf sized by its slot layout,
   *  with every socket — its cards' included — a port of that box. */
  slots?: SlotCanvas;
}

/**
 * Where the divider between the attached boxes and the detached ones is drawn:
 * midway through the gap, as tall as the boxes plus a margin. Read from the
 * placed boxes, so an edit drawn over the solved layout moves it with them.
 */
export function detachedDivider(
  layout: ModuleGraphLayout,
): { x: number; y: number; height: number } | null {
  const detached = layout.detached;
  if (!detached || detached.size === 0) return null;
  let attachedRight = -Infinity;
  let detachedLeft = Infinity;
  let top = Infinity;
  let bottom = -Infinity;
  for (const p of layout.placed) {
    if (p.depth !== 0) continue;
    top = Math.min(top, p.absoluteY);
    bottom = Math.max(bottom, p.absoluteY + p.height);
    if (detached.has(p.node.id)) detachedLeft = Math.min(detachedLeft, p.absoluteX);
    else attachedRight = Math.max(attachedRight, p.absoluteX + p.width);
  }
  if (!Number.isFinite(attachedRight) || !Number.isFinite(detachedLeft)) return null;
  return {
    x: (attachedRight + detachedLeft) / 2,
    y: top - DIVIDER_MARGIN,
    height: bottom - top + 2 * DIVIDER_MARGIN,
  };
}

const DIVIDER_MARGIN = 40;

/**
 * A port is a 1px box, and ELK anchors an edge at its CENTRE — so the box is
 * placed half a pixel above the handle it stands for, or every route starts one
 * pixel below the row it left. Small, and exactly the kind of drift that makes a
 * picture look hand-drawn.
 */
const PORT_SIZE = 1;
const portY = (centre: number): number => centre - PORT_SIZE / 2;

/** Port id for a handle, and for a box's own incoming socket. */
const portId = (nodeId: string, path: string): string => `${nodeId}::out::${path}`;
const targetPortId = (nodeId: string, edgeId: string): string => `${nodeId}::in::${edgeId}`;

/** How far, along a box's left edge, the incoming sockets of one box spread:
 *  every edge into it gets a port of its own so the router gives each a track
 *  of its own, spread around the handle drawn there. */
const SOCKET_SPREAD = 24;
const SOCKET_STEP = 8;

export async function layoutWithElk(input: ElkLayoutInput): Promise<ModuleGraphLayout> {
  const { graph, isOpen, ownedBy, sourcePathOf, visible, extra, slots } = input;
  const boxOf = (id: string): string => (slots ? slots.boxOf(id) : id);
  // On a slot canvas an edge leaving a card leaves the box holding it.
  const drawn = slots ? input.drawn.map((edge) => ({ ...edge, from: boxOf(edge.from) })) : input.drawn;
  const extraById = new Map((extra ?? []).map((node) => [node.id, node] as const));
  const shown = (id: string): boolean => !visible || visible.has(id);
  // A box and what it owns are one box here; a mirror joins only its caller, through the edge re-pointed at it.
  const links: [string, string][] = [];
  for (const [owner, owned] of ownedBy) for (const child of owned) links.push([owner, child.id]);
  const { partitions, detached } = partitionsFor(graph, drawn, extra ?? [], links, input.rootId);

  // Ports must exist on the node before the edge referencing them, and only for
  // handles an edge actually uses: a port ELK is told about but nothing enters
  // still reserves space on the border.
  const usedPorts = new Map<string, Set<string>>();
  for (const edge of input.drawn) {
    if (slots) continue;
    const path = sourcePathOf(edge);
    if (!path) continue;
    const set = usedPorts.get(edge.from) ?? new Set<string>();
    set.add(path);
    usedPorts.set(edge.from, set);
  }
  /** Where each edge leaves on a slot canvas, read once its box is laid out. */
  const sockets = new Map<string, { key: string; y: number } | undefined>();
  const slotEdgesByBox = new Map<string, GraphEdge[]>();
  for (const edge of slots ? input.drawn : []) {
    const box = boxOf(edge.from);
    slotEdgesByBox.set(box, [...(slotEdgesByBox.get(box) ?? []), edge]);
  }

  // Every box a layout is given, the nesting limit applied as `buildNode` applies it.
  const known = new Set<string>();
  // Sockets are read while ranking, so each box is laid out first (once: `buildNode` reuses it).
  const laidOf = new Map<string, SlotLayout>();
  const layoutOf = (n: GraphNode, depth: number): SlotLayout | undefined => {
    if (!slots || extraById.has(n.id)) return undefined;
    let laid = laidOf.get(n.id);
    if (!laid) {
      laid = slots.layout(n, NODE_WIDTH - depth * 2 * NEST_PAD);
      laidOf.set(n.id, laid);
    }
    return laid;
  };
  const note = (n: GraphNode, depth: number): void => {
    known.add(n.id);
    layoutOf(n, depth);
    if (depth >= NEST_DEPTH_LIMIT) return;
    for (const child of ownedBy.get(n.id) ?? []) if (shown(child.id)) note(child, depth + 1);
  };
  for (const n of [...topLevelNodes(graph).filter((n) => shown(n.id)), ...(extra ?? [])]) note(n, 0);

  const laidOut = input.drawn.filter((e) => e.to && known.has(boxOf(e.from)) && known.has(e.to));

  /** Where an edge leaves its box: the y of its own socket. */
  const leavesAt = (edge: GraphEdge): number => {
    if (slots) return slots.socket(edge)?.y ?? 0;
    const path = sourcePathOf(edge);
    const source = graph.nodeById(edge.from);
    return path && source ? (handleOffsets(source, isOpen).get(path) ?? 0) : 0;
  };

  /** The edges ending at each box. Their ports are fixed, so their order is the
   *  order ELK must give the boxes they come from: it is taken from where the
   *  edges come from — a depth-first walk from the root over each box's
   *  outgoing edges by row — never from the order they were declared in. */
  const rankOf = new Map<string, number>();
  {
    const out = new Map<string, { to: string; y: number; at: number }[]>();
    const hasIncoming = new Set<string>();
    laidOut.forEach((edge, at) => {
      const from = boxOf(edge.from);
      out.set(from, [...(out.get(from) ?? []), { to: edge.to!, y: leavesAt(edge), at }]);
      hasIncoming.add(edge.to!);
    });
    const visit = (id: string): void => {
      if (rankOf.has(id)) return;
      rankOf.set(id, rankOf.size);
      for (const next of [...(out.get(id) ?? [])].sort((a, b) => a.y - b.y || a.at - b.at)) visit(next.to);
    };
    if (input.rootId && known.has(input.rootId)) visit(input.rootId);
    for (const id of known) if (!hasIncoming.has(id)) visit(id);
    for (const id of known) visit(id);
  }
  const incoming = new Map<string, string[]>();
  {
    const byBox = new Map<string, { id: string; rank: number; y: number; at: number }[]>();
    laidOut.forEach((edge, at) => {
      const rank = rankOf.get(boxOf(edge.from)) ?? 0;
      byBox.set(edge.to!, [...(byBox.get(edge.to!) ?? []), { id: edge.id, rank, y: leavesAt(edge), at }]);
    });
    for (const [id, entries] of byBox) {
      incoming.set(id, entries.sort((a, b) => a.rank - b.rank || a.y - b.y || a.at - b.at).map((e) => e.id));
    }
  }

  const buildNode = (node: GraphNode, depth: number): ElkNode => {
    const mirror = extraById.has(node.id);
    const base = NODE_WIDTH - depth * 2 * NEST_PAD;
    const laid = layoutOf(node, depth);
    const width = mirror ? MIRROR_WIDTH : (laid?.width ?? base);
    const own = mirror ? MIRROR_HEIGHT : (laid?.height ?? contentHeight(node, isOpen));
    const children =
      depth < NEST_DEPTH_LIMIT
        ? (ownedBy.get(node.id) ?? []).filter((c) => shown(c.id)).map((c) => buildNode(c, depth + 1))
        : [];
    const offsets = laid ? new Map<string, number>() : handleOffsets(node, isOpen);
    const slotPorts = new Map<string, number>();
    for (const edge of laid ? (slotEdgesByBox.get(node.id) ?? []) : []) {
      const socket = slots!.socket(edge);
      const key = socket ? `${socket.node}\0${socket.handle}` : undefined;
      sockets.set(edge.id, key && socket ? { key, y: socket.y } : undefined);
      if (key && socket) slotPorts.set(key, socket.y);
    }

    const ports = [
      // The incoming sockets, on the box's left edge around its middle — the
      // renderer puts the target handle there — one per edge, a few pixels apart.
      ...(incoming.get(node.id) ?? []).map((edgeId, i, all) => {
        const step = all.length > 1 ? Math.min(SOCKET_STEP, SOCKET_SPREAD / (all.length - 1)) : 0;
        return {
          id: targetPortId(node.id, edgeId),
          width: PORT_SIZE,
          height: PORT_SIZE,
          x: 0,
          y: portY(own / 2 + (i - (all.length - 1) / 2) * step),
          layoutOptions: { "elk.port.side": "WEST" },
        };
      }),
      ...[...(usedPorts.get(node.id) ?? [])].map((path) => ({
        id: portId(node.id, path),
        width: PORT_SIZE,
        height: PORT_SIZE,
        x: width,
        // A handle the box no longer renders (a closed box's row) has no offset;
        // its edge docks on the box, so the port sits at the middle.
        y: portY(offsets.get(path) ?? own / 2),
        layoutOptions: { "elk.port.side": "EAST" },
      })),
      ...[...slotPorts].map(([key, y]) => ({
        id: portId(node.id, key),
        width: PORT_SIZE,
        height: PORT_SIZE,
        x: width,
        y: portY(y),
        layoutOptions: { "elk.port.side": "EAST" },
      })),
    ];

    const elkNode: ElkNode = {
      id: node.id,
      width,
      // A box with children is sized by ELK around them; one without is exactly
      // its content.
      ...(children.length > 0 ? {} : { height: own }),
      ports,
      layoutOptions: {
        "elk.portConstraints": "FIXED_POS",
        ...(children.length > 0
          ? {
              "elk.algorithm": "layered",
              "elk.direction": "RIGHT",
              "elk.padding": `[top=${own},left=${NEST_PAD},bottom=${NEST_PAD},right=${NEST_PAD}]`,
              "elk.spacing.nodeNode": String(NEST_PAD),
            }
          : {}),
        ...(depth === 0
          ? { "elk.partitioning.partition": String(partitions.get(node.id) ?? 0) }
          : {}),
      },
      ...(children.length > 0 ? { children } : {}),
    };
    return elkNode;
  };

  const roots = [...topLevelNodes(graph).filter((n) => shown(n.id)), ...(extra ?? [])].map((n) =>
    buildNode(n, 0),
  );
  const edges: ElkExtendedEdge[] = laidOut
    .map((e) => {
      if (slots) {
        const socket = sockets.get(e.id);
        const box = boxOf(e.from);
        return { id: e.id, sources: [socket ? portId(box, socket.key) : box], targets: [targetPortId(e.to!, e.id)] };
      }
      const path = sourcePathOf(e);
      return {
        id: e.id,
        sources: [path ? portId(e.from, path) : e.from],
        targets: [targetPortId(e.to!, e.id)],
      };
    });

  const layout = await solverOf();
  const result: ElkNode = await layout({
    id: "root",
    layoutOptions: LAYOUT_OPTIONS,
    children: roots,
    // Declared at the root so a route between a nested box and a top-level one
    // is solved in one coordinate system, which is also the one the canvas draws
    // in.
    edges,
  });

  const placed: PlacedNode[] = [];
  const absolute = new Map<string, { x: number; y: number }>();
  const walk = (n: ElkNode, parent: GraphNode | undefined, depth: number, originX: number, originY: number): void => {
    const node =
      graph.nodeById(n.id) ??
      extraById.get(n.id) ??
      (ownedBy.get(parent?.id ?? "") ?? []).find((c) => c.id === n.id);
    if (!node) return;
    const x = n.x ?? 0;
    const y = n.y ?? 0;
    absolute.set(n.id, { x: originX + x, y: originY + y });
    placed.push({
      node,
      x,
      y,
      absoluteX: originX + x,
      absoluteY: originY + y,
      width: n.width ?? NODE_WIDTH,
      height: n.height ?? (extraById.has(n.id) ? MIRROR_HEIGHT : (slots?.index.get(n.id)?.layout.height ?? contentHeight(node, isOpen))),
      depth,
      ...(parent ? { parent: parent.id } : {}),
    });
    for (const child of n.children ?? []) walk(child, node, depth + 1, originX + x, originY + y);
  };
  for (const r of result.children ?? []) walk(r, undefined, 0, 0, 0);

  const routes = new Map<string, { x: number; y: number }[]>();
  for (const edge of result.edges ?? []) {
    const section = (edge as ElkExtendedEdge).sections?.[0];
    if (!section) continue;
    routes.set(edge.id, [
      section.startPoint,
      ...(section.bendPoints ?? []),
      section.endPoint,
    ]);
  }

  return {
    placed,
    byId: new Map(placed.map((p) => [p.node.id, p] as const)),
    ownedBy,
    routes,
    width: result.width ?? 0,
    height: result.height ?? 0,
    ...(detached.size > 0 ? { detached } : {}),
    ...(slots ? { slots } : {}),
  };
}

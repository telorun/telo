import type { GraphEdge, GraphNode, GraphRow, ModuleGraph } from "@telorun/analyzer";
import { NEST_PAD, NODE_WIDTH, type SlotCanvas } from "./box-geometry";
import type { ModuleGraphLayout, PlacedNode } from "./elk-layout";

/**
 * An entry moved within its list, or taken out of it, drawn before the engine's
 * next model says so.
 *
 * A reorder or a removal is written at once, and the engine answers with a
 * model some seconds later; drawn from the model alone the canvas keeps the old
 * list in between, and a reader who acts again writes against paths that no
 * longer name what they did. So the canvas draws the model with every edit it
 * has written since — rows, slots, edges and the sites of the cards they hold,
 * re-addressed as the write re-addressed the manifest — until the next model.
 */
export type PendingEdit = PendingMove | PendingRemoval;

export interface PendingMove {
  /** The node holding the list: a box, a card or the module root. */
  holder: string;
  /** The entry's path on its holder: `steps[2]`, `steps[1].do[0]`. */
  item: string;
  toIndex: number;
}

export interface PendingRemoval {
  holder: string;
  /** The entry taken out: `targets[1]`. */
  item: string;
  removed: true;
}

const ENTRY = /^(.*)\[(\d+)\]$/;

/** `graph` with `edits` applied in order; `graph` itself when there are none. */
export function withEdits(graph: ModuleGraph, edits: readonly PendingEdit[]): ModuleGraph {
  return edits.reduce((drawn, edit) => ("removed" in edit ? withRemoval(drawn, edit) : withMove(drawn, edit)), graph);
}

function withMove(graph: ModuleGraph, move: PendingMove): ModuleGraph {
  const entry = ENTRY.exec(move.item);
  const holder = graph.nodeById(move.holder);
  if (!entry || !holder) return graph;
  const array = entry[1]!;
  const from = Number(entry[2]);
  const to = move.toIndex;
  if (from === to) return graph;
  const newIndex = (index: number): number => {
    if (index === from) return to;
    if (from < to && index > from && index <= to) return index - 1;
    if (to < from && index >= to && index < from) return index + 1;
    return index;
  };
  const { indexOf, remap } = entryAddressing(array, newIndex);

  const rows = inNewOrder(holder.rows, (row) => indexOf(row.path), newIndex).map((row) =>
    indexOf(row.path) === undefined ? row : readdressedRow(row, array, newIndex, remap),
  );
  const ports = holder.ports.map((port) => ({
    ...port,
    slots: inNewOrder(port.slots, (slot) => indexOf(slot.path), newIndex).map((slot) => ({
      ...slot,
      path: remap(slot.path),
    })),
  }));
  const moved: GraphNode = { ...holder, rows, ports };

  const node = (n: GraphNode): GraphNode =>
    n.id === holder.id
      ? moved
      : n.owner === holder.id && n.ownerSite !== undefined && indexOf(n.ownerSite) !== undefined
        ? { ...n, ownerSite: remap(n.ownerSite) }
        : n;
  const edges = graph.edges.map((edge): GraphEdge =>
    edge.from === holder.id && indexOf(edge.path) !== undefined ? { ...edge, path: remap(edge.path) } : edge,
  );
  return graphOf(graph, graph.root ? node(graph.root) : undefined, graph.nodes.map(node), edges);
}

/**
 * The entry taken out with everything inside it — its rows, the slots written
 * in it, the cards it holds at any depth and every edge leaving or reaching
 * them — and each later entry of its list one place up, its add site included.
 */
function withRemoval(graph: ModuleGraph, removal: PendingRemoval): ModuleGraph {
  const entry = ENTRY.exec(removal.item);
  const holder = graph.nodeById(removal.holder);
  if (!entry || !holder) return graph;
  const array = entry[1]!;
  const from = Number(entry[2]);
  const newIndex = (index: number): number => (index > from ? index - 1 : index);
  const { indexOf, remap } = entryAddressing(array, newIndex);
  const inEntry = (path: string | undefined): boolean => indexOf(path) === from;

  const gone = new Set<string>();
  for (const n of graph.nodes) if (n.owner === holder.id && inEntry(n.ownerSite)) gone.add(n.id);
  for (let grew = true; grew; ) {
    grew = false;
    for (const n of graph.nodes) {
      if (n.owner !== undefined && gone.has(n.owner) && !gone.has(n.id)) {
        gone.add(n.id);
        grew = true;
      }
    }
  }

  const rows = holder.rows
    .filter((row) => !inEntry(row.path))
    .map((row) => (indexOf(row.path) === undefined ? row : readdressedRow(row, array, newIndex, remap)));
  const ports = holder.ports.map((port) => ({
    ...port,
    slots: port.slots.filter((slot) => !inEntry(slot.path)).map((slot) => ({ ...slot, path: remap(slot.path) })),
    ...(port.addPath !== undefined ? { addPath: remap(port.addPath) } : {}),
    ...(port.addMembers ? { addMembers: port.addMembers.map((m) => ({ ...m, path: remap(m.path) })) } : {}),
    ...(port.addAlternatives
      ? {
          addAlternatives: port.addAlternatives.map((alt) => ({
            ...alt,
            path: remap(alt.path),
            ...(alt.members ? { members: alt.members.map((m) => ({ ...m, path: remap(m.path) })) } : {}),
          })),
        }
      : {}),
  }));
  const shrunk: GraphNode = { ...holder, rows, ports };

  const node = (n: GraphNode): GraphNode =>
    n.id === holder.id
      ? shrunk
      : n.owner === holder.id && n.ownerSite !== undefined && indexOf(n.ownerSite) !== undefined
        ? { ...n, ownerSite: remap(n.ownerSite) }
        : n;
  const edges = graph.edges
    .filter(
      (edge) =>
        !gone.has(edge.from) &&
        !(edge.to !== undefined && gone.has(edge.to)) &&
        !(edge.from === holder.id && inEntry(edge.path)),
    )
    .map((edge): GraphEdge =>
      edge.from === holder.id && indexOf(edge.path) !== undefined ? { ...edge, path: remap(edge.path) } : edge,
    );
  const regions = graph.regions
    .filter((region) => !gone.has(region.owner))
    .map((region) =>
      region.members.some((id) => gone.has(id)) ? { ...region, members: region.members.filter((id) => !gone.has(id)) } : region,
    )
    .filter((region) => region.members.length > 0);
  return graphOf(
    { ...graph, regions },
    graph.root ? node(graph.root) : undefined,
    graph.nodes.filter((n) => !gone.has(n.id)).map(node),
    edges,
  );
}

/** How the paths of one list's entries are read and re-addressed. */
function entryAddressing(array: string, newIndex: (index: number) => number) {
  const under = new RegExp(`^${escape(array)}\\[(\\d+)\\](?=$|[.[])`);
  /** The old index of the entry `path` lies in, when it lies in one. */
  const indexOf = (path: string | undefined): number | undefined => {
    const match = path === undefined ? null : under.exec(path);
    return match ? Number(match[1]) : undefined;
  };
  const remap = <T extends string | undefined>(path: T): T =>
    (path === undefined ? path : path.replace(under, (_, index: string) => `${array}[${newIndex(Number(index))}]`)) as T;
  return { indexOf, remap };
}

/** A row of the edited list, every path in it re-addressed. */
function readdressedRow(
  row: GraphRow,
  array: string,
  newIndex: (index: number) => number,
  remap: <T extends string | undefined>(path: T) => T,
): GraphRow {
  return {
    ...row,
    path: remap(row.path),
    array: remap(row.array),
    ...(row.array === array ? { index: newIndex(row.index) } : {}),
    ...(row.inputs !== undefined ? { inputs: remap(row.inputs) } : {}),
    ...(row.dispatch
      ? {
          dispatch: {
            ...row.dispatch,
            path: remap(row.dispatch.path),
            ...(row.dispatch.alternatives
              ? { alternatives: row.dispatch.alternatives.map((alt) => ({ ...alt, path: remap(alt.path) })) }
              : {}),
          },
        }
      : {}),
    ...(row.branches ? { branches: row.branches.map((branch) => ({ ...branch, path: remap(branch.path) })) } : {}),
  };
}

/** A solved layout, and what it was solved over: the graph, and the engine's
 *  model with how many of the edits written over it were drawn in that graph. */
export interface SolvedLayout {
  layout: ModuleGraphLayout;
  graph: ModuleGraph;
  engine: ModuleGraph | null;
  edits: number;
}

/**
 * `layout`, solved over `before`, drawing `after` — the same graph with more
 * edits applied. An edit keeps every box where it is, so each box keeps its
 * place and draws its entries as `after` holds them, laid out over `after`'s
 * slot canvas here — a canvas is drawn only from the boxes laid out on it, and
 * the next solve lays them out only after this render — and sized by that
 * layout unless the solver sized it around nested boxes; a box `after` no
 * longer holds is not drawn, and an edge whose site moved or went loses its
 * route until the next solve.
 */
export function layoutWithEdits(
  layout: ModuleGraphLayout,
  before: ModuleGraph,
  after: ModuleGraph,
  slots: SlotCanvas | undefined,
): ModuleGraphLayout {
  const canvas = layout.slots ? slots : undefined;
  const holders = new Set(layout.placed.flatMap((at) => (at.parent ? [at.parent] : [])));
  const placed = layout.placed.flatMap((at): PlacedNode[] => {
    const node = after.nodeById(at.node.id);
    // A box placed beside the graph (a mirror) is in neither model.
    if (!node) return before.nodeById(at.node.id) ? [] : [at];
    const laid = canvas?.layout(node, NODE_WIDTH - at.depth * 2 * NEST_PAD);
    return [laid && !holders.has(node.id) ? { ...at, node, width: laid.width, height: laid.height } : { ...at, node }];
  });
  const pathBefore = new Map(before.edges.map((edge) => [edge.id, edge.path] as const));
  const pathAfter = new Map(after.edges.map((edge) => [edge.id, edge.path] as const));
  return {
    ...layout,
    placed,
    byId: new Map(placed.map((at) => [at.node.id, at] as const)),
    routes: new Map([...layout.routes].filter(([id]) => pathBefore.get(id) === pathAfter.get(id))),
    ...(canvas ? { slots: canvas } : {}),
  };
}

/** `items` with the entries of the moved list in their new order, each with
 *  what lies inside it; everything else keeps its place. */
function inNewOrder<T>(
  items: readonly T[],
  indexOf: (item: T) => number | undefined,
  newIndex: (index: number) => number,
): T[] {
  const positions: number[] = [];
  const blocks = new Map<number, T[]>();
  items.forEach((item, position) => {
    const index = indexOf(item);
    if (index === undefined) return;
    positions.push(position);
    blocks.set(index, [...(blocks.get(index) ?? []), item]);
  });
  const reordered = [...blocks.entries()].sort(([a], [b]) => newIndex(a) - newIndex(b)).flatMap(([, block]) => block);
  const out = [...items];
  positions.forEach((position, i) => (out[position] = reordered[i]!));
  return out;
}

function graphOf(graph: ModuleGraph, root: GraphNode | undefined, nodes: GraphNode[], edges: GraphEdge[]): ModuleGraph {
  const byId = new Map(nodes.map((n) => [n.id, n] as const));
  if (root) byId.set(root.id, root);
  const from = new Map<string, GraphEdge[]>();
  const into = new Map<string, GraphEdge[]>();
  for (const edge of edges) {
    from.set(edge.from, [...(from.get(edge.from) ?? []), edge]);
    if (edge.to) into.set(edge.to, [...(into.get(edge.to) ?? []), edge]);
  }
  return {
    ...graph,
    ...(root ? { root } : {}),
    nodes,
    edges,
    nodeById: (id) => byId.get(id),
    edgesFrom: (id) => from.get(id) ?? [],
    edgesTo: (id) => into.get(id) ?? [],
  };
}

const escape = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

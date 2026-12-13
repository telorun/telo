import type { Edge, Node as FlowNode } from "@xyflow/react";

/**
 * The flow nodes and edges handed to React Flow, kept the same objects for as
 * long as what they draw is the same.
 *
 * The canvas rebuilds every node's data on any change — new closures, new
 * arrays — and React Flow re-renders a node whose object is new. So an edit to
 * one row re-rendered every box on the canvas. Here each handler in a node's
 * data becomes a relay that calls the handler of that node's latest data, so a
 * handler rebuilt with the same meaning compares equal, and a node whose data,
 * place and size are structurally what they were keeps last render's object.
 *
 * A QUERY — a function a box calls while it renders — is not relayed: its
 * answers are what the box draws, so it is compared by identity, and the canvas
 * keeps one per node for as long as its answers stay the same.
 */
export interface StableFlow {
  nodes: Map<string, FlowNode>;
  edges: Map<string, Edge>;
  /** Each node's data as last built, the handlers its relays call. */
  latest: Map<string, Record<string, unknown>>;
  /** Each node's relays, by the path of the handler in its data. */
  relays: Map<string, Map<string, (...args: unknown[]) => unknown>>;
}

export function createStableFlow(): StableFlow {
  return { nodes: new Map(), edges: new Map(), latest: new Map(), relays: new Map() };
}

type Handler = (...args: unknown[]) => unknown;

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && Object.getPrototypeOf(value) === Object.prototype;

function relayFor(flow: StableFlow, id: string, path: string): Handler {
  let byPath = flow.relays.get(id);
  if (!byPath) flow.relays.set(id, (byPath = new Map()));
  let relay = byPath.get(path);
  if (!relay) {
    const [key, member] = path.split(".");
    relay = (...args) => {
      const data = flow.latest.get(id);
      const owner = member === undefined ? data : (data?.[key!] as Record<string, unknown> | undefined);
      return (owner?.[member ?? key!] as Handler | undefined)?.(...args);
    };
    byPath.set(path, relay);
  }
  return relay;
}

/** `data` with every handler, at its top level or one level in, replaced by its relay. */
function relayed(flow: StableFlow, id: string, data: Record<string, unknown>, queries: ReadonlySet<string>) {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(data)) {
    if (typeof value === "function") {
      out[key] = queries.has(key) ? value : relayFor(flow, id, key);
    } else if (isPlainObject(value) && Object.values(value).some((member) => typeof member === "function")) {
      out[key] = Object.fromEntries(
        Object.entries(value).map(([member, inner]) => [
          member,
          typeof inner === "function" ? relayFor(flow, id, `${key}.${member}`) : inner,
        ]),
      );
    } else {
      out[key] = value;
    }
  }
  return out;
}

/** `next`, each node the object handed over last time where nothing it draws changed. */
export function stableNodes(flow: StableFlow, next: readonly FlowNode[], queries: ReadonlySet<string>): FlowNode[] {
  const seen = new Set<string>();
  const out = next.map((node) => {
    seen.add(node.id);
    flow.latest.set(node.id, node.data);
    const previous = flow.nodes.get(node.id);
    const data = relayed(flow, node.id, node.data, queries);
    // A box only moved or resized keeps its data, which is all it draws from.
    const candidate = { ...node, data: previous && sameDrawing(previous.data, data) ? previous.data : data };
    if (previous && sameDrawing(previous, candidate)) return previous;
    flow.nodes.set(node.id, candidate);
    return candidate;
  });
  for (const id of [...flow.nodes.keys()]) {
    if (seen.has(id)) continue;
    flow.nodes.delete(id);
    flow.latest.delete(id);
    flow.relays.delete(id);
  }
  return out;
}

/** `next`, each edge the object handed over last time where nothing it draws changed. */
export function stableEdges(flow: StableFlow, next: readonly Edge[]): Edge[] {
  const seen = new Set<string>();
  const out = next.map((edge) => {
    seen.add(edge.id);
    const previous = flow.edges.get(edge.id);
    if (previous && sameDrawing(previous, edge)) return previous;
    flow.edges.set(edge.id, edge);
    return edge;
  });
  for (const id of [...flow.edges.keys()]) if (!seen.has(id)) flow.edges.delete(id);
  return out;
}

/** Structural equality over plain data, arrays, maps and sets; anything else,
 *  a function included, by identity. */
export function sameDrawing(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (!a || !b || typeof a !== "object" || typeof b !== "object") return false;
  if (Array.isArray(a)) {
    if (!Array.isArray(b) || a.length !== b.length) return false;
    return a.every((item, index) => sameDrawing(item, b[index]));
  }
  if (a instanceof Map) {
    if (!(b instanceof Map) || a.size !== b.size) return false;
    for (const [key, value] of a) if (!b.has(key) || !sameDrawing(value, b.get(key))) return false;
    return true;
  }
  if (a instanceof Set) {
    if (!(b instanceof Set) || a.size !== b.size) return false;
    for (const value of a) if (!b.has(value)) return false;
    return true;
  }
  if (!isPlainObject(a) || !isPlainObject(b)) return false;
  const keys = Object.keys(a);
  if (keys.length !== Object.keys(b).length) return false;
  return keys.every((key) => Object.prototype.hasOwnProperty.call(b, key) && sameDrawing(a[key], b[key]));
}

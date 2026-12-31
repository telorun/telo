/**
 * Which schema nodes can reach a node carrying a given mark — so a walk looking
 * for that mark skips every subtree that cannot hold one.
 *
 * The contract walks (`sensitivePaths`, `spanAttributePaths`) guard against a
 * cycle only along the path being walked, so a named shape reachable along many
 * paths is walked once per path, and a recursive union is walked once per path
 * through it. This answers, once per walk and in time linear in the schema graph,
 * whether a node can lead to the mark at all. It follows the walk's own edges — what a
 * `$ref` names and what is written beside it, each in the document it is written in —
 * but ignores where the walk stops (a node open, marked or live), so a subtree it rules
 * out holds no mark the walk could have reached: pruning by it changes no result.
 *
 * How those walks read a node is here too ({@link followToMark}): what is open limits
 * where a walk descends, never what a node says of itself. A node is what is read: an
 * object in the document it is read in, one object read in two documents saying two
 * things, so what is open, what a chain has met and what is kept are told apart by both.
 */
import { resolveRefIn, type ExternalSchemaResolver } from "./schema-compat.js";

/** Whether `node`, walked against `document`, can lead to a marked node. */
export type MarkReach = (node: unknown, document: Record<string, any>) => boolean;

const BRANCH_LISTS = ["allOf", "anyOf", "oneOf"] as const;

/** Past this many distinct (node, document) pairs the graph is not built and
 *  nothing is pruned, which is what the walks did before. */
const NODE_BUDGET = 200_000;

const reachesEverything: MarkReach = () => true;

export function markReach(
  schema: Record<string, any>,
  resolveRef: ExternalSchemaResolver | undefined,
  mark: string,
): MarkReach {
  const ids = new Map<object, Map<object, number>>();
  const entries: Array<{ node: object; document: Record<string, any> }> = [];
  const reverse: number[][] = [];
  const marked: number[] = [];
  const pending: number[] = [];

  const idOf = (node: object, document: Record<string, any>): number => {
    let byDocument = ids.get(node);
    if (!byDocument) ids.set(node, (byDocument = new Map()));
    let id = byDocument.get(document);
    if (id === undefined) {
      id = entries.length;
      byDocument.set(document, id);
      entries.push({ node, document });
      reverse.push([]);
      pending.push(id);
    }
    return id;
  };
  const lookup = (node: object, document: object): number | undefined => ids.get(node)?.get(document);

  idOf(schema, schema);
  while (pending.length > 0) {
    if (entries.length > NODE_BUDGET) return reachesEverything;
    const id = pending.pop()!;
    const { node, document } = entries[id]!;
    const edge = (child: unknown, childDocument: Record<string, any>): void => {
      if (child && typeof child === "object") reverse[idOf(child, childDocument)]!.push(id);
    };
    if (Array.isArray(node)) {
      for (const item of node) edge(item, document);
      continue;
    }
    const s = node as Record<string, any>;
    if (Object.hasOwn(s, mark)) marked.push(id);
    const target = resolveRefIn(s, document, resolveRef);
    if (target.schema !== s || target.root !== document) edge(target.schema, target.root);
    const properties = s.properties;
    if (properties && typeof properties === "object") {
      for (const child of Object.values(properties)) edge(child, document);
    }
    for (const branch of BRANCH_LISTS) {
      const list = s[branch];
      if (Array.isArray(list)) for (const child of list) edge(child, document);
    }
    edge(s.additionalProperties, document);
    const patterns = s.patternProperties;
    if (patterns && typeof patterns === "object") {
      for (const child of Object.values(patterns)) edge(child, document);
    }
    for (const child of [s.items].flat()) edge(child, document);
  }

  const reaches = new Uint8Array(entries.length);
  const queue = [...marked];
  for (const id of queue) reaches[id] = 1;
  while (queue.length > 0) {
    for (const from of reverse[queue.pop()!]!) {
      if (reaches[from]) continue;
      reaches[from] = 1;
      queue.push(from);
    }
  }

  return (node, document) => {
    if (!node || typeof node !== "object") return false;
    const id = lookup(node, document);
    return id === undefined || reaches[id] === 1;
  };
}

/** What a node says of itself: its own keywords and those of every node its `$ref`
 *  chain names. */
export interface NodeReading {
  readonly node: object;
  /** The keyword written nearest wins, but `x-telo-sensitive: true` holds wherever on
   *  the chain it is written. */
  readonly said: Record<string, any>;
  /** The reading of what the node's `$ref` names; undefined where the chain ends. */
  readonly next: NodeReading | undefined;
}

/** The readings a walk has made, by node and the document it is read against. */
export type NodeReadings = Map<object, Map<object, NodeReading>>;

/**
 * `node` read as the contract walks read a mark, its `$ref` chain followed to its end
 * whatever the walk has open: only a chain that repeats itself — meets one object again
 * in the same document — ends sooner. A reading is kept in `known` unless its chain
 * does, as one entered elsewhere reads in another order.
 */
export function followToMark(
  node: object,
  document: Record<string, any>,
  resolveRef: ExternalSchemaResolver | undefined,
  known: NodeReadings,
): NodeReading {
  const chain: [written: Record<string, any>, against: Record<string, any>][] = [];
  const met = new Map<object, Set<object>>();
  let at = node as Record<string, any>;
  let root = document;
  let reading = known.get(at)?.get(root);
  let closes = false;
  while (!reading) {
    let against = met.get(at);
    closes = against?.has(root) === true;
    if (closes) break;
    if (!against) met.set(at, (against = new Set()));
    against.add(root);
    chain.push([at, root]);
    const target = resolveRefIn(at, root, resolveRef);
    if (target.schema === at && target.root === root) break;
    at = target.schema;
    root = target.root;
    reading = known.get(at)?.get(root);
  }
  for (const [written, against] of chain.reverse()) {
    let said: Record<string, any> = written;
    if (reading) {
      const { $ref: _ref, ...own } = written as Record<string, any>;
      said = { ...reading.said, ...own };
      if (reading.said["x-telo-sensitive"] === true) said["x-telo-sensitive"] = true;
    }
    reading = { node: written, said, next: reading };
    if (closes) continue;
    let byDocument = known.get(written);
    if (!byDocument) known.set(written, (byDocument = new Map()));
    byDocument.set(against, reading);
  }
  return reading!;
}

/** The nodes of `reading`'s chain, those of a reading in `told` left out. */
export function* chainNodes(reading: NodeReading, told: Set<NodeReading>): Generator<object> {
  for (let at: NodeReading | undefined = reading; at && !told.has(at); at = at.next) {
    told.add(at);
    yield at.node;
  }
}

/**
 * `xpath`, with the places its cost grows with the square of a document
 * replaced. Its own node-sets deduplicate by scanning and order by comparing DOM
 * positions (which walks the sibling list), its steps revisit a context node once
 * per node that led to it, and it walks the rest of a path again for every
 * context that reaches the same node.
 */
import * as xpath from "xpath";

interface NodeSet {
  nodes: Node[];
  size: number;
}

/** One parsed step, which belongs to one path. */
type Step = object;

const engine = xpath as unknown as {
  XNodeSet: { prototype: NodeSet & { add(node: Node): void; first(): Node | null; toArray(): Node[] } };
  PathExpr: { applySteps(steps: Step[], context: unknown, nodes: Node[]): Node[] };
};

const parentOf = (node: Node): Node | null => node.parentNode ?? (node as Attr).ownerElement ?? null;

const positions = new WeakMap<Node, number>();

/** Numbers a whole tree in document order: an element, then its attributes, then its children. */
function numberTree(member: Node): void {
  let root = member;
  for (let up = parentOf(root); up; up = parentOf(up)) root = up;
  let next = 0;
  let node: Node | null = root;
  while (node) {
    positions.set(node, next++);
    const attributes = (node as Element).attributes;
    for (let i = 0; attributes && i < attributes.length; i++) positions.set(attributes.item(i)!, next++);
    if (node.firstChild) {
      node = node.firstChild;
      continue;
    }
    while (node && !node.nextSibling) node = node.parentNode;
    node = node?.nextSibling ?? null;
  }
}

/** A namespace node is not in the tree: it comes after its element and before that element's attributes. */
function positionOf(node: Node): number {
  const namespace = node as unknown as { isXPathNamespace?: boolean; ownerElement: Element };
  if (namespace.isXPathNamespace) return positionOf(namespace.ownerElement) + 0.5;
  let position = positions.get(node);
  if (position === undefined) {
    numberTree(node);
    position = positions.get(node)!;
  }
  return position;
}

const members = new WeakMap<NodeSet, Set<Node>>();
const nodeSet = engine.XNodeSet.prototype;

nodeSet.add = function (this: NodeSet, node: Node): void {
  let held = members.get(this);
  if (!held) members.set(this, (held = new Set()));
  if (held.has(node)) return;
  held.add(node);
  this.nodes.push(node);
  this.size += 1;
};

nodeSet.toArray = function (this: NodeSet): Node[] {
  return this.nodes.slice().sort((a, b) => positionOf(a) - positionOf(b));
};

nodeSet.first = function (this: NodeSet): Node | null {
  let first: Node | null = null;
  for (const node of this.nodes) if (first === null || positionOf(node) < positionOf(first)) first = node;
  return first;
};

const { applySteps } = engine.PathExpr;

// What the rest of a path answers from one node: XPath 1.0 gives a path no way
// back to the context it was reached from, and no select binds a variable.
const answered = new WeakMap<Step, WeakMap<Node, Node[]>>();

function stepsFrom(steps: Step[], at: number, context: unknown, nodes: Node[]): Node[] {
  if (at === steps.length) return nodes;
  const step = steps[at]!;
  // A record a relative path starts from is asked once, so only what many records reach is kept.
  const only = nodes.length === 1 && (at > 0 || nodes[0]!.nodeType === 9) ? nodes[0]! : undefined;
  let byNode = answered.get(step);
  if (!byNode) answered.set(step, (byNode = new WeakMap()));
  const known = only && byNode.get(only);
  if (known) return known;
  const reached = applySteps([step], context, nodes);
  const result = stepsFrom(steps, at + 1, context, reached.length > 1 ? [...new Set(reached)] : reached);
  if (only) byNode.set(only, result);
  return result;
}

engine.PathExpr.applySteps = (steps, context, nodes) => stepsFrom(steps, 0, context, nodes);

export { parse, type XPathEvaluator } from "xpath";

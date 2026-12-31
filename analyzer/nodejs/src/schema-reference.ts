/**
 * **What a schema `$ref` names, and the document that node lives in** — the one
 * reader every schema walk crosses a reference through.
 *
 * A reference is one of three things, all read here:
 *
 *  - a document-local JSON Pointer (`#`, `#/$defs/Row`, `#/$defs/Row/properties/id`),
 *    resolved against the document holding it;
 *  - a named shape (`telo:<Module>/<Type>`, or the authored `telo://<Alias>/<Type>`
 *    a lookup may answer), whose schema is a document of its own;
 *  - a JSON Pointer INTO a named shape (`telo:<Module>/<Type>#/properties/action`),
 *    resolved against that shape's document.
 *
 * Whatever is reached, a local pointer written beneath it resolves against the
 * TARGET's document, never the referrer's — which is what lets a member reached
 * by a pointer keep every annotation it declares, as a whole shape does.
 *
 * What every walk crossing references shares is here too: such a walk keeps its work
 * on the heap, never one native frame per reference. One that only records goes
 * through {@link walkDepthFirst}; one that builds a value keeps its own stack over
 * the same parts — {@link OpenNodes}, {@link SharedPaths}, {@link LeadsBack},
 * {@link MetNodes}. Which keywords a walk follows, and where it stops, stay in it.
 *
 * Browser-safe: no Node built-ins.
 */
import { resolveSchemaPointer } from "./manifest-navigation.js";
import { stronglyConnected } from "./strongly-connected.js";

type Schema = Record<string, any>;

/**
 * Resolves a named shape — a `$ref`'s part before any `#`, in its canonical
 * `telo:<Module>/<Type>` spelling — to the shape's schema, its own document.
 * The one lookup every eval-site walk takes: the analyzer and the kernel each
 * hand it their shared registry's `schemaForId`, so the sites `telo check` reads
 * and the sites the kernel expands are one set.
 */
export type NamedShapeLookup = (id: string) => Schema | undefined;

/** What a reference names: the node, the document its own references resolve
 *  against, and — when the reference crossed into a named shape — that shape's
 *  id. */
export interface SchemaReferenceTarget {
  readonly node: Schema;
  readonly document: Schema;
  readonly shape?: string;
}

/** A reference split at its fragment: the named shape it crosses into (none for
 *  a document-local pointer) and the pointer, `#`-prefixed. */
export interface SchemaReferenceParts {
  readonly shape?: string;
  readonly pointer: string;
}

const isSchema = (value: unknown): value is Schema =>
  value !== null && typeof value === "object" && !Array.isArray(value);

export function schemaReferenceParts(ref: string): SchemaReferenceParts {
  const hash = ref.indexOf("#");
  if (hash === 0) return { pointer: ref };
  if (hash < 0) return { shape: ref, pointer: "#" };
  return { shape: ref.slice(0, hash), pointer: ref.slice(hash) };
}

/** True when the reference names a node below a document's root — a local
 *  pointer other than `#`, or a pointer into a named shape. */
export function isPointerReference(ref: string): boolean {
  const { pointer } = schemaReferenceParts(ref);
  return pointer.replace(/^#\/?/, "") !== "";
}

/**
 * The node `ref` names, written in `document`, and the document it lives in —
 * or undefined when it names nothing this can resolve: a local pointer with no
 * known document, a shape the lookup does not answer, a pointer naming no
 * schema object.
 */
export function resolveSchemaReference(
  ref: string,
  document: Schema | undefined,
  lookup: NamedShapeLookup | undefined,
): SchemaReferenceTarget | undefined {
  const { shape, pointer } = schemaReferenceParts(ref);
  if (shape === undefined) {
    if (!document) return undefined;
    const node = resolveSchemaPointer(document, pointer);
    return isSchema(node) ? { node, document } : undefined;
  }
  const root = lookup?.(shape);
  if (!isSchema(root)) return undefined;
  const node = resolveSchemaPointer(root, pointer);
  return isSchema(node) ? { node, document: root, shape } : undefined;
}

/** `node` with every `$ref` it IS followed, through {@link resolveSchemaReference},
 *  and the document the last one lives in. A cycle stops where it closes. */
export function followSchemaReferences(
  node: Schema,
  document: Schema | undefined,
  lookup: NamedShapeLookup | undefined,
): { node: Schema; document: Schema | undefined } {
  const seen = new Set<object>();
  let at = { node, document };
  while (typeof at.node.$ref === "string" && !seen.has(at.node)) {
    seen.add(at.node);
    const next = resolveSchemaReference(at.node.$ref, at.document, lookup);
    if (!next) break;
    at = { node: next.node, document: next.document };
  }
  return at;
}

/** The named shape a schema's root is a `$ref` to, written canonical
 *  (`telo:<Module>/<Type>`), or undefined. */
export function rootShapeRef(schema: unknown): string | undefined {
  const ref = isSchema(schema) ? schema.$ref : undefined;
  return typeof ref === "string" && ref.startsWith("telo:") && !ref.includes("#") ? ref : undefined;
}

/**
 * A schema whose root is a `$ref` to a named shape, read as the shape written
 * in place — its properties, annotations and rules the kind's own, so a
 * kind's author fields (`kind`, `metadata`) join them and every reader of the
 * kind's schema sees what the shape declares. The root's other keys join it
 * ({@link besideRootShape}). Any other schema as it is.
 */
export function withRootShape(schema: Schema, shapes: NamedShapeLookup | undefined): Schema {
  const id = rootShapeRef(schema);
  const shape = id ? shapes?.(id) : undefined;
  return shape ? besideRootShape(shape, schema) : schema;
}

/** `shape` with the keys `schema` writes beside its root `$ref` to it: both
 *  sides' fields, definitions, required names and compositions hold, and where
 *  both write one field, or any other key, `schema` wins. */
function besideRootShape(shape: Schema, schema: Schema): Schema {
  const folded: Schema = { ...shape };
  delete folded.$id;
  delete folded.$schema;
  for (const [key, own] of Object.entries(schema)) {
    if (key === "$ref") continue;
    const inherited = folded[key];
    if (inherited === undefined) folded[key] = own;
    else if (key === "properties" || key === "$defs" || key === "definitions") folded[key] = { ...inherited, ...own };
    else if (key === "required") folded[key] = [...new Set([...inherited, ...own])];
    else if (key === "allOf") folded[key] = [...inherited, ...own];
    else folded[key] = own;
  }
  // A union keeps one set of arms, so the shape's own joins as a branch.
  const unions = ["anyOf", "oneOf"].filter((key) => shape[key] !== undefined && schema[key] !== undefined);
  if (unions.length > 0) folded.allOf = [...(folded.allOf ?? []), ...unions.map((key) => ({ [key]: shape[key] }))];
  return folded;
}

/** What is open on a walk's current descent, each key once, beside what it was
 *  entered with. Neither entering nor leaving costs more the deeper the descent. */
export class OpenNodes<K, E> {
  private readonly entered = new Map<K, E>();

  /** Opens `key`; false, and nothing changed, where it is open already. */
  enter(key: K, entered: E): boolean {
    if (this.entered.has(key)) return false;
    this.entered.set(key, entered);
    return true;
  }

  /** What `key` was entered with; undefined where it is not open. */
  enteredWith(key: K): E | undefined {
    return this.entered.get(key);
  }

  leave(key: K): void {
    this.entered.delete(key);
  }
}

/** One path of a {@link SharedPaths}; two of one table are the same path exactly
 *  when equal. */
export type PathId = number;

/** The empty path. */
export const ROOT_PATH: PathId = 0;

/** The paths a walk's results keep, each a link to the path it extends: a path
 *  costs its last segment, is compared by its id and is written out only where it
 *  is shown. Segments are compared by identity. */
export class SharedPaths<T> {
  /** The path of id `n + 1` at `n`. */
  private readonly links: { readonly parent: PathId; readonly segment: T }[] = [];
  /** The paths one segment further than each, by its id. */
  private readonly further: (Map<T, PathId> | undefined)[] = [];

  /** `path` one segment further. */
  extend(path: PathId, segment: T): PathId {
    const further = (this.further[path] ??= new Map());
    let next = further.get(segment);
    if (next === undefined) {
      next = this.links.push({ parent: path, segment });
      further.set(segment, next);
    }
    return next;
  }

  /** `path`'s segments, written out. */
  segments(path: PathId): T[] {
    const out: T[] = [];
    for (let at = path; at !== ROOT_PATH; ) {
      const { parent, segment } = this.links[at - 1]!;
      out.push(segment);
      at = parent;
    }
    return out.reverse();
  }
}

/** The nodes `start` leads to, itself first, in the order met, and by index what each
 *  leads to. `nodeOf` tells one node from another. */
function referenceGraph<N, K>(
  start: N,
  nodeOf: (at: N) => K,
  leadsTo: (at: N) => Iterable<N>,
): { nodes: ReadonlyMap<K, number>; leadsTo: number[][] } {
  const nodes = new Map<K, number>([[nodeOf(start), 0]]);
  const graph: number[][] = [];
  const met = [start];
  for (let read = 0; read < met.length; read++) {
    const targets: number[] = [];
    for (const next of leadsTo(met[read]!)) {
      const node = nodeOf(next);
      let index = nodes.get(node);
      if (index === undefined) {
        nodes.set(node, (index = nodes.size));
        met.push(next);
      }
      targets.push(index);
    }
    graph.push(targets);
  }
  return { nodes, leadsTo: graph };
}

/** Each node `start` leads to, itself included, with its group's number: two are of
 *  one group exactly when each leads to the other. */
export function referenceGroups<N, K>(start: N, nodeOf: (at: N) => K, leadsTo: (at: N) => Iterable<N>): Map<K, number> {
  const graph = referenceGraph(start, nodeOf, leadsTo);
  const groupOf = stronglyConnected(graph.leadsTo);
  return new Map([...graph.nodes].map(([node, at]) => [node, groupOf[at]!]));
}

/** Whether a node leads back to itself, answered once per node however many of the
 *  nodes leading to it are asked about. One that does not is met open by no walk, so
 *  what a visit of it finds is the same whichever way it is reached. */
export class LeadsBack<K> {
  private readonly answers = new Map<K, boolean>();

  answer<N>(start: N, nodeOf: (at: N) => K, leadsTo: (at: N) => Iterable<N>): boolean {
    const known = this.answers.get(nodeOf(start));
    if (known !== undefined) return known;
    // A node answered already leads to none that is not.
    const graph = referenceGraph(start, nodeOf, (at) => [...leadsTo(at)].filter((next) => !this.answers.has(nodeOf(next))));
    const groupOf = stronglyConnected(graph.leadsTo);
    const members = new Map<number, number>();
    for (const group of groupOf) members.set(group, (members.get(group) ?? 0) + 1);
    for (const [node, at] of graph.nodes) {
      this.answers.set(node, members.get(groupOf[at]!)! > 1 || graph.leadsTo[at]!.includes(at));
    }
    return this.answers.get(nodeOf(start))!;
  }
}

/** A node a visit left met, or all that a visit it held did. */
type LeftMet<N> = { readonly node: N } | MetVisit<N>;

/** What a completed visit asked of a {@link MetNodes}. */
export interface MetVisit<N> {
  readonly began: number;
  /** No node it asked about was last asked about before this, a visit it skipped included. */
  readonly earliest: number;
  /** The nodes met before it that stopped it, by index, ascending. */
  readonly stops: readonly number[];
  readonly left: readonly LeftMet<N>[];
}

/** How much was met at one moment of a visit, for {@link MetNodes.forget}. */
export interface MetMark {
  readonly met: number;
  readonly leaving: number;
}

/**
 * The nodes a walk has met, each stopping the walk where it is met again until it is
 * forgotten, beside what each completed visit asked of them. A visit depends on the
 * nodes met before it only by those it asked about, so it finds what an earlier one
 * of the same place found where each of those is met now exactly if it was then: the
 * walk skips it, whichever way it came, and the nodes that visit left met are met by
 * the time another is asked about.
 */
export class MetNodes<N> {
  /** Each node met, by its index in `order`. */
  private readonly met = new Map<N, number>();
  /** The nodes met and when, the latest last. */
  private readonly order: { readonly node: N; readonly when: number }[] = [];
  /** When each node was last asked about. */
  private readonly asked = new Map<N, number>();
  /** The nodes met that were asked about before, by index, and when they last were. */
  private readonly askedBefore: { readonly at: number; readonly when: number }[] = [];
  private now = 0;
  private readonly visits: { before: number; leaving: number; began: number; earliest: number; stops: Set<number> }[] = [];
  /** What each open visit leaves met so far, the innermost's last. */
  private readonly leaving: LeftMet<N>[] = [];
  /** What the visits skipped left met, not met here yet. */
  private due: LeftMet<N>[] = [];

  /** Whether `node` stops the walk. */
  stops(node: N): boolean {
    this.meetDue();
    const at = this.met.get(node);
    if (at === undefined) return false;
    this.asked.set(node, ++this.now);
    const visit = this.visits.at(-1);
    if (visit && at < visit.before) visit.stops.add(at);
    return true;
  }

  /** Meets `node`, which does not stop the walk. */
  meet(node: N): void {
    this.leaving.push({ node });
    this.hold(node);
  }

  private hold(node: N): void {
    const before = this.asked.get(node);
    if (before !== undefined) this.askedBefore.push({ at: this.order.length, when: before });
    this.asked.set(node, ++this.now);
    this.met.set(node, this.order.length);
    this.order.push({ node, when: this.now });
  }

  /** Meets what is due. */
  private meetDue(): void {
    for (let due = this.due.pop(); due; due = this.due.pop()) {
      if (!("node" in due)) for (const left of due.left) this.due.push(left);
      else if (!this.met.has(due.node)) this.hold(due.node);
    }
  }

  mark(): MetMark {
    this.meetDue();
    return { met: this.order.length, leaving: this.leaving.length };
  }

  /** Forgets every node met since `mark`, taken in the visit open now. */
  forget(mark: MetMark): void {
    this.due = [];
    this.leaving.length = mark.leaving;
    for (const { node } of this.order.splice(mark.met)) this.met.delete(node);
    while (this.askedBefore.length > 0 && this.askedBefore.at(-1)!.at >= mark.met) this.askedBefore.pop();
  }

  /** Begins a visit, ended with {@link end} once whatever it leads to is read. */
  begin(): void {
    const began = ++this.now;
    this.visits.push({ before: this.order.length, leaving: this.leaving.length, began, earliest: began, stops: new Set() });
  }

  end(): MetVisit<N> {
    const { began, earliest, leaving, stops } = this.visits.pop()!;
    const visit = { began, earliest, stops: [...stops].sort((a, b) => a - b), left: this.leaving.splice(leaving) };
    this.include(visit);
    return visit;
  }

  /** What `visit` asked and left met, asked and left met by the visit it is part of as well. */
  private include(visit: MetVisit<N>): void {
    if (visit.left.length > 0) this.leaving.push(visit);
    const open = this.visits.at(-1);
    if (!open) return;
    open.earliest = Math.min(open.earliest, visit.earliest);
    for (const at of visit.stops) {
      if (at >= open.before) break;
      open.stops.add(at);
    }
  }

  /** Whether visiting the place of `visit` now would find what that visit found,
   *  which is then part of the visit open. */
  repeats(visit: MetVisit<N>): boolean {
    this.meetDue();
    // The nodes met then and since, the first `kept` in the order.
    let kept = 0;
    for (let end = this.order.length; kept < end; ) {
      const middle = (kept + end) >> 1;
      if (this.order[middle]!.when < visit.began) kept = middle + 1;
      else end = middle;
    }
    if (visit.stops.length > 0 && visit.stops.at(-1)! >= kept) return false;
    for (let at = this.askedBefore.length - 1; at >= 0 && this.askedBefore[at]!.at >= kept; at--) {
      if (this.askedBefore[at]!.when >= visit.earliest) return false;
    }
    this.include(visit);
    this.due.push(visit);
    return true;
  }
}

/** One visit of a {@link walkDepthFirst}: a node, and where the walk stands at it. */
export interface NodeVisit {
  readonly node: object;
  /** Where what the visit records stands, with whatever else it depends on, as one
   *  value compared by identity — a {@link PathId}, most often. */
  readonly place?: unknown;
  /** The value the node is read against, by identity or by its place: one node open
   *  at two is not met again. Left out, a node is open wherever it is met. */
  readonly value?: unknown;
}

/** What the reader of a {@link walkDepthFirst} asks of the visit it is reading. */
export interface DepthFirstVisit {
  /** Opens `node` beside the visit's own until the visit is left, for a reader
   *  following a chain of references within one visit; false where it is open. */
  hold(node: object): boolean;
  /** Ends the walk: nothing more is visited. */
  end(): void;
}

/**
 * Visits `start` and everything it leads to, depth first, for a reader that only
 * records what it finds: `read` records at a visit and answers what it leads to, in
 * order. An iterator is asked for each only once the one before it is left, so a
 * generator reads as a recursion would.
 *
 * A node met while it is open is not entered (`metOpen` is told, with the visit that
 * opened it). A visit of a node at a place that was left is skipped, as it would
 * record what the first one did — unless the node leads back to itself, when what it
 * records depends on what is open: that one is visited again, once per way to it.
 */
export function walkDepthFirst<V extends NodeVisit>(
  start: V,
  read: (visit: V, reading: DepthFirstVisit) => Iterable<V> | undefined,
  metOpen?: (visit: V, open: V) => void,
): void {
  interface Descent {
    readonly visit: V;
    readonly depth: number;
    readonly key: unknown;
    readonly held: unknown[];
    next: Iterator<V> | undefined;
    /** How deep the least deep node stands that was met again at or beneath this visit. */
    closes: number;
  }
  const keys = new SharedPaths<unknown>();
  const open = new OpenNodes<unknown, Descent>();
  const left = new Set<PathId>();
  const descent: Descent[] = [];
  let ended = false;
  const placed = (node: object, beside: unknown): PathId => keys.extend(keys.extend(ROOT_PATH, node), beside);
  const keyOf = (node: object, value: unknown): unknown => (value === undefined ? node : placed(node, value));

  /** Notes in the visit being read that the node of `key` was met again, and answers what opened it. */
  const close = (key: unknown): Descent => {
    const opened = open.enteredWith(key)!;
    const at = descent.at(-1)!;
    // A node held stands beneath the visit's own: a chain closing on it does not lead back to the visit.
    at.closes = Math.min(at.closes, opened.key === key ? opened.depth : opened.depth + 0.5);
    return opened;
  };
  const reading: DepthFirstVisit = {
    hold: (node) => {
      const at = descent.at(-1)!;
      const key = keyOf(node, at.visit.value);
      if (!open.enter(key, at)) {
        close(key);
        return false;
      }
      at.held.push(key);
      return true;
    },
    end: () => {
      ended = true;
    },
  };
  const enter = (visit: V): void => {
    const key = keyOf(visit.node, visit.value);
    const at: Descent = { visit, depth: descent.length, key, held: [], next: undefined, closes: Infinity };
    if (!open.enter(key, at)) {
      const opened = close(key);
      metOpen?.(visit, opened.visit);
    } else if (left.has(placed(visit.node, visit.place))) {
      open.leave(key);
    } else {
      descent.push(at);
      at.next = read(visit, reading)?.[Symbol.iterator]();
    }
  };

  enter(start);
  for (let at = descent.at(-1); at && !ended; at = descent.at(-1)) {
    const next = at.next?.next();
    if (next && !next.done) {
      if (!ended) enter(next.value);
      continue;
    }
    descent.pop();
    open.leave(at.key);
    for (const key of at.held) open.leave(key);
    if (at.closes > at.depth) left.add(placed(at.visit.node, at.visit.place));
    const from = descent.at(-1);
    if (from) from.closes = Math.min(from.closes, at.closes);
  }
}

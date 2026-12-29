/**
 * The one reader of named shapes over every configuration at once.
 *
 * A named shape (a `Telo.Type` declaration, `telo:<module>/<Name>`) may be
 * declared only under a choice and may hold choices in its own content, so
 * what it is differs between configurations. The reader answers it as CLASSES:
 * each distinct content the shape takes, with its `extends` parents folded as
 * the registry folds them, and the condition it holds under — read once per
 * shape by splitting on the choices its content and its fold read
 * (`splitByReads`). A shape with more than one class, or absent from some
 * configuration, varies.
 *
 * Every verdict reading a shape's content goes through it:
 *
 *  - a verdict over a kind document reads the named shapes it reaches as
 *    STAND-INS — documents that always compile and say nothing — and names the
 *    references it met;
 *  - each shape class gets its own sub-verdict once, its own named references
 *    stood in the same way, memoised per (shape, class);
 *  - the two are joined by the REACH graph: an edge from each reference a
 *    document writes to the shape it names, labelled by the class holding it,
 *    reach conditions computed by a fixpoint, linear in edges.
 *
 * A finding about a reference pair — the document writing a reference and the
 * shape it names — holds where the pair is reached and the sub-verdict fails.
 *
 * Browser-safe.
 */
import { ComparisonJudge } from "./comparison-judge.js";
import type { ResourceManifest } from "@telorun/sdk";
import { canonicalTypeSchemaId, parseCanonicalTypeSchemaId } from "@telorun/sdk";
import type { ChoiceDecider } from "./conditioned-expansion.js";
import { configuredNamedShapes, type ConfiguredShapeScope } from "./configured-named-shapes.js";
import { foldedNamedShapeReads, type NamedShapeDeclaration } from "./named-shape-extends.js";
import { FALSE, TRUE, type Condition, type ConditionSpace } from "./presence-condition.js";
import { schemaReferenceParts } from "./schema-reference.js";
import { importPathOf } from "./scoped-name-resolver.js";
import { splitByReads, type WorldReader } from "./world-reader.js";

type Schema = Record<string, any>;

/** One declaration of a named shape, and where it holds. */
export interface NamedShapeDeclarationAt {
  readonly manifest: ResourceManifest;
  readonly condition: Condition;
  /** The declaration as `read` decides its choices. */
  project(read: ChoiceDecider): ResourceManifest | undefined;
}

/** What the reader is built over: the declarations of one analysis. */
export interface NamedShapeSource {
  readonly space: ConditionSpace;
  /** The configurations kept. */
  readonly universe: Condition;
  readonly declarations: readonly NamedShapeDeclarationAt[];
  readonly scope: ConfiguredShapeScope;
  /** Each imported library's own shapes no forwarded declaration carries, the same in every configuration. */
  readonly libraries: readonly NamedShapeDeclaration[];
  /** Every declaration `read` holds, as it decides them: what a derived shape's
   *  synthesis crosses references into. Absent, the shapes alone. */
  readonly declarationsAt?: (read: WorldReader<Condition>) => readonly ResourceManifest[];
}

/** One content a shape takes, and where. */
export interface ShapeClass {
  readonly id: string;
  readonly index: number;
  readonly condition: Condition;
  /** Canonical in its module, its `extends` parents folded. */
  readonly schema: Schema;
}

/** The module instance a shape is read in: its import path, `[]` the entry's
 *  own module. A class's content is per shape; its condition per instance. */
export type ShapeInstance = readonly string[];

/** A reference to a named shape a document writes. */
export interface ShapeEdge {
  /** The reference as written there, canonical. */
  readonly ref: string;
  readonly target: string;
  /** `#`, or the pointer into the target. */
  readonly pointer: string;
}

/** A reference pair a reach holds: the shape writing the reference (none: the
 *  root), the reference, and where the pair is reached. */
export interface ShapePair extends ShapeEdge {
  readonly writer: string | undefined;
  readonly condition: Condition;
}

/** What kind of sub-verdict a shape class was judged for. */
export type ShapeVerdictKind = string;

let verdictObserver: ((kind: ShapeVerdictKind, id: string, index: number) => void) | undefined;

/** Observe every sub-verdict a named-shape reader computes until the returned
 *  function is called. */
export function observeShapeVerdicts(listener: (kind: ShapeVerdictKind, id: string, index: number) => void): () => void {
  verdictObserver = listener;
  return () => {
    if (verdictObserver === listener) verdictObserver = undefined;
  };
}

const isObject = (value: unknown): value is Schema => !!value && typeof value === "object" && !Array.isArray(value);

/** The decoded segments of a JSON Pointer fragment (`#/a/b~1c`). */
function pointerSegments(pointer: string): string[] {
  const body = pointer.replace(/^#/, "");
  if (body === "" || body === "/") return [];
  return body
    .split("/")
    .slice(1)
    .map((segment) => decodeURIComponent(segment).replace(/~1/g, "/").replace(/~0/g, "~"));
}

/** The node a pointer names in `document`, or undefined. */
export function nodeAtPointer(document: unknown, pointer: string): unknown {
  let node = document;
  for (const segment of pointerSegments(pointer)) {
    if (node === null || typeof node !== "object") return undefined;
    node = (node as Record<string, unknown>)[segment];
  }
  return node;
}

export class NamedShapeReader {
  private readonly classMemo = new Map<string, readonly ShapeClass[]>();
  private readonly instanceMemo = new Map<string, readonly ShapeClass[]>();
  private readonly instanceListMemo = new Map<string, readonly ShapeInstance[]>();
  /** Per shape, the index of each content any instance reads. */
  private readonly contentIndexes = new Map<string, Map<string, number>>();
  private readonly edgeMemo = new WeakMap<object, readonly ShapeEdge[]>();
  private readonly verdictMemo = new Map<string, unknown>();
  private pointersMemo: ReadonlyMap<string, ReadonlySet<string>> | undefined;
  /** The comparisons of two positions this reader's classes hold, each judged
   *  once per position pair and class pair. */
  readonly comparisons = new ComparisonJudge((kind, key) => verdictObserver?.(kind, key, -1));
  private readonly reads: (module: string, name: string) => ReadonlySet<string>;
  private readonly byId = new Map<string, NamedShapeDeclarationAt[]>();
  private readonly libraryIds: ReadonlySet<string>;

  constructor(readonly source: NamedShapeSource) {
    const declared: NamedShapeDeclaration[] = [];
    for (const declaration of source.declarations) {
      const m = declaration.manifest;
      const module = (m.metadata as { module?: unknown } | undefined)?.module;
      const name = m.metadata?.name;
      if (typeof module !== "string" || typeof name !== "string") continue;
      const id = canonicalTypeSchemaId(module, name);
      const list = this.byId.get(id) ?? [];
      list.push(declaration);
      this.byId.set(id, list);
      declared.push({ module, name, schema: {}, extends: (m as { extends?: unknown }).extends });
    }
    for (const library of source.libraries) declared.push({ ...library, schema: {} });
    this.libraryIds = new Set(source.libraries.map((library) => canonicalTypeSchemaId(library.module, library.name)));
    this.reads = foldedNamedShapeReads(declared);
  }

  get space(): ConditionSpace {
    return this.source.space;
  }

  /** Whether `id` names a named shape rather than a kind's schema. */
  isShapeId(id: string): boolean {
    return parseCanonicalTypeSchemaId(id) !== null && !this.source.scope.defs.claimsSchemaId(id);
  }

  /** Every named-shape id some declaration or library declares. */
  declaredIds(): string[] {
    return [...new Set([...this.byId.keys(), ...this.libraryIds])];
  }

  /**
   * The classes of `id`: none where nothing declares it. For a library imported
   * more than once — its shapes forwarded once per instance, each stamped with
   * its import path — every instance's classes, a content read by several
   * instances one class held wherever one of them reads it; a reader that
   * needs one instance's asks {@link classesIn}.
   */
  classes(id: string): readonly ShapeClass[] {
    const known = this.classMemo.get(id);
    if (known) return known;
    const instances = this.instancesOf(id);
    let classes: ShapeClass[];
    if (instances.length === 0) classes = this.classesOver(id, () => true);
    else {
      const byIndex = new Map<number, ShapeClass>();
      for (const instance of instances) {
        for (const each of this.classesIn(instance, id)) {
          const known = byIndex.get(each.index);
          byIndex.set(each.index, known ? { ...known, condition: this.space.or(known.condition, each.condition) } : each);
        }
      }
      classes = [...byIndex.values()].sort((a, b) => a.index - b.index);
    }
    this.classMemo.set(id, classes);
    return classes;
  }

  /** The classes of `id` as module instance `instance` reads them: each
   *  class's content and index are the shape's, one index per content however
   *  many instances read it; its condition is the instance's — the choices of
   *  that instance's documents, which read the library's inputs through that
   *  instance's own import. A module imported once, and the entry's own, is one
   *  instance. A site that names no instance of a module imported more than
   *  once (`shapeInstanceOf` found no alias written at it) reads every
   *  instance's, as {@link classes}. */
  classesIn(instance: ShapeInstance, id: string): readonly ShapeClass[] {
    const key = JSON.stringify([instance, id]);
    const known = this.instanceMemo.get(key);
    if (known) return known;
    const instances = this.instancesOf(id);
    const text = JSON.stringify(instance);
    const classes = instances.some((each) => JSON.stringify(each) === text)
      ? this.classesOver(id, (path) => path === undefined || JSON.stringify(path) === text)
      : this.classes(id);
    this.instanceMemo.set(key, classes);
    return classes;
  }

  /** The import paths the declarations of `id`'s chain are stamped with, in
   *  declaration order; none for a shape of a module instantiated once. */
  private instancesOf(id: string): readonly ShapeInstance[] {
    const known = this.instanceListMemo.get(id);
    if (known) return known;
    const out: ShapeInstance[] = [];
    const named = parseCanonicalTypeSchemaId(id);
    if (named && this.isShapeId(id)) {
      const seen = new Set<string>();
      for (const each of this.reads(named.moduleName, named.typeName)) {
        for (const declaration of this.byId.get(each) ?? []) {
          const path = importPathOf(declaration.manifest);
          if (!path || seen.has(JSON.stringify(path))) continue;
          seen.add(JSON.stringify(path));
          out.push(path);
        }
      }
    }
    this.instanceListMemo.set(id, out);
    return out;
  }

  /** The classes of `id` over the declarations `belongs` keeps, by the import
   *  path each is stamped with; one index per content of the shape. */
  private classesOver(id: string, belongs: (path: readonly string[] | undefined) => boolean): ShapeClass[] {
    const named = parseCanonicalTypeSchemaId(id);
    if (!named || !this.isShapeId(id)) return [];
    const chain = this.reads(named.moduleName, named.typeName);
    const relevant = [...chain]
      .flatMap((each) => this.byId.get(each) ?? [])
      .filter((declaration) => belongs(importPathOf(declaration.manifest)));
    const { space, universe, scope, libraries } = this.source;
    let indexes = this.contentIndexes.get(id);
    if (!indexes) this.contentIndexes.set(id, (indexes = new Map()));
    return classesByContent(space, universe, indexes, (read) => {
      const present: ResourceManifest[] = [];
      for (const declaration of relevant) {
        if (!read.holds(declaration.condition)) continue;
        const projected = declaration.project(read);
        if (projected) present.push(projected);
      }
      const { declarationsAt } = this.source;
      return configuredNamedShapes(present, scope, libraries, declarationsAt && (() => declarationsAt(read)))(
        named.moduleName,
        named.typeName,
      );
    }).map((each) => ({ id, index: each.index, condition: each.condition, schema: each.value }));
  }

  /** The class of `id` instance `instance` reads where `read` holds. */
  classIn(instance: ShapeInstance, id: string, read: WorldReader<Condition>): ShapeClass | undefined {
    for (const each of this.classesIn(instance, id)) if (read.holds(each.condition)) return each;
    return undefined;
  }

  /** Whether several instances of its module read `id`. */
  severalRead(id: string): boolean {
    return this.instancesOf(id).length > 1;
  }

  /** {@link classIn} for a reader that must not guess: null where several
   *  instances read `id`, `instance` names none of them, and they read
   *  different contents there. */
  classTold(instance: ShapeInstance | undefined, id: string, read: WorldReader<Condition>): ShapeClass | null | undefined {
    const instances = this.instancesOf(id);
    const text = JSON.stringify(instance);
    if (instances.length <= 1 || instances.some((each) => JSON.stringify(each) === text)) return this.classIn(instance ?? [], id, read);
    const [first, ...others] = instances.map((each) => this.classIn(each, id, read));
    return others.every((each) => each?.index === first?.index) ? first : null;
  }

  /** Whether every configuration kept reads `id` alike in `instance`. */
  settledIn(instance: ShapeInstance, id: string): boolean {
    const { space, universe } = this.source;
    return this.classesIn(instance, id).every(({ condition }) => space.and(universe, condition) === FALSE || space.and(universe, space.not(condition)) === FALSE);
  }

  /** The declarations of `id`, as written. */
  declarationsOf(id: string): readonly NamedShapeDeclarationAt[] {
    return this.byId.get(id) ?? [];
  }

  /** The shapes `id`'s content is folded from, the one whose own content wins
   *  first: the shape itself, then its `extends` parents, the last folded first. */
  foldedFrom(id: string): readonly string[] {
    const named = parseCanonicalTypeSchemaId(id);
    return named ? [...this.reads(named.moduleName, named.typeName)] : [];
  }

  /** What the declaration of `id` `read` takes writes as its own `schema:`. */
  writtenSchemaOf(id: string, read: WorldReader<Condition>): unknown {
    const declaration = this.declarationsOf(id).find((each) => read.holds(each.condition));
    if (declaration) return declaration.project(read)?.schema;
    return this.source.libraries.find((each) => canonicalTypeSchemaId(each.module, each.name) === id)?.schema;
  }

  /** Where `id` is declared. */
  presence(id: string): Condition {
    return this.space.some(this.classes(id).map((each) => each.condition));
  }

  /** Whether `id` differs between configurations: more than one class, or
   *  absent from some. */
  varies(id: string): boolean {
    const classes = this.classes(id);
    if (classes.length > 1) return true;
    return classes.length === 1 && classes[0]!.condition !== this.source.universe && classes[0]!.condition !== TRUE;
  }

  /** The class of `id` `read` takes, asking only the conditions on the way. */
  classAt(id: string, read: WorldReader<Condition>): ShapeClass | undefined {
    for (const each of this.classes(id)) if (read.holds(each.condition)) return each;
    return undefined;
  }

  /** The named-shape references `document` writes, in written order. */
  edges(document: Schema): readonly ShapeEdge[] {
    const known = this.edgeMemo.get(document);
    if (known) return known;
    const out: ShapeEdge[] = [];
    const visit = (node: unknown): void => {
      if (Array.isArray(node)) {
        for (const item of node) visit(item);
        return;
      }
      if (!isObject(node)) return;
      if (typeof node.$ref === "string") {
        const { shape, pointer } = schemaReferenceParts(node.$ref);
        if (shape !== undefined && this.isShapeId(shape)) out.push({ ref: node.$ref, target: shape, pointer });
      }
      for (const [key, child] of Object.entries(node)) if (key !== "$ref") visit(child);
    };
    visit(document);
    this.edgeMemo.set(document, out);
    return out;
  }

  /**
   * Every reference pair reached from `roots` — references a root document
   * writes — through the classes of the shapes they name, each with the
   * condition it is reached under: a fixpoint over the edges, each visited
   * again only when its reach grows. A class's edges are every reference its
   * content writes.
   */
  reach(roots: readonly ShapeEdge[], at: Condition = this.source.universe): ShapePair[] {
    return this.fixpoint(roots, at, (shape) => this.edges(shape.schema), (edge) => edge.target);
  }

  /**
   * The same fixpoint for a verdict that reads a shape from where a reference
   * points into it: a class's edges at a pointer are those `edgesOf` says the
   * verdict meets beneath the node there, so a pair is reached at its pointer.
   */
  reachBeneath(
    roots: readonly ShapeEdge[],
    edgesOf: (shape: ShapeClass, pointer: string) => readonly ShapeEdge[],
    at: Condition = this.source.universe,
  ): ShapePair[] {
    return this.fixpoint(roots, at, edgesOf, (edge) => JSON.stringify([edge.target, edge.pointer]));
  }

  private fixpoint(
    roots: readonly ShapeEdge[],
    at: Condition,
    edgesOf: (shape: ShapeClass, pointer: string) => readonly ShapeEdge[],
    nodeOf: (edge: ShapeEdge) => string,
  ): ShapePair[] {
    const { space } = this;
    const pairs = new Map<string, { pair: ShapeEdge; writer: string | undefined; condition: Condition }>();
    const record = (writer: string | undefined, edge: ShapeEdge, condition: Condition): void => {
      const key = JSON.stringify([writer ?? null, edge.ref]);
      const known = pairs.get(key);
      if (known) known.condition = space.or(known.condition, condition);
      else pairs.set(key, { pair: edge, writer, condition });
    };
    for (const edge of roots) if (at !== FALSE) record(undefined, edge, at);
    this.reachOver(
      roots.map((edge) => ({ node: edge, condition: at })),
      (into) =>
        this.classes(into.target).flatMap((each) =>
          edgesOf(each, into.pointer).map((edge) => ({ node: edge, condition: each.condition })),
        ),
      nodeOf,
      (from, to, condition) => record(from.target, to, condition),
    );
    return [...pairs.values()].map(({ pair, writer, condition }) => ({ ...pair, writer, condition }));
  }

  /**
   * THE reach fixpoint every verdict joining named shapes shares: the least
   * fixpoint of where each node is reached from `roots`, a successor reached
   * where its node is and its edge's condition holds, each node visited again
   * only when its reach grows — linear in edges. `onEdge` sees every edge
   * taken, with the condition it is taken under.
   */
  reachOver<N>(
    roots: readonly { readonly node: N; readonly condition: Condition }[],
    successors: (node: N) => Iterable<{ readonly node: N; readonly condition: Condition }>,
    identity: (node: N) => string,
    onEdge?: (from: N, to: N, condition: Condition) => void,
  ): Map<string, { node: N; condition: Condition }> {
    const { space } = this;
    const reached = new Map<string, { node: N; condition: Condition }>();
    const pending: string[] = [];
    const add = (node: N, condition: Condition): void => {
      if (condition === FALSE) return;
      const key = identity(node);
      const before = reached.get(key)?.condition ?? FALSE;
      const after = space.or(before, condition);
      if (after === before) return;
      reached.set(key, { node: reached.get(key)?.node ?? node, condition: after });
      pending.push(key);
    };
    for (const root of roots) add(root.node, root.condition);
    while (pending.length > 0) {
      const { node, condition } = reached.get(pending.pop()!)!;
      for (const next of successors(node)) {
        const held = space.and(condition, next.condition);
        if (held === FALSE) continue;
        onEdge?.(node, next.node, held);
        add(next.node, held);
      }
    }
    return reached;
  }

  /** The stand-in of every named shape a document may reference: a document
   *  that always compiles and says nothing, holding each pointer path `roots`
   *  and the shapes' own classes name into it, an empty schema at each. */
  standIns(roots: Iterable<readonly ShapeEdge[]>): Map<string, Schema> {
    const out = new Map<string, Schema>();
    const hold = (edge: ShapeEdge): void => {
      let document = out.get(edge.target);
      if (!document) out.set(edge.target, (document = {}));
      // A numeric segment indexes a list (`anyOf/0`), every other one a map.
      let node: any = document;
      const segments = pointerSegments(edge.pointer);
      segments.forEach((segment, i) => {
        const list = /^\d+$/.test(segments[i + 1] ?? "");
        if (Array.isArray(node)) {
          const index = Number(segment);
          while (node.length <= index) node.push({});
          if (list && !Array.isArray(node[index])) node[index] = [];
          node = node[index];
          return;
        }
        if (list ? !Array.isArray(node[segment]) : !isObject(node[segment])) node[segment] = list ? [] : {};
        node = node[segment];
      });
    };
    for (const id of this.declaredIds()) if (!out.has(id)) out.set(id, {});
    for (const list of roots) for (const edge of list) hold(edge);
    for (const id of this.declaredIds()) for (const each of this.classes(id)) for (const edge of this.edges(each.schema)) hold(edge);
    return out;
  }

  /** Each pointer some class's reference names into each declared shape, `#`
   *  for its root among them: where a boundary's stand-in node is. */
  standInPointers(): ReadonlyMap<string, ReadonlySet<string>> {
    if (this.pointersMemo) return this.pointersMemo;
    const out = new Map<string, Set<string>>();
    for (const id of this.declaredIds()) out.set(id, new Set(["#"]));
    for (const id of this.declaredIds()) {
      for (const each of this.classes(id)) {
        for (const edge of this.edges(each.schema)) {
          let pointers = out.get(edge.target);
          if (!pointers) out.set(edge.target, (pointers = new Set()));
          pointers.add(edge.pointer);
        }
      }
    }
    this.pointersMemo = out;
    return out;
  }

  /** `compute` over one class of a shape, once per `kind` and class. */
  verdict<V>(kind: ShapeVerdictKind, shape: ShapeClass, compute: () => V): V {
    const key = JSON.stringify([kind, shape.id, shape.index]);
    if (this.verdictMemo.has(key)) return this.verdictMemo.get(key) as V;
    verdictObserver?.(kind, shape.id, shape.index);
    const value = compute();
    this.verdictMemo.set(key, value);
    return value;
  }

}

/**
 * THE class enumeration of a declaration read by name: each distinct content
 * `render` gives over `universe`, split on the choices it reads, with the
 * condition it holds under. A content is interned by its text in `indexes`, so
 * it keeps one index however often it is enumerated. Nothing where `render`
 * gives nothing.
 */
export function classesByContent<V>(
  space: ConditionSpace,
  universe: Condition,
  indexes: Map<string, number>,
  render: (read: WorldReader<Condition>) => V | undefined,
): { readonly index: number; readonly condition: Condition; readonly value: V }[] {
  const byText = new Map<string, { condition: Condition; value: V }>();
  for (const part of splitByReads(space, universe, render)) {
    if (part.value === undefined || part.value === null) continue;
    const text = JSON.stringify(part.value);
    const known = byText.get(text);
    if (known) known.condition = space.or(known.condition, part.condition);
    else byText.set(text, { condition: part.condition, value: part.value });
  }
  return [...byText].map(([text, each]) => {
    let index = indexes.get(text);
    if (index === undefined) indexes.set(text, (index = indexes.size));
    return { index, condition: each.condition, value: each.value };
  });
}

/** The reader of a world with no choices: a condition holds where it is not FALSE. */
export const PLAIN_READER: WorldReader<Condition> = {
  holds: (held) => held !== FALSE,
  taken: (element) => element.condition !== FALSE,
};

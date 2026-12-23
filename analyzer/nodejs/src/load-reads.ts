/**
 * What the declarations of one load hold and read of one another, and which of
 * those edges bind a holder to the declaration it was built with.
 *
 * An edge is **late-bound** when the holder does nothing with its target but
 * dispatch it, and derived nothing from it that the next load derives
 * differently: the target may be replaced beneath the holder. Every other edge
 * is **early-bound**, and so is every edge of a holder something of which was not
 * read — an absence of a read is never evidence.
 *
 * Browser-safe.
 */
import { isCompiledValue, type ResourceManifest } from "@telorun/sdk";
import type { CallGraph, CallGraphEdge } from "./call-graph.js";
import { isKindDocument } from "./kind-declaration.js";
import { DERIVED_METADATA_FIELDS } from "./module-metadata-scope.js";
import { isModuleKind } from "./module-kinds.js";
import { nodeIdFor } from "./node-identity.js";
import { ReadAlternatives, type ReadFact, type ReadRecorder } from "./read-ledger.js";
import { transfersControl } from "./ref-slot.js";
import { schemaReferenceParts, type NamedShapeLookup } from "./schema-reference.js";

/** Why an edge is early-bound, as the declarations of two loads decide it. */
export type EarlyBinding =
  /** The holder does more with the target than dispatch it. */
  | { readonly by: "use"; readonly place: string }
  /** The holder read once, as it was created or started, what the target publishes. */
  | { readonly by: "reading"; readonly place: string }
  /** What the holder derived from the target differs in the next load. */
  | { readonly by: "change"; readonly place: string; readonly fact: ReadFact | "reference" }
  /** Part of the holder was not read. */
  | { readonly by: "unread" };

/** An edge a holder cannot outlive its target's replacement over. Declarations
 *  are named by {@link nodeIdFor}. */
export interface EarlyBoundEdge {
  readonly holder: string;
  /** Absent where what changed is of whatever the holder references. */
  readonly target?: string;
  readonly because: EarlyBinding;
}

/** What the analyzed set says of one declaration beside its reads. */
export interface DeclaredEdgeSource {
  readonly graph: CallGraph;
  /** Whether whatever receives the reference `manifest` writes at `path` does
   *  nothing with its target but dispatch it. */
  onlyDispatchesAt(manifest: ResourceManifest, path: string): boolean;
  /** Whether `path` of `manifest` is in its boot list, evaluated once, as it starts. */
  bootsAt(manifest: ResourceManifest, path: string): boolean;
  /** The declaration a running resource holds `manifest` in: a forward view's
   *  consumer, a scope member's holder; itself otherwise. */
  ownerOf(manifest: ResourceManifest): ResourceManifest;
  /** Every declaration the analysis read. */
  readonly analyzed: readonly ResourceManifest[];
  /** The `Telo.Import` `alias` names, read from `manifest`. */
  importNamed(manifest: ResourceManifest, alias: string): ResourceManifest | undefined;
  readonly shapes: ReadonlyMap<string, unknown>;
}

interface HeldRead {
  readonly target: string | undefined;
  readonly place: string;
  readonly fact: ReadFact;
  /** Made once, as the holder was created or started, rather than per request. */
  readonly once: boolean;
  readonly values: unknown[];
}

interface HeldEdge {
  readonly target: string;
  readonly place: string;
  readonly dispatches: boolean;
}

interface HolderReads {
  readonly reads: Map<string, HeldRead>;
  readonly edges: Map<string, HeldEdge>;
  unread: boolean;
  /** Whether it declares a kind: what it reads, each resource running its body
   *  or its `base:` mapping was made of. */
  declaresKind: boolean;
}

/** The place of a holder a declaration drawn into it was read at: a view's or a
 *  scope member's own places are told apart by its name. */
function placeWithin(owner: ResourceManifest, declaration: ResourceManifest, place: string): string {
  return owner === declaration ? place : `${String(declaration.metadata?.name)}:${place}`;
}

/** Whose `path` of `manifest` is: what an `imports:` entry supplies is held by the
 *  import the entry becomes, never by the module document listing it. */
function writtenFor(manifest: ResourceManifest, path: string, source: DeclaredEdgeSource): { readonly holder: ResourceManifest; readonly path: string } {
  const entry = isModuleKind(manifest.kind) ? /^imports\.([^.[]+)\.(.+)$/.exec(path) : null;
  const imported = entry ? source.importNamed(manifest, entry[1]!) : undefined;
  return imported ? { holder: imported, path: entry![2]! } : { holder: manifest, path };
}

/** Whether the declaring resource does nothing with the target at `edge` but
 *  dispatch it, whichever case of the slot holds. */
function dispatchesOnly(edge: CallGraphEdge, holder: ResourceManifest, source: DeclaredEdgeSource): boolean {
  if (edge.nested || edge.moduleCall) return false;
  if (edge.injected) return source.onlyDispatchesAt(holder, edge.path);
  return edge.use.length > 0 && edge.use.every(transfersControl);
}

export class LoadReads {
  private constructor(
    private readonly holders: ReadonlyMap<string, HolderReads>,
    private readonly encoding: ValueEncoding,
  ) {}

  /** What `recorder` holds of the analysis `source` describes. */
  static of(recorder: ReadRecorder, source: DeclaredEdgeSource): LoadReads {
    const holders = new Map<string, HolderReads>();
    const ids = new Map<ResourceManifest, string>();
    const idOf = (manifest: ResourceManifest): string => {
      let id = ids.get(manifest);
      if (id === undefined) ids.set(manifest, (id = nodeIdFor(source.ownerOf(manifest))));
      return id;
    };
    const holderOf = (manifest: ResourceManifest): HolderReads => {
      const id = idOf(manifest);
      let held = holders.get(id);
      if (!held) holders.set(id, (held = { reads: new Map(), edges: new Map(), unread: false, declaresKind: isKindDocument(manifest) }));
      return held;
    };
    for (const manifest of source.analyzed) {
      if (typeof manifest.metadata?.name === "string") holderOf(manifest);
    }
    for (const read of recorder.reads()) {
      const target = typeof read.target === "object" ? idOf(read.target) : read.target;
      const { holder, path } = writtenFor(read.holder, read.place, source);
      if (target === idOf(holder)) continue;
      const place = placeWithin(source.ownerOf(holder), holder, path);
      const { reads } = holderOf(holder);
      const key = `${target ?? ""}\0${place}\0${read.fact}`;
      const values = read.value instanceof ReadAlternatives ? read.value.values : [read.value];
      const known = reads.get(key);
      if (known) known.values.push(...values);
      else reads.set(key, { target, place, fact: read.fact, once: read.atCreation === true || source.bootsAt(read.holder, read.place), values: [...values] });
    }
    for (const manifest of recorder.unread()) holderOf(manifest).unread = true;
    for (const edge of source.graph.edges) {
      // A co-referrer is resolved at each dispatch, and nothing holds one.
      if (edge.coReferrer) continue;
      const from = source.graph.nodes.get(edge.from);
      const owner = from?.type === "step" ? source.graph.nodes.get(from.owner) : from;
      if (owner?.type !== "resource") continue;
      const { holder, path } = writtenFor(owner.manifest, edge.path, source);
      const held = holderOf(holder);
      const place = placeWithin(source.ownerOf(holder), holder, path);
      const dispatches = dispatchesOnly(edge, owner.manifest, source);
      const targets: string[] = [];
      const to = edge.to === undefined ? undefined : source.graph.nodes.get(edge.to);
      if (to?.type === "resource") targets.push(idOf(to.manifest));
      const called = edge.moduleCall && !to ? edge.toName.split(".") : undefined;
      const alias = edge.alias ?? called?.[0];
      const imported = alias === undefined ? undefined : source.importNamed(owner.manifest, alias);
      if (imported) targets.push(idOf(imported));
      for (const target of targets) {
        if (target !== idOf(holder)) held.edges.set(`${target}\0${place}`, { target, place, dispatches });
      }
      if (!called) continue;
      // The graph follows no call through an import: the read of its signature tells the function.
      const functions = [...held.reads.values()].flatMap((read) =>
        read.fact === "signature" && read.target?.endsWith(`\0${called[1]}`) ? [read.target] : [],
      );
      for (const target of functions) held.edges.set(`${target}\0${place}`, { target, place, dispatches });
      if (functions.length === 0) held.unread = true;
    }
    return new LoadReads(holders, new ValueEncoding((id) => source.shapes.get(id) as ReturnType<NamedShapeLookup>));
  }

  /** Whether this load holds what `holder` does with `target`: a reference it
   *  writes, or a read of it. */
  relates(holder: string, target: string): boolean {
    const held = this.holders.get(holder);
    if (!held) return false;
    const of = (each: { readonly target?: string | undefined }) => each.target === target;
    return [...held.edges.values()].some(of) || [...held.reads.values()].some(of);
  }

  /** Whether `holder` is a declaration this load read whole. */
  covers(holder: string): boolean {
    const held = this.holders.get(holder);
    return held !== undefined && !held.unread;
  }

  /**
   * The early-bound edges of this load once `next` replaces it, each with why —
   * every one, whether or not its target changes: which targets are replaced is
   * the caller's. One of a kind is of whatever runs the kind's body. A holder `next` does not declare is gone, and holds none.
   */
  earlyBoundAgainst(next: LoadReads): EarlyBoundEdge[] {
    const out: EarlyBoundEdge[] = [];
    for (const [holder, held] of this.holders) {
      const later = next.holders.get(holder);
      if (!later) continue;
      if (held.unread || later.unread) out.push({ holder, because: { by: "unread" } });
      for (const { target, place, dispatches } of held.edges.values()) {
        if (!dispatches) out.push({ holder, target, because: { by: "use", place } });
      }
      for (const { target, place, fact, once } of held.reads.values()) {
        // The graph draws no edge from a kind: a call in its body is known by this.
        if (fact === "signature" && held.declaresKind) out.push({ holder, ...(target === undefined ? {} : { target }), because: { by: "use", place } });
        // One made per request finds what runs then; only its type is derived.
        if (fact !== "reading" || !once) continue;
        out.push({ holder, ...(target === undefined ? {} : { target }), because: { by: "reading", place } });
      }
      out.push(...this.changesOf(holder, held, later, next));
    }
    return out;
  }

  /** What `holder` derives differently in `next`. */
  private changesOf(holder: string, held: HolderReads, later: HolderReads, next: LoadReads): EarlyBoundEdge[] {
    const out: EarlyBoundEdge[] = [];
    const changed = (of: { target?: string | undefined; place: string }, fact: ReadFact | "reference") =>
      out.push({ holder, ...(of.target === undefined ? {} : { target: of.target }), because: { by: "change", place: of.place, fact } });
    for (const key of new Set([...held.reads.keys(), ...later.reads.keys()])) {
      const before = held.reads.get(key);
      const after = later.reads.get(key);
      if (before && after && this.encoding.of(before.values) === next.encoding.of(after.values)) continue;
      changed((before ?? after)!, (before ?? after)!.fact);
    }
    for (const key of new Set([...held.edges.keys(), ...later.edges.keys()])) {
      const before = held.edges.get(key);
      const after = later.edges.get(key);
      if (before?.dispatches !== after?.dispatches) changed((before ?? after)!, "reference");
    }
    return out;
  }
}

/** Whether two schemas say the same, whatever object each is. */
export function sameSchema(a: Record<string, any> | undefined, b: Record<string, any> | undefined): boolean {
  if (a === b) return true;
  const encoding = new ValueEncoding(() => undefined);
  return encoding.of([a]) === encoding.of([b]);
}

/**
 * Renders what a read holds so that two equal values of two loads render alike:
 * keys sorted, an expression as its source, a declaration without the loader's
 * stamps, and beside the value every named shape it reaches, since a reference
 * says nothing of what it reads as.
 */
class ValueEncoding {
  private readonly rendered = new WeakMap<object, { text: string; shapes: ReadonlySet<string> }>();

  constructor(private readonly shape: NamedShapeLookup) {}

  of(values: readonly unknown[]): string {
    const reached = new Set<string>();
    const texts = values.map((value) => this.render(value, reached, new Set()));
    const shapes: string[] = [];
    for (const id of reached) shapes.push(`${id}=${this.render(this.shape(id), reached, new Set())}`);
    return [...new Set(texts)].sort().concat(shapes.sort()).join("\n");
  }

  private render(value: unknown, reached: Set<string>, within: ReadonlySet<object>): string {
    if (typeof value === "bigint") return `${value}n`;
    if (value === null || typeof value !== "object") return JSON.stringify(value) ?? "null";
    if (within.has(value)) return '"\\u0000cycle"';
    const known = this.rendered.get(value);
    if (known) {
      for (const id of known.shapes) reached.add(id);
      return known.text;
    }
    const inner = new Set(within).add(value);
    const shapes = new Set<string>();
    const text = this.renderObject(value, shapes, inner);
    // Rendered from inside a cycle, a value says less than it does on its own.
    if (within.size === 0 || !text.includes("\\u0000cycle")) this.rendered.set(value, { text, shapes });
    for (const id of shapes) reached.add(id);
    return text;
  }

  private renderObject(value: object, reached: Set<string>, within: ReadonlySet<object>): string {
    if (isCompiledValue(value)) return `{"\\u0000cel":${JSON.stringify((value as { source?: unknown }).source ?? null)}}`;
    if (Array.isArray(value)) return `[${value.map((item) => this.render(item, reached, within)).join(",")}]`;
    const entries = Object.entries(value).filter(([, member]) => member !== undefined);
    const declares = typeof (value as { kind?: unknown }).kind === "string";
    const parts: string[] = [];
    for (const [key, member] of entries.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
      if (key === "$ref" && typeof member === "string") {
        const { shape } = schemaReferenceParts(member);
        if (shape !== undefined) reached.add(shape);
      }
      const written =
        declares && key === "metadata" && member !== null && typeof member === "object" && !Array.isArray(member)
          ? Object.fromEntries(Object.entries(member).filter(([name]) => !DERIVED_METADATA_FIELDS.has(name)))
          : member;
      parts.push(`${JSON.stringify(key)}:${this.render(written, reached, within)}`);
    }
    return `{${parts.join(",")}}`;
  }
}

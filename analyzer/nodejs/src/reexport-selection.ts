import { parseCanonicalTypeSchemaId, parseTeloTypeRef, type ResourceManifest } from "@telorun/sdk";
import { isRefSentinel, isTaggedSentinel } from "@telorun/templating";
import { KIND_SHAPE_FIELDS } from "./contract-shapes.js";
import { parseExportEntry } from "./export-entries.js";
import type { LoadedModule } from "./loaded-types.js";
import { exportOwner, filesOf, importTarget, kindDocumentIn, moduleNameOf, type LoadedKindScope } from "./loaded-kind-scope.js";
import { isModuleKind } from "./module-kinds.js";
import { refSentinelTarget } from "./ref-sentinel-target.js";
import { reachOfNode, reachOfSchema, type Pattern, type SchemaReach } from "./reference-reach.js";
import { isResolvedReference } from "./resolved-reference.js";
import { resolveSchemaReference, schemaReferenceParts } from "./schema-reference.js";
import { readRequiresZone } from "./zone-slot.js";
import { loadedWrittenModules, writtenModuleIdentity, writtenModuleOf, type LoadedWrittenModules } from "./written-schema-id.js";
import { DiagnosticSeverity, type AnalysisDiagnostic } from "./types.js";

/**
 * The one reader of what a `Telo.Library` re-exports through the imports it
 * marks `reexport: true`. A CONTRACT of the library is a module declaring an
 * abstract on the `extends` chain of a selected kind; the SELECTION starts with
 * the library's own concrete kinds and grows until nothing more joins, a
 * contract's concrete kind joining by one of three steps:
 *
 * 1. operation — a single-valued reference slot (no list item, no map value)
 *    whose declared kind is a contract kind a selected kind is or extends; a
 *    `Telo.*` kind never counts;
 * 2. closed variant — it extends a contract abstract that types a reference
 *    slot of a selected kind, and no kind of the library extends that abstract;
 * 3. zone — a zone requirement (at the schema root or a field) names a kind a
 *    selected kind is or extends.
 *
 * A kind's reference slots are its chain's, and those inside every named shape
 * its schema reaches through a non-local `$ref`, transitively, each kind read in
 * the shape's own module; a slot is single-valued when its whole path is.
 *
 * Re-exported, under the marked import whose target declares each and only
 * where its owner exports it: every selected kind; every concrete kind a
 * selected kind's slot declares, and in turn every concrete kind the slots of
 * one so brought from a marked import declare; every named shape or instance a
 * selected or brought kind's document names (`$ref` or `!ref` in its schema,
 * status, contract and template bodies); every instance of a selected or
 * brought kind; then what each brought shape or instance names, transitively.
 * A name taken by an own kind, a written `exports` entry or an earlier marked
 * import is a duplicate, reported at the later import.
 *
 * Read over a loaded graph, as written: a kind spelled through an import
 * resolves through that import's own re-exports, computed ones included.
 * Browser-safe.
 */

/** One name a marked import brings into the library's export tables. */
export interface ComputedReexport {
  readonly list: "kinds" | "resources";
  readonly name: string;
  /** The marked import it is re-exported through. */
  readonly alias: string;
  /** The module declaring it. */
  readonly owner: string;
}

/** What first took a name a computed entry would export. */
export type ReexportHolder =
  | { readonly by: "own"; readonly owner: string }
  | { readonly by: "entry"; readonly owner: string; readonly index: number; readonly entry: string }
  | { readonly by: "import"; readonly owner: string; readonly alias: string };

/** A computed entry refused because its name is already exported. */
export interface ReexportDuplicate {
  readonly entry: ComputedReexport;
  readonly first: ReexportHolder;
}

export interface LibraryReexports {
  /** In `imports:` order of the marked imports; kinds before resources, each by name. */
  readonly entries: readonly ComputedReexport[];
  readonly duplicates: readonly ReexportDuplicate[];
}

const EMPTY: LibraryReexports = { entries: [], duplicates: [] };

/** The aliases a library document marks `reexport: true`, in `imports:` order. */
export function markedImports(libraryDoc: unknown): string[] {
  const imports = (libraryDoc as { imports?: unknown } | undefined)?.imports;
  if (!imports || typeof imports !== "object" || Array.isArray(imports)) return [];
  return Object.entries(imports as Record<string, unknown>)
    .filter(([, value]) => !!value && typeof value === "object" && (value as { reexport?: unknown }).reexport === true)
    .map(([alias]) => alias);
}

/** What `library`, a module of `graph`, re-exports through its marked imports. */
export function libraryReexports(graph: LoadedKindScope, library: LoadedModule): LibraryReexports {
  return reexportReaderOf(graph).of(library);
}

/** The reader a graph's callers share, so a library's selection is computed once.
 *  Keyed by the graph's `modules` map; reused only while every module, its
 *  documents and the import edges are the ones it read — a load or a migration
 *  copy that adds or swaps one starts a new reader. A pass rewriting documents
 *  in place calls {@link forgetReexports}. */
const readers = new WeakMap<object, { reader: ReexportReader; seen: GraphSeen }>();

interface GraphSeen {
  readonly edges: LoadedKindScope["importEdges"];
  readonly edgeCount: number;
  readonly modules: ReadonlyMap<string, { mod: LoadedModule; manifests: unknown; partials: number }>;
}

function seenOf(graph: LoadedKindScope): GraphSeen {
  const modules = new Map<string, { mod: LoadedModule; manifests: unknown; partials: number }>();
  for (const [source, mod] of graph.modules) {
    modules.set(source, { mod, manifests: mod.owner.manifests, partials: mod.partials.length });
  }
  return { edges: graph.importEdges, edgeCount: graph.importEdges.size, modules };
}

function sameSeen(graph: LoadedKindScope, seen: GraphSeen): boolean {
  if (seen.edges !== graph.importEdges || seen.edgeCount !== graph.importEdges.size) return false;
  if (seen.modules.size !== graph.modules.size) return false;
  for (const [source, mod] of graph.modules) {
    const was = seen.modules.get(source);
    if (!was || was.mod !== mod || was.manifests !== mod.owner.manifests || was.partials !== mod.partials.length) return false;
  }
  return true;
}

function reexportReaderOf(graph: LoadedKindScope): ReexportReader {
  const known = readers.get(graph.modules);
  if (known && sameSeen(graph, known.seen)) return known.reader;
  const reader = new ReexportReader(graph);
  readers.set(graph.modules, { reader, seen: seenOf(graph) });
  return reader;
}

/** Drops what was read of `graph`, after a pass rewrote its documents in place. */
export function forgetReexports(graph: LoadedKindScope): void {
  readers.delete(graph.modules);
}

/** Every library of `graph` that marks an import, with what it re-exports. */
export function graphReexports(graph: LoadedKindScope): Map<LoadedModule, LibraryReexports> {
  const reader = reexportReaderOf(graph);
  const out = new Map<LoadedModule, LibraryReexports>();
  for (const mod of new Set(graph.modules.values())) {
    if (markedImports(libraryDocOf(mod)).length > 0) out.set(mod, reader.of(mod));
  }
  return out;
}

/** What the entry library's marked imports bring, as `metadata.reexports` of its
 *  module document in the analyzed set — read by the passes that read its
 *  written `exports`. */
export interface StampedReexports {
  readonly kinds: readonly string[];
  readonly resources: readonly string[];
}

/** The `<Alias>.<Name>` entries stamped on a module document; none when unstamped. */
export function stampedReexports(doc: ResourceManifest | undefined): StampedReexports {
  const stamped = (doc?.metadata as { reexports?: Partial<StampedReexports> } | undefined)?.reexports;
  return { kinds: stamped?.kinds ?? [], resources: stamped?.resources ?? [] };
}

/** `manifests` with the entry library's document stamped by what its marked
 *  imports re-export; replaced in place, the document copied. */
export function stampEntryReexports(graph: LoadedKindScope & { entry: LoadedModule }, manifests: ResourceManifest[]): void {
  const reexports = libraryReexports(graph, graph.entry);
  if (reexports.entries.length === 0) return;
  const name = moduleNameOf(graph.entry);
  const source = graph.entry.owner.source;
  const at = manifests.findIndex(
    (m) => m.kind === "Telo.Library" && m.metadata?.name === name && (m.metadata as { source?: string }).source === source,
  );
  if (at < 0) return;
  const stamped: StampedReexports = {
    kinds: reexportEntryTexts(reexports, "kinds"),
    resources: reexportEntryTexts(reexports, "resources"),
  };
  manifests[at] = { ...manifests[at], metadata: { ...manifests[at].metadata, reexports: stamped } } as ResourceManifest;
}

/** `Alias.Name` export entries of one list, as a written `exports` block would hold them. */
export function reexportEntryTexts(reexports: LibraryReexports, list: "kinds" | "resources"): string[] {
  return reexports.entries.filter((e) => e.list === list).map((e) => `${e.alias}.${e.name}`);
}

/** The diagnostic code of a duplicate; the kernels raise it `ERR_`-prefixed. */
export function reexportDuplicateCode(duplicate: ReexportDuplicate): "EXPORT_KIND_DUPLICATE" | "EXPORT_RESOURCE_DUPLICATE" {
  return duplicate.entry.list === "kinds" ? "EXPORT_KIND_DUPLICATE" : "EXPORT_RESOURCE_DUPLICATE";
}

/** What is wrong with a duplicate, after the place it is reported: `imports.<Alias>: `. */
export function reexportDuplicateSentence(duplicate: ReexportDuplicate): string {
  const { entry, first } = duplicate;
  const other =
    first.by === "import"
      ? `${first.owner} (import ${first.alias})`
      : first.by === "own"
        ? `${first.owner} (declared here)`
        : `${first.owner} (exports.${entry.list}[${first.index}] '${first.entry}')`;
  const what = entry.list === "kinds" ? "a kind" : "an instance or a shape";
  return (
    `'${entry.name}' is re-exported from both ${other} and ${entry.owner} (import ${entry.alias}). ` +
    `An importer names ${what} by its exported name alone, so each name is exported once — ` +
    `remove 'reexport: true' from one of the imports, or rename one of the two.`
  );
}

/** The library's own duplicates, reported at the import bringing each. */
export function reexportDuplicateDiagnostics(graph: LoadedKindScope, library: LoadedModule): AnalysisDiagnostic[] {
  const doc = libraryDocOf(library);
  if (!doc || doc.kind !== "Telo.Library") return [];
  const name = doc.metadata?.name as string | undefined;
  return libraryReexports(graph, library).duplicates.map((duplicate) => ({
    severity: DiagnosticSeverity.Error,
    code: reexportDuplicateCode(duplicate),
    source: "telo-analyzer",
    message: `Telo.Library imports.${duplicate.entry.alias}: ${reexportDuplicateSentence(duplicate)}`,
    data: {
      resource: name ? { kind: doc.kind, name } : undefined,
      filePath: library.owner.source,
      path: `imports.${duplicate.entry.alias}`,
    },
  }));
}

/** `reexport` on an Application's import, which re-exports nothing: one per entry. */
export function applicationReexportDiagnostics(manifests: readonly ResourceManifest[]): AnalysisDiagnostic[] {
  const out: AnalysisDiagnostic[] = [];
  for (const m of manifests) {
    if (m.kind !== "Telo.Application") continue;
    const imports = (m as { imports?: unknown }).imports;
    if (!imports || typeof imports !== "object" || Array.isArray(imports)) continue;
    for (const [alias, value] of Object.entries(imports as Record<string, unknown>)) {
      if (!value || typeof value !== "object" || Array.isArray(value) || !("reexport" in value)) continue;
      const name = m.metadata?.name as string | undefined;
      out.push({
        severity: DiagnosticSeverity.Error,
        code: "SCHEMA_VIOLATION",
        source: "telo-analyzer",
        message: `imports.${alias}: property 'reexport' is not allowed on an Application import`,
        data: {
          resource: name ? { kind: m.kind, name } : undefined,
          filePath: (m.metadata as { source?: string } | undefined)?.source,
          path: `imports.${alias}.reexport`,
        },
      });
    }
  }
  return out;
}

function libraryDocOf(mod: LoadedModule): ResourceManifest | undefined {
  return mod.owner.manifests.find((m): m is ResourceManifest => !!m && isModuleKind(m.kind));
}

/** A kind document resolved, with the module declaring it. */
interface KindNode {
  readonly key: string;
  readonly module: LoadedModule;
  readonly moduleName: string;
  readonly doc: ResourceManifest;
  readonly abstract: boolean;
}

/** A reference slot of a kind: what it declares, and whether it holds one value. */
interface SlotKind {
  readonly node: KindNode | undefined;
  readonly single: boolean;
}

interface ShapeRef {
  readonly owner: LoadedModule;
  readonly ownerName: string;
  readonly name: string;
}

const isKindDoc = (m: ResourceManifest | null | undefined): m is ResourceManifest => !!m && declaresKind(m);

const declaresKind = (m: ResourceManifest): boolean => m.kind === "Telo.Definition" || m.kind === "Telo.Abstract";

class ReexportReader {
  private readonly memo = new Map<LoadedModule, LibraryReexports>();
  private readonly pending = new Set<LoadedModule>();
  private readonly chains = new Map<string, KindNode[]>();
  private readonly slots = new Map<string, SlotKind[]>();
  private readonly zones = new Map<string, KindNode[]>();

  /** The graph, reading each library's re-exports through this reader's memo. */
  private readonly graph: LoadedKindScope;
  private writtenModules: LoadedWrittenModules | undefined;

  constructor(graph: LoadedKindScope) {
    this.graph = { modules: graph.modules, importEdges: graph.importEdges, reexportsOf: (mod) => this.of(mod) };
  }

  of(library: LoadedModule): LibraryReexports {
    const known = this.memo.get(library);
    if (known) return known;
    // An import cycle reaching back here reads no computed entries for it.
    if (this.pending.has(library)) return EMPTY;
    this.pending.add(library);
    try {
      const result = this.compute(library);
      this.memo.set(library, result);
      return result;
    } finally {
      this.pending.delete(library);
    }
  }

  private compute(library: LoadedModule): LibraryReexports {
    const doc = libraryDocOf(library);
    const libraryName = moduleNameOf(library);
    if (!doc || doc.kind !== "Telo.Library" || !libraryName) return EMPTY;
    const marked = markedImports(doc);
    if (marked.length === 0) return EMPTY;

    // The marked imports by the module each reaches: the first marking wins.
    const aliasOfOwner = new Map<LoadedModule, string>();
    for (const alias of marked) {
      const target = importTarget(this.graph, library, alias);
      if (target && moduleNameOf(target) && target !== library && !aliasOfOwner.has(target)) aliasOfOwner.set(target, alias);
    }

    const own = this.kindsOf(library);
    const selected = this.selection(own);

    // Every selected kind, then each concrete kind a slot declares; one brought
    // from a marked import brings its own slots' kinds in turn.
    const reached = [...selected.values()];
    const seen = new Set(reached.map((node) => node.key));
    const kinds = new Map<string, KindNode>();
    const resources = new Map<string, ShapeRef>();
    for (let i = 0; i < reached.length; i++) {
      const node = reached[i]!;
      if (!node.abstract && node.module !== library) kinds.set(node.key, node);
      for (const shape of this.shapesNamedBy(node)) resources.set(shapeKey(shape), shape);
      if (!selected.has(node.key) && !aliasOfOwner.has(node.module)) continue;
      for (const slot of this.slotsOf(node)) {
        const target = slot.node;
        if (!target || target.abstract || target.module === library || seen.has(target.key)) continue;
        seen.add(target.key);
        reached.push(target);
      }
    }
    // An instance a marked import's module declares comes with its selected or brought kind.
    for (const alias of new Set(aliasOfOwner.values())) {
      const target = importTarget(this.graph, library, alias);
      if (!target) continue;
      for (const instance of this.instancesOf(target)) {
        if (seen.has(instance.kind.key)) resources.set(shapeKey(instance.shape), instance.shape);
      }
    }
    // A brought shape brings the shapes it names, transitively; each owner exports its own.
    for (const shape of resources.values()) {
      for (const next of this.shapesNamedByShape(shape)) {
        const key = shapeKey(next);
        if (!resources.has(key)) resources.set(key, next);
      }
    }

    const candidates: ComputedReexport[] = [];
    for (const node of kinds.values()) {
      const alias = aliasOfOwner.get(node.module);
      const name = node.doc.metadata?.name as string;
      if (alias && exportsKind(node.module, name)) candidates.push({ list: "kinds", name, alias, owner: node.moduleName });
    }
    for (const shape of resources.values()) {
      const alias = aliasOfOwner.get(shape.owner);
      if (alias && exportsResource(shape.owner, shape.name)) {
        candidates.push({ list: "resources", name: shape.name, alias, owner: shape.ownerName });
      }
    }
    const order = new Map(marked.map((alias, i) => [alias, i]));
    candidates.sort(
      (a, b) =>
        order.get(a.alias)! - order.get(b.alias)! ||
        (a.list === b.list ? 0 : a.list === "kinds" ? -1 : 1) ||
        (a.name < b.name ? -1 : a.name > b.name ? 1 : 0),
    );
    return this.admit(library, libraryName, doc, own, candidates);
  }

  /** The candidates the library's export tables take, and the duplicates refused. */
  private admit(
    library: LoadedModule,
    libraryName: string,
    doc: ResourceManifest,
    own: readonly KindNode[],
    candidates: readonly ComputedReexport[],
  ): LibraryReexports {
    const exportsBlock = (doc as { exports?: { kinds?: unknown; resources?: unknown } }).exports;
    const taken = { kinds: new Map<string, ReexportHolder>(), resources: new Map<string, ReexportHolder>() };
    const written = { kinds: new Set<string>(), resources: new Set<string>() };
    for (const node of own) taken.kinds.set(node.doc.metadata?.name as string, { by: "own", owner: libraryName });
    for (const list of ["kinds", "resources"] as const) {
      const entries = exportsBlock?.[list];
      if (!Array.isArray(entries)) continue;
      entries.forEach((entry, index) => {
        if (typeof entry !== "string") return;
        const { name, alias } = parseExportEntry(entry);
        if (alias && alias !== "Self") written[list].add(`${alias}.${name}`);
        if (taken[list].has(name)) return;
        const owner = alias && alias !== "Self" ? this.entryOwner(library, list, alias, name) : libraryName;
        taken[list].set(name, { by: "entry", owner: owner ?? alias!, index, entry });
      });
    }
    const entries: ComputedReexport[] = [];
    const duplicates: ReexportDuplicate[] = [];
    for (const candidate of candidates) {
      if (written[candidate.list].has(`${candidate.alias}.${candidate.name}`)) continue;
      const first = taken[candidate.list].get(candidate.name);
      if (first) {
        if (first.by === "import" && first.alias === candidate.alias) continue;
        duplicates.push({ entry: candidate, first });
        continue;
      }
      taken[candidate.list].set(candidate.name, { by: "import", owner: candidate.owner, alias: candidate.alias });
      entries.push(candidate);
    }
    return { entries, duplicates };
  }

  /** The module a written `exports` re-export entry leads to, for naming it. */
  private entryOwner(library: LoadedModule, list: "kinds" | "resources", alias: string, name: string): string | undefined {
    if (list === "kinds") return this.resolve(library, `${alias}.${name}`)?.moduleName;
    const owner = exportOwner(this.graph, library, alias, name);
    return owner ? moduleNameOf(owner) : undefined;
  }

  /** The library's selection: its own concrete kinds, grown to a fixpoint. */
  private selection(own: readonly KindNode[]): Map<string, KindNode> {
    const selected = new Map<string, KindNode>();
    for (const node of own) if (!node.abstract) selected.set(node.key, node);
    const ownKeys = new Set(own.map((n) => n.key));
    // An abstract some kind of the library extends: its variants are the library's own.
    const extendedByOwn = new Set<string>();
    for (const node of own) for (const a of this.chainOf(node)) if (a.key !== node.key) extendedByOwn.add(a.key);

    for (let grew = true; grew; ) {
      grew = false;
      const reached = new Set<string>();
      const contracts = new Set<LoadedModule>();
      const slotTypes = new Set<string>();
      for (const node of selected.values()) {
        for (const a of this.chainOf(node)) {
          reached.add(a.key);
          if (a.abstract) contracts.add(a.module);
        }
        for (const slot of this.slotsOf(node)) if (slot.node) slotTypes.add(slot.node.key);
      }
      for (const contract of contracts) {
        for (const candidate of this.kindsOf(contract)) {
          if (candidate.abstract || selected.has(candidate.key) || ownKeys.has(candidate.key)) continue;
          const operation = this.slotsOf(candidate).some(
            (slot) => slot.single && slot.node && contracts.has(slot.node.module) && reached.has(slot.node.key),
          );
          const closedVariant = this.chainOf(candidate).some(
            (a) =>
              a.key !== candidate.key &&
              a.abstract &&
              contracts.has(a.module) &&
              slotTypes.has(a.key) &&
              !extendedByOwn.has(a.key),
          );
          const zone = this.zonesOf(candidate).some((z) => reached.has(z.key));
          if (operation || closedVariant || zone) {
            selected.set(candidate.key, candidate);
            grew = true;
          }
        }
      }
    }
    return selected;
  }

  /** Every kind document a module declares. */
  private kindsOf(mod: LoadedModule): KindNode[] {
    const moduleName = moduleNameOf(mod);
    if (!moduleName) return [];
    const out: KindNode[] = [];
    for (const file of filesOf(mod)) {
      for (const doc of file.manifests) {
        if (!isKindDoc(doc) || typeof doc.metadata?.name !== "string") continue;
        out.push(nodeOf(mod, moduleName, doc));
      }
    }
    return out;
  }

  /** The kind `written`, spelled in `mod`, resolves to; undefined for a built-in or nothing. */
  private resolve(mod: LoadedModule, written: string): KindNode | undefined {
    if (written.startsWith("Telo.")) return undefined;
    const found = kindDocumentIn(this.graph, mod, written);
    if (found && isKindDoc(found.doc)) return nodeOf(found.module, found.moduleName, found.doc);
    const dot = written.indexOf(".");
    if (dot <= 0) return undefined;
    const target = importTarget(this.graph, mod, written.slice(0, dot));
    if (!target) return undefined;
    const name = written.slice(dot + 1);
    const entry = this.of(target).entries.find((e) => e.list === "kinds" && e.name === name);
    return entry ? this.resolve(target, `${entry.alias}.${name}`) : undefined;
  }

  /** The kind and every kind it extends, nearest first. */
  private chainOf(node: KindNode): KindNode[] {
    const known = this.chains.get(node.key);
    if (known) return known;
    const chain: KindNode[] = [node];
    const seen = new Set([node.key]);
    let current = node;
    for (;;) {
      const written = (current.doc as { extends?: unknown }).extends;
      if (typeof written !== "string") break;
      const parent = this.resolve(current.module, written);
      if (!parent || seen.has(parent.key)) break;
      seen.add(parent.key);
      chain.push(parent);
      current = parent;
    }
    this.chains.set(node.key, chain);
    return chain;
  }

  /** The reference slots a kind declares, its ancestors' included, and those of
   *  every named shape its schema reaches, transitively. */
  private slotsOf(node: KindNode): SlotKind[] {
    const known = this.slots.get(node.key);
    if (known) return known;
    const out: SlotKind[] = [];
    const entered = new Set<string>();
    for (const declaring of this.chainOf(node)) {
      const schema = (declaring.doc as { schema?: unknown }).schema;
      if (!schema || typeof schema !== "object" || Array.isArray(schema)) continue;
      this.addSlots(out, declaring.module, reachOfSchema(schema as Record<string, any>), true, entered);
    }
    this.slots.set(node.key, out);
    return out;
  }

  /** The slots of one reach read in `mod`, single only where `single` holds on
   *  the way in; each named shape a stop names is entered once per singleness. */
  private addSlots(out: SlotKind[], mod: LoadedModule, reach: SchemaReach, single: boolean, entered: Set<string>): void {
    for (const path of reach.paths.values()) {
      const one = single && isSingleValued(path.pattern);
      for (const ref of path.refs) {
        for (const kind of ref.refs) out.push({ node: this.resolve(mod, kind), single: one });
      }
    }
    for (const stop of reach.stops.values()) {
      const one = single && isSingleValued(stop.pattern);
      for (const ref of stop.shapes) {
        const { shape, pointer } = schemaReferenceParts(ref);
        const named = shape === undefined ? undefined : this.shapeOfId(mod, shape);
        const schema = named ? shapeSchemaOf(named) : undefined;
        if (!named || !schema) continue;
        const key = `${shapeKey(named)}\0${pointer}\0${one}`;
        if (entered.has(key)) continue;
        entered.add(key);
        const target = resolveSchemaReference(ref, undefined, () => schema);
        if (target) this.addSlots(out, named.owner, reachOfNode(target.document, target.node), one, entered);
      }
    }
  }

  /** Every top-level instance a module declares, with the kind it resolves to. */
  private instancesOf(mod: LoadedModule): { shape: ShapeRef; kind: KindNode }[] {
    const ownerName = moduleNameOf(mod);
    if (!ownerName) return [];
    const out: { shape: ShapeRef; kind: KindNode }[] = [];
    for (const file of filesOf(mod)) {
      for (const doc of file.manifests) {
        if (!doc || declaresKind(doc) || isModuleKind(doc.kind) || typeof doc.kind !== "string") continue;
        const name = doc.metadata?.name;
        const kind = typeof name === "string" ? this.resolve(mod, doc.kind) : undefined;
        if (kind) out.push({ shape: { owner: mod, ownerName, name: name as string }, kind });
      }
    }
    return out;
  }

  /** The kinds a kind's zone requirements name, its ancestors' included. */
  private zonesOf(node: KindNode): KindNode[] {
    const known = this.zones.get(node.key);
    if (known) return known;
    const out: KindNode[] = [];
    for (const declaring of this.chainOf(node)) {
      const schema = (declaring.doc as { schema?: unknown }).schema as Record<string, any> | undefined;
      if (!schema || typeof schema !== "object" || Array.isArray(schema)) continue;
      const places: unknown[] = [schema, ...Object.values((schema.properties ?? {}) as Record<string, unknown>)];
      for (const place of places) {
        const zone = readRequiresZone(place as Record<string, any> | undefined)?.zone;
        const resolved = zone ? this.resolve(declaring.module, zone) : undefined;
        if (resolved) out.push(resolved);
      }
    }
    this.zones.set(node.key, out);
    return out;
  }

  /** The named shapes and instances a kind's document names, by `$ref` or
   *  `!ref`: its own or an ancestor's `schema`, `status` and template bodies, and
   *  its contract and signature as the nearest kind on its chain declares them. */
  private shapesNamedBy(node: KindNode): ShapeRef[] {
    const out: ShapeRef[] = [];
    const chain = this.chainOf(node);
    for (const declaring of chain) {
      const doc = declaring.doc as Record<string, unknown>;
      for (const field of ["schema", "status"]) this.addNames(out, declaring.module, doc[field], NO_LOCALS);
      const locals = templateLocals(doc);
      for (const field of TEMPLATE_BODY_FIELDS) this.addNames(out, declaring.module, doc[field], locals);
    }
    for (const field of KIND_SHAPE_FIELDS) {
      const declaring = chain.find((n) => (n.doc as Record<string, unknown>)[field] !== undefined);
      if (!declaring) continue;
      const value = (declaring.doc as Record<string, unknown>)[field];
      if (typeof value === "string") this.addShape(out, declaring.module, undefined, value);
      else if (isResolvedReference(value)) this.addShape(out, declaring.module, undefined, value.name);
      this.addNames(out, declaring.module, value, NO_LOCALS);
    }
    return out;
  }

  /** The shapes a named shape or instance names in turn: a `$ref` or `!ref` anywhere in its document. */
  private shapesNamedByShape(shape: ShapeRef): ShapeRef[] {
    const out: ShapeRef[] = [];
    for (const file of filesOf(shape.owner)) {
      for (const doc of file.manifests) {
        if (!doc || declaresKind(doc) || isModuleKind(doc.kind) || doc.metadata?.name !== shape.name) continue;
        const { metadata: _metadata, kind: _kind, ...body } = doc as Record<string, unknown>;
        this.addNames(out, shape.owner, body, NO_LOCALS);
      }
    }
    return out;
  }

  private addShape(out: ShapeRef[], mod: LoadedModule, alias: string | undefined, name: string): void {
    const shape = this.shapeOwnedBy(mod, alias, name);
    if (shape) out.push(shape);
  }

  /** The shape or instance `name` written through `alias` in `mod`, with the module declaring it. */
  private shapeOwnedBy(mod: LoadedModule, alias: string | undefined, name: string): ShapeRef | undefined {
    const owner = alias === undefined || alias === "Self" || alias === moduleNameOf(mod) ? mod : exportOwner(this.graph, mod, alias, name);
    const ownerName = owner ? moduleNameOf(owner) : undefined;
    return owner && ownerName ? { owner, ownerName, name } : undefined;
  }

  /** The shape a non-local `$ref`'s id names in `mod`: authored `telo://<Alias>/<Shape>`
   *  through `mod`'s imports, a written `telo:<Module>/<Shape>` by the written-id rule. */
  private shapeOfId(mod: LoadedModule, id: string): ShapeRef | undefined {
    const authored = parseTeloTypeRef(id);
    if (authored) return this.shapeOwnedBy(mod, authored.authority, authored.typeName);
    const canonical = parseCanonicalTypeSchemaId(id);
    if (!canonical) return undefined;
    const written = (this.writtenModules ??= loadedWrittenModules(this.graph));
    const key = writtenModuleIdentity(writtenModuleOf(canonical.moduleName, written.keyOf(mod.owner.source), written.graph));
    const source = key === undefined ? undefined : written.graph.sourceOf(key);
    const declaring = source === undefined ? undefined : this.graph.modules.get(source);
    const ownerName = declaring ? moduleNameOf(declaring) : undefined;
    return declaring && ownerName ? { owner: declaring, ownerName, name: canonical.typeName } : undefined;
  }

  /** Each shape or instance a `$ref` or plain `!ref` under `value` names; a
   *  `!ref` to a name in `locals` names a template's own resource instead. */
  private addNames(out: ShapeRef[], mod: LoadedModule, value: unknown, locals: ReadonlySet<string>): void {
    const walk = (item: unknown): void => {
      if (isRefSentinel(item)) {
        const target = refSentinelTarget(item);
        if (target && target.indexes.length === 0 && !(target.alias === undefined && locals.has(target.name))) {
          this.addShape(out, mod, target.alias, target.name);
        }
        return;
      }
      if (!item || typeof item !== "object" || isTaggedSentinel(item)) return;
      if (Array.isArray(item)) return item.forEach(walk);
      const ref = (item as Record<string, unknown>).$ref;
      if (typeof ref === "string") {
        const { shape } = schemaReferenceParts(ref);
        const named = shape === undefined ? undefined : this.shapeOfId(mod, shape);
        if (named) out.push(named);
      }
      Object.values(item as Record<string, unknown>).forEach(walk);
    };
    walk(value);
  }
}

const NO_LOCALS: ReadonlySet<string> = new Set();

/** A kind document's template bodies: what instantiating it declares and runs. */
const TEMPLATE_BODY_FIELDS = ["resources", "invoke", "run", "provide", "mount", "targets"] as const;

const isSingleValued = (pattern: Pattern): boolean => pattern.every((segment) => typeof segment === "string");

/** The names a kind's template declares in its own `resources:`, which its bodies' `!ref`s name. */
function templateLocals(doc: Record<string, unknown>): ReadonlySet<string> {
  const resources = doc.resources;
  if (!Array.isArray(resources)) return NO_LOCALS;
  const names = new Set<string>();
  for (const item of resources) {
    const name = (item as { metadata?: { name?: unknown } } | null)?.metadata?.name;
    if (typeof name === "string") names.add(name);
  }
  return names;
}

/** A named shape's schema, the document its pointers and local `$ref`s resolve against. */
function shapeSchemaOf(shape: ShapeRef): Record<string, any> | undefined {
  for (const file of filesOf(shape.owner)) {
    for (const doc of file.manifests) {
      if (!doc || declaresKind(doc) || isModuleKind(doc.kind) || doc.metadata?.name !== shape.name) continue;
      const schema = (doc as { schema?: unknown }).schema;
      if (schema && typeof schema === "object" && !Array.isArray(schema)) return schema as Record<string, any>;
    }
  }
  return undefined;
}

/** A shape's key: its declaring module's source and its name. */
const shapeKey = (shape: ShapeRef): string => `${shape.owner.owner.source}\0${shape.name}`;

function nodeOf(module: LoadedModule, moduleName: string, doc: ResourceManifest): KindNode {
  return {
    // Keyed by the declaring module's source: two modules may share a name.
    key: `${module.owner.source}\0${doc.metadata!.name as string}`,
    module,
    moduleName,
    doc,
    abstract: doc.kind === "Telo.Abstract",
  };
}

/** Whether `mod` exports its own kind `name`: it gates nothing, or lists it bare. */
function exportsKind(mod: LoadedModule, name: string): boolean {
  const kinds = (libraryDocOf(mod) as { exports?: { kinds?: unknown } } | undefined)?.exports?.kinds;
  if (!Array.isArray(kinds)) return true;
  return kinds.some((entry) => typeof entry === "string" && isOwnEntry(entry, name));
}

/** Whether `mod` exports its own instance or shape `name`. */
function exportsResource(mod: LoadedModule, name: string): boolean {
  const resources = (libraryDocOf(mod) as { exports?: { resources?: unknown } } | undefined)?.exports?.resources;
  return Array.isArray(resources) && resources.some((entry) => typeof entry === "string" && isOwnEntry(entry, name));
}

function isOwnEntry(entry: string, name: string): boolean {
  const parsed = parseExportEntry(entry);
  return parsed.name === name && (parsed.alias === undefined || parsed.alias === "Self");
}

/**
 * The start walk: what a run starts, and the boot graph beside it. The boot
 * graph is the root `targets:` in order, and every `Telo.Target` they reach,
 * transitively and across imports, read from the target's start slots — the
 * reference slots whose accepted kinds make a boot list (`isStartSlot`: every
 * holder entered with no call arguments) and whose use transfers control.
 *
 * One walk, lifted over the union and degenerate over one configuration. The
 * entry's side — its root `targets:` items, the declarations a name reaches in
 * the entry's module, each one's control-transferring edges, and the graph's
 * other nodes — is read through a {@link BootEntrySide}, each step with where
 * it holds; a library's documents are read as written, one instance per alias
 * path and each shared library once. A reach holds where every step on its way
 * holds, and each declaration's edges are read once per walk.
 *
 * What starts (the never-run cover) is one reach over control-transferring
 * edges (`call`, `detached`, `trigger.*`, a `callsCoReferrers` fan-out where
 * both of its edges reach the target) from three roots: every root `targets:`
 * item, an inline invoke step's target included; every injected declaration
 * and, in a library's own analysis, every exported resource; and the target of
 * every such edge whose source — a step's owner — is neither started nor run
 * (its role's entry point is neither `start` nor `run`), in every module
 * instance the walk reads. A started service or task (a `Telo.Target` among
 * them) has every one of its edges
 * followed, and a started consumer of a templated kind the views of the entries
 * its body dispatches. A declaration the walk places in no module instance — a
 * scope member, an extracted inline declaration, a body entry's view — is
 * followed along its own edges in the entry's graph under the same rule. An
 * entry-module instance is recorded by its graph declaration, an imported one
 * by every declaration a root read of `<Alias>.<name>` resolves to.
 *
 * An instance starts at most once per kernel, so a reach the root `targets:`
 * seed through a `Telo.Target`'s plain entries is `TARGET_DUPLICATE` where an
 * earlier unguarded such reach of its instance holds — worded by the first such
 * present in walk order — unless both pass through a `Telo.Target` of a
 * `lifecycle: shared` library, which every importer is meant to name; it
 * descends only where none does. A cycle stops at a repeated declaration.
 *
 * Browser-safe.
 */
import type { ResourceDefinition, ResourceManifest } from "@telorun/sdk";
import type { AliasResolver } from "./alias-resolver.js";
import { buildCallGraph, nodeIdFor, reachesTarget, referencePlacesOf, type CallGraph, type CallGraphEdge } from "./call-graph.js";
import { observingKeyCosts, reportKeyCost } from "./cel-site-judgements.js";
import type { ConditionedCallGraph, GraphWorld, HeldAt, HeldGraphEdge } from "./conditioned-call-graph.js";
import {
  holdingOf,
  isAlternatives,
  type ChoiceDecider,
  type ConditionedDeclaration,
  type ConditionedExpansion,
  type Holding,
  type World,
} from "./conditioned-expansion.js";
import type { ConditionedNameIndex } from "./conditioned-name-index.js";
import type { DefinitionRegistry } from "./definition-registry.js";
import { BOOLEAN_LOGIC, type LoopLogic } from "./dependency-graph.js";
import { kindRole } from "./extends-resolution.js";
import { entryPointOf, isStartSlot } from "./role-roster.js";
import { parseExportEntry } from "./flatten-for-analyzer.js";
import { isKindDocument } from "./kind-declaration.js";
import { definitionInScope, moduleAliasScope } from "./module-alias-scope.js";
import { isModuleKind } from "./module-kinds.js";
import { moduleIdentityOfDocument } from "./module-identity.js";
import { scopedMemberId } from "./node-identity.js";
import { refSentinelTarget } from "./ref-sentinel-target.js";
import { isResolvedReference } from "./resolved-reference.js";
import { isInjectedDeclaration } from "./resource-input.js";
import type { ModuleDocuments } from "./module-documents.js";
import { placeByUnionKeysBy } from "./region-part.js";
import { addressOf } from "./scoped-name-resolver.js";
import { withQuotedPath } from "./quoted-place.js";
import { pathText } from "./template-expansion.js";
import { FALSE, type Condition, type ConditionSpace } from "./presence-condition.js";
import { DiagnosticSeverity, type AnalysisDiagnostic } from "./types.js";
import { printedKindOf } from "./kind-spelling.js";
import { stampedReexports } from "./reexport-selection.js";

type Keys = readonly (string | number)[];

const SOURCE = "telo-analyzer";
/** The built-in kind whose run starts its start slots' targets in order. */
const TARGET_KIND = "Telo.Target";
/** Re-export hops followed before giving up on a name. */
const MAX_EXPORT_HOPS = 32;

/** A module instance: the root's modules (`key` empty), an isolated import
 *  (`key` the alias path from the root) or a shared library (`shared:<name>`). */
interface Instance {
  readonly module: string;
  readonly key: string;
}

/** One place on a reach's way: the declaration holding the entry, and the
 *  entry's path where a reader decides the choices on the way. */
export interface BootFrame {
  /** The written declaration — what a cycle and the entry's modules are read by. */
  readonly declaration: ResourceManifest;
  pathBy(read: ChoiceDecider | undefined): string;
}

/** A root `targets:` item, and where it is taken. */
export interface BootItem<T> {
  readonly entry: unknown;
  readonly held: T;
  readonly frame: BootFrame;
}

/** A graph node an edge reaches, by node id, and where it does. */
export interface BootNode<T> {
  readonly to: string;
  readonly held: T;
}

/** A control-transferring edge of a declaration: a start slot, or (`call`)
 *  any other — the name it holds, and where it holds. */
export interface BootStart<T> {
  readonly name: string;
  readonly alias?: string;
  /** A `{ ref, when }` entry: it starts nothing for later entries. */
  readonly guarded: boolean;
  /** No start slot: an inline invoke step, a call or trigger slot. */
  readonly call?: true;
  /** Written as a step (`{ ref, when }`, an inline invoke step): read for what
   *  it starts, never for `TARGET_DUPLICATE`, which reads a target's plain
   *  entries alone. */
  readonly step?: true;
  /** What the entry's graph reaches through it, where the walk follows the
   *  graph rather than the name: a scope member, a fan-out's co-referrer, a
   *  body entry's view, or any declaration the walk places nowhere. */
  readonly nodes?: readonly BootNode<T>[];
  readonly held: T;
  readonly frame: BootFrame;
}

/** How the entry's modules are read: in one configuration, or over the union
 *  — each step with where it holds, in the connectives `logic` computes in. */
export interface BootEntrySide<T> {
  readonly logic: LoopLogic<T>;
  /** The root `targets:` items, in written order. */
  readonly items: readonly BootItem<T>[];
  /** Each declaration `name` reaches in the entry's module, where it does. */
  named(name: string): readonly { readonly declaration: ResourceManifest; readonly held: T }[];
  /** The control-transferring edges of a declaration of the entry's modules,
   *  its steps' included, in the order a run adds them. */
  starts(declaration: ResourceManifest): readonly BootStart<T>[];
  /** Every service or runnable the entry's modules declare at module scope, where it is. */
  readonly startables: readonly { readonly declaration: ResourceManifest; readonly held: T }[];
  /** The name of the module-scope declaration of the entry's module whose
   *  graph declaration is `id`, if one is. */
  placed(id: string): string | undefined;
  /** Every injected declaration of the entry's modules, by graph declaration, where it is. */
  readonly injected: readonly { readonly id: string; readonly name: string; readonly held: T }[];
  /** What each control-transferring edge of the entry's graph whose source is
   *  neither a service nor a runnable, nor a module document, reaches. */
  readonly ungated: readonly BootNode<T>[];
  /** The declaration graph node `id` stands for: a re-exported copy's owner, a
   *  scope member by its scope and itself. */
  declarationOf(id: string): string;
  /** Graph node `id`'s resource, if it is one. */
  node(id: string): { readonly name: string; readonly manifest: ResourceManifest } | undefined;
  /** What each control-transferring edge of graph node `id` — its steps'
   *  included — reaches, where. */
  nodeEdges(id: string): readonly BootNode<T>[];
}

/** A reach of an instance an earlier unguarded reach started, where it holds. */
export interface BootDuplicate<T> {
  readonly held: T;
  /** The finding, its places as `read` decides the choices on the way. */
  render(read: ChoiceDecider | undefined): AnalysisDiagnostic;
}

/** A service or runnable holding an edge to a declaration: its graph
 *  declaration, its reference as the entry writes it, and where. */
export interface BootNaming<T> {
  readonly target: string;
  readonly label: string;
  readonly held: T;
}

/** A boot entry as the walk reads it: what holds it — the root `targets:` when
 *  `from` is undefined, else the `Telo.Target` — and the module instance's
 *  resource it starts, each by the walk's own name for it, an unguarded one
 *  where `sure` holds. */
export interface BootEntry<T> {
  readonly from: string | undefined;
  readonly to: string;
  readonly sure: T;
}

/** What the start walk starts and refuses, each where it holds. */
export interface BootGraph<T> {
  /** Every entry of a boot list the walk reads: an inline invoke step's call
   *  and what another kind's slot starts are none. */
  readonly entries: readonly BootEntry<T>[];
  /** The graph declarations each resource {@link entries} name is recorded by. */
  readonly recordedAs: ReadonlyMap<string, ReadonlySet<string>>;
  /** Every declaration the walk records, by graph declaration — an entry
   *  module's by its own, an imported instance's by the declaration a root
   *  expression reads it as ({@link BootScope.declarationOf}): its name, and
   *  where. */
  readonly started: ReadonlyMap<string, { readonly name: string; readonly held: T }>;
  readonly duplicates: readonly BootDuplicate<T>[];
  /** Per graph declaration, each service or runnable the entry can write a
   *  `!ref` to that holds an edge to it, in walk order. */
  readonly namedBy: ReadonlyMap<string, readonly BootNaming<T>[]>;
}

/** What the walk reads beside the entry's side. */
export interface BootScope {
  /** The root module document: an Application, or a Library checked on its
   *  own; none for a set holding neither. */
  readonly app: ResourceManifest | undefined;
  /** The entry's own `Telo.Import`s, whose aliases name what a root
   *  expression reads. */
  readonly imports: readonly ResourceManifest[];
  readonly moduleDocuments: readonly ModuleDocuments[] | undefined;
  readonly defs: DefinitionRegistry;
  readonly aliases: AliasResolver | undefined;
  readonly aliasesByModule: ReadonlyMap<string, AliasResolver> | undefined;
  readonly rootModules: ReadonlySet<string>;
  /** The declaration a root expression reads as `resources.<Alias>.<name>`. */
  readonly declarationOf: (alias: string, name: string) => string | undefined;
  /** The declaration a graph node stands for: a re-exported copy's owner. */
  readonly ownerOf: (id: string) => string;
}

function moduleOf(m: ResourceManifest): string | undefined {
  const module = (m.metadata as { module?: unknown } | undefined)?.module;
  return typeof module === "string" ? module : undefined;
}

function isDeclaration(m: ResourceManifest): boolean {
  return (
    typeof m.metadata?.name === "string" &&
    m.kind !== "Telo.Application" &&
    m.kind !== "Telo.Library" &&
    m.kind !== "Telo.Import" &&
    !isKindDocument(m)
  );
}

/** What reads a declaration's role. */
type CapabilityScope = Pick<BootScope, "defs" | "aliases" | "aliasesByModule">;

/** Whether `m`'s role, read along `extends`, is entered by `run` or `start`:
 *  what it holds acts only while it runs. An unresolvable role is neither. */
function isStartable(m: ResourceManifest, scope: CapabilityScope): boolean {
  if (typeof m.kind !== "string") return false;
  const definition = definitionInScope(scope.defs, m.kind, m.metadata as { module?: unknown } | undefined, scope.aliases, scope.aliasesByModule);
  const entryPoint = entryPointOf(kindRole(definition as ResourceDefinition | undefined, (kind) => scope.defs.resolve(kind)));
  return entryPoint === "run" || entryPoint === "start";
}

/** The role a canonical slot kind reaches, along `extends`. */
function slotKindRole(defs: DefinitionRegistry): (kind: string) => string | undefined {
  return (kind) => defs.effectiveKind(kind)?.role;
}

/** {@link isStartable}, read once per manifest. */
function startableReader(scope: CapabilityScope): (m: ResourceManifest) => boolean {
  const known = new WeakMap<ResourceManifest, boolean>();
  return (m) => {
    let found = known.get(m);
    if (found === undefined) known.set(m, (found = isStartable(m, scope)));
    return found;
  };
}

/** What a root boot entry names: a reference, a `{ ref, when }` entry or an
 *  inline invoke step's target. */
function entryReference(entry: unknown): { name: string; alias?: string; guarded: boolean; call?: true } | undefined {
  if (typeof entry === "string") return { name: entry, guarded: false };
  const sentinel = refSentinelTarget(entry);
  if (sentinel) return { name: sentinel.name, ...(sentinel.alias ? { alias: sentinel.alias } : {}), guarded: false };
  if (isResolvedReference(entry)) {
    return { name: entry.name, ...(entry.alias ? { alias: entry.alias } : {}), guarded: false };
  }
  if (entry && typeof entry === "object" && ("ref" in entry || "invoke" in entry)) {
    const invoke = "ref" in entry ? undefined : (entry as { invoke: unknown }).invoke;
    const inner = entryReference(invoke === undefined ? (entry as { ref: unknown }).ref : invoke);
    if (!inner || inner.call) return undefined;
    return { ...inner, guarded: (entry as { when?: unknown }).when !== undefined, ...(invoke !== undefined ? { call: true as const } : {}) };
  }
  return undefined;
}

/** The value at a call-graph path (`targets[1].ref`) of a declaration. */
function valueAt(root: unknown, path: string): unknown {
  let at = root;
  for (const segment of path.split(/\.|(?=\[)/)) {
    if (segment === "") continue;
    const index = /^\[(\d+)\]$/.exec(segment);
    if (at === null || typeof at !== "object") return undefined;
    at = index ? (at as unknown[])[Number(index[1])] : (at as Record<string, unknown>)[segment];
  }
  return at;
}

/** Whether the entry at `path` of `holder` is a `{ ref, when }` entry. */
function guardedAt(holder: unknown, path: string): boolean {
  const entry = valueAt(holder, path.replace(/(\.[^.[\]]+|\[\d+\])$/, ""));
  return !!entry && typeof entry === "object" && "when" in entry && (entry as { when?: unknown }).when !== undefined;
}

type EntryEdge = Pick<CallGraphEdge, "moduleCall" | "coReferrer" | "scoped" | "use" | "path" | "toName" | "alias">;

/** Whether an edge transfers control to what it names: never a module call. */
function controlEdge(edge: Pick<CallGraphEdge, "moduleCall" | "use">): boolean {
  return !edge.moduleCall && reachesTarget(edge);
}

/** The entry a control-transferring edge is, by name: a start slot when it is
 *  a `call` at a place whose accepted kinds make a boot list, else a call.
 *  `step` where the entry is written as a step (`{ ref, when }`, an inline
 *  invoke step). */
function entryOf(
  edge: EntryEdge,
  accepted: ReadonlyMap<string, readonly string[]>,
  step: boolean,
  roleOf: (kind: string) => string | undefined,
): { name: string; alias?: string; call?: true; step?: true } {
  const kinds = accepted.get(edge.path) ?? [];
  const start = edge.use.includes("call") && isStartSlot(kinds, roleOf);
  const alias = edge.alias;
  const name = alias !== undefined ? edge.toName.slice(alias.length + 1) : edge.toName.replace(/^Self\./, "");
  return {
    name,
    ...(alias !== undefined ? { alias } : {}),
    ...(start ? {} : { call: true as const }),
    ...(step ? { step: true as const } : {}),
  };
}

/** A frame read as written. */
function writtenFrame(declaration: ResourceManifest, path: string): BootFrame {
  return { declaration, pathBy: () => path };
}

/** Each edge of a plain call graph, by the resource declaring it — its own and
 *  its steps'. */
function edgesByOwner(graph: CallGraph): Map<string, CallGraphEdge[]> {
  const out = new Map<string, CallGraphEdge[]>();
  for (const edge of graph.edges) {
    const from = graph.nodes.get(edge.from);
    const owner = from?.type === "step" ? from.owner : edge.from;
    const list = out.get(owner);
    if (list) list.push(edge);
    else out.set(owner, [edge]);
  }
  return out;
}

type WrittenEntry = { name: string; alias?: string; guarded: boolean; call?: true; step?: true; path: string };

/** A library declaration's entries as written: what it starts while it runs
 *  (`starts`), and what the declarations it holds that are neither a service
 *  nor a runnable — itself among them — start wherever it is (`ungated`). A
 *  declaration it holds (a scope member, an inline one) is followed in place:
 *  a service or runnable among them where it is started. */
function writtenEntries(
  m: ResourceManifest,
  scope: CapabilityScope,
  startable: (m: ResourceManifest) => boolean,
): { starts: WrittenEntry[]; ungated: WrittenEntry[] } {
  const options = { aliases: scope.aliases, aliasesByModule: scope.aliasesByModule as Map<string, AliasResolver> | undefined };
  const accepted = new Map(referencePlacesOf(m, scope.defs, options).map((p) => [p.path, p.kinds]));
  const graph = buildCallGraph([m], scope.defs, { ...options, coReferrers: false, moduleCalls: false });
  const byOwner = edgesByOwner(graph);
  const id = nodeIdFor(m);
  const entriesFrom = (from: string, seen: Set<string>, out: WrittenEntry[]): WrittenEntry[] => {
    if (seen.has(from)) return out;
    seen.add(from);
    for (const edge of byOwner.get(from) ?? []) {
      if (!controlEdge(edge)) continue;
      const held = edge.to !== undefined && edge.to !== id ? graph.nodes.get(edge.to) : undefined;
      if (held?.type === "resource") {
        if (startable(held.manifest)) entriesFrom(held.id, seen, out);
        continue;
      }
      if (edge.coReferrer || edge.scoped) continue;
      const entry = entryOf(edge, accepted, graph.nodes.get(edge.from)?.type === "step", slotKindRole(scope.defs));
      // An edge of a declaration it holds is a call of that one's own.
      if (from !== id) out.push({ ...entry, call: true, guarded: false, path: edge.path });
      else out.push({ ...entry, guarded: !entry.call && guardedAt(m, edge.path), path: edge.path });
    }
    return out;
  };
  const ungated: WrittenEntry[] = [];
  for (const node of graph.nodes.values()) {
    if (node.type !== "resource" || isModuleKind(node.manifest.kind) || startable(node.manifest)) continue;
    entriesFrom(node.id, new Set(), ungated);
  }
  return { starts: entriesFrom(id, new Set(), []), ungated };
}

/** The start walk of `scope`'s root module, over the entry's side: seeded at
 *  the root `targets:` items, the injected declarations, what an edge of a
 *  declaration that is neither a service nor a runnable reaches — in the
 *  entry's graph and in every library instance — and, a Library checked on
 *  its own, its exported resources. */
export function walkBootGraph<T>(
  scope: BootScope,
  side: BootEntrySide<T>,
  /** Each library declaration's entries as written — shared by the walks of one analysis. */
  writtenRead: Map<ResourceManifest, ReturnType<typeof writtenEntries>> = new Map(),
): BootGraph<T> {
  const { aliases, aliasesByModule, rootModules, app } = scope;
  const { logic } = side;
  const appModule = app ? moduleIdentityOfDocument(app)! : ([...rootModules][0] ?? "");
  const startable = startableReader(scope);

  // A library's declarations, as written.
  const declarations = new Map<string, Map<string, ResourceManifest>>();
  const libraries = new Map<string, { shared: boolean; exports: string[]; aliases: string[] }>();
  for (const doc of scope.moduleDocuments ?? []) {
    let byName = declarations.get(doc.module);
    if (!byName) declarations.set(doc.module, (byName = new Map()));
    const imported: string[] = [];
    for (const m of doc.manifests) {
      if (m.kind === "Telo.Import" && typeof m.metadata?.name === "string") imported.push(m.metadata.name);
      if (m.kind === "Telo.Library") {
        const list = (m as { exports?: { resources?: unknown } }).exports?.resources;
        const written = (m as { imports?: unknown }).imports;
        if (written && typeof written === "object" && !Array.isArray(written)) imported.push(...Object.keys(written));
        libraries.set(doc.module, {
          shared: (m as { lifecycle?: unknown }).lifecycle === "shared",
          exports: [
            ...(Array.isArray(list) ? list.filter((e): e is string => typeof e === "string") : []),
            ...(doc.reexportedResources ?? []),
          ],
          aliases: [],
        });
      } else if (isDeclaration(m) && !byName.has(m.metadata!.name as string)) byName.set(m.metadata!.name as string, m);
    }
    const library = libraries.get(doc.module);
    if (library) library.aliases = [...new Set(imported)];
  }

  const scopeOf = (instance: Instance) =>
    rootModules.has(instance.module) ? (aliasesByModule?.get(instance.module) ?? aliases) : aliasesByModule?.get(instance.module);

  const instanceOf = (from: Instance, alias: string): Instance | undefined => {
    const module = scopeOf(from)?.moduleForAlias(alias);
    if (!module) return undefined;
    return { module, key: libraries.get(module)?.shared ? `shared:${module}` : `${from.key}/${alias}` };
  };
  const resolveExport = (instance: Instance, name: string, hops: number): { instance: Instance; name: string } | undefined => {
    const entry = libraries
      .get(instance.module)
      ?.exports.map(parseExportEntry)
      .find((e) => e.name === name);
    return entry?.alias ? resolveAlias(instance, entry.alias, name, hops + 1) : { instance, name };
  };
  const resolveAlias = (
    from: Instance,
    alias: string,
    name: string,
    hops = 0,
  ): { instance: Instance; name: string } | undefined => {
    if (hops > MAX_EXPORT_HOPS) return undefined;
    const instance = instanceOf(from, alias);
    return instance ? resolveExport(instance, name, hops) : undefined;
  };
  const resolve = (from: Instance, name: string, alias: string | undefined) =>
    alias !== undefined && alias !== "Self" ? resolveAlias(from, alias, name) : { instance: from, name };

  // The `<Alias>.<name>` each root import's exported instance is read under.
  const rootNames = new Map<string, string[]>();
  const idOf = (instance: Instance, name: string) => `${instance.key}\0${instance.module}\0${name}`;
  const root: Instance = { module: appModule, key: "" };
  /** Each imported instance a root expression reads, by its graph declaration. */
  const rootInstances = new Map<string, { instance: Instance; name: string }>();
  const rootAliases: string[] = [];
  for (const m of scope.imports) {
    const alias = m.metadata?.name as string | undefined;
    const module = alias ? scopeOf(root)?.moduleForAlias(alias) : undefined;
    if (!alias || !module) continue;
    rootAliases.push(alias);
    for (const entry of libraries.get(module)?.exports ?? []) {
      const { name } = parseExportEntry(entry);
      const target = resolveAlias(root, alias, name);
      if (!target) continue;
      const id = idOf(target.instance, target.name);
      const names = rootNames.get(id) ?? [];
      if (!names.includes(`${alias}.${name}`)) rootNames.set(id, [...names, `${alias}.${name}`]);
      const declaration = scope.declarationOf(alias, name);
      if (declaration !== undefined) rootInstances.set(scope.ownerOf(declaration), target);
    }
  }

  const kindOf = (m: ResourceManifest) =>
    moduleAliasScope(m.metadata, aliases, aliasesByModule)?.resolveKind(m.kind as string) ?? m.kind;

  // Each declaration's edges, read once.
  const written = (m: ResourceManifest) => {
    let found = writtenRead.get(m);
    if (!found) writtenRead.set(m, (found = writtenEntries(m, scope, startable)));
    return found;
  };
  const asStarts = (m: ResourceManifest, entries: readonly WrittenEntry[]): BootStart<T>[] =>
    entries.map(({ path, ...start }) => ({ ...start, held: logic.TRUE, frame: writtenFrame(m, path) }));
  const startsRead = new Map<ResourceManifest, readonly BootStart<T>[]>();
  const startsOf = (instance: Instance, m: ResourceManifest): readonly BootStart<T>[] => {
    let found = startsRead.get(m);
    if (!found) {
      found = instance.key === "" ? side.starts(m) : asStarts(m, written(m).starts);
      startsRead.set(m, found);
    }
    return found;
  };
  const nodeEdgesRead = new Map<string, readonly BootNode<T>[]>();
  const nodeEdgesOf = (id: string): readonly BootNode<T>[] => {
    let found = nodeEdgesRead.get(id);
    if (!found) nodeEdgesRead.set(id, (found = side.nodeEdges(id)));
    return found;
  };
  /** The declarations `name` reaches in `instance`, each where it does; where
   *  none does, nothing declared. */
  const candidatesOf = (instance: Instance, name: string): { declaration: ResourceManifest | undefined; held: T }[] => {
    if (instance.key !== "") return [{ declaration: declarations.get(instance.module)?.get(name), held: logic.TRUE }];
    const found = side.named(name).filter((each) => isDeclaration(each.declaration));
    let reached = logic.FALSE;
    for (const each of found) reached = logic.or(reached, each.held);
    const rest = logic.not(reached);
    return logic.isFalse(rest) ? found : [...found, { declaration: undefined, held: rest }];
  };
  /** The graph declarations a reach of `name` in `instance` records: an entry
   *  module's own, an imported instance's as a root expression reads it. */
  const recordedAs = (instance: Instance, name: string, declaration: ResourceManifest): { id: string; name: string }[] => {
    if (instance.key === "") return [{ id: nodeIdFor(declaration), name }];
    const out: { id: string; name: string }[] = [];
    for (const n of rootNames.get(idOf(instance, name)) ?? []) {
      const dot = n.indexOf(".");
      const id = scope.declarationOf(n.slice(0, dot), n.slice(dot + 1));
      if (id !== undefined) out.push({ id, name: n.slice(dot + 1) });
    }
    return out;
  };

  const inEntry = (frame: BootFrame) => rootModules.has(moduleOf(frame.declaration) ?? appModule);
  const reportAt = (frames: readonly BootFrame[]): BootFrame => [...frames].reverse().find(inEntry) ?? frames[0]!;
  const shown = (frame: BootFrame) => `${printedKindOf(frame.declaration)}/${frame.declaration.metadata?.name}`;
  const labelOf = (instance: Instance, name: string) =>
    rootNames.get(idOf(instance, name))?.[0] ?? (instance.key === "" ? name : `${instance.module}.${name}`);
  const duplicate = (instance: Instance, name: string, frames: readonly BootFrame[], firstFrames: readonly BootFrame[]) =>
    (read: ChoiceDecider | undefined): AnalysisDiagnostic => {
      const at = reportAt(frames);
      const first = reportAt(firstFrames);
      const atPath = at.pathBy(read);
      const beyond = firstFrames.slice(firstFrames.indexOf(first) + 1).map(shown);
      const firstPath = first.pathBy(read);
      return withQuotedPath({
        severity: DiagnosticSeverity.Warning,
        code: "TARGET_DUPLICATE",
        source: SOURCE,
        message:
          `${shown(at)} '${atPath}' starts '${labelOf(instance, name)}', which ${shown(first)} '${firstPath}' already started` +
          `${beyond.length > 0 ? ` through ${beyond.join(", ")}` : ""}; ` +
          `an instance starts once, so this entry starts nothing. Remove one of the two.`,
        data: {
          resource: { kind: at.declaration.kind, name: at.declaration.metadata?.name },
          filePath: (at.declaration.metadata as { source?: string } | undefined)?.source,
          path: atPath,
        },
      }, first.declaration === at.declaration ? [atPath, { text: firstPath, anywhere: true }] : atPath);
    };

  /** The unguarded reaches each root `targets:` item seeds, per instance, in walk order. */
  const reaches = new Map<string, { held: T; frames: readonly BootFrame[]; throughShared: boolean }[]>();
  /** Where a reach no root item seeds has already walked into each instance's declaration. */
  const walked = new Map<string, Map<ResourceManifest, T>>();
  /** Where the walk has already followed each graph node it places nowhere. */
  const nodesWalked = new Map<string, T>();
  const started = new Map<string, { name: string; held: T }>();
  const duplicates: BootDuplicate<T>[] = [];
  const entries: BootEntry<T>[] = [];
  const recorded = new Map<string, Set<string>>();
  const counting = observingKeyCosts();

  const record = (id: string, name: string, held: T) => {
    if (logic.isFalse(held)) return;
    const known = started.get(id);
    started.set(id, { name: known?.name ?? name, held: known ? logic.or(known.held, held) : held });
  };

  const visit = (
    instance: Instance,
    name: string,
    frames: readonly BootFrame[],
    guarded: boolean,
    shared: boolean,
    depth: number,
    held: T,
    /** A reach the root `targets:` seed: what `TARGET_DUPLICATE` reads. */
    counted: boolean,
    /** The one declaration a seed names. */
    only?: string,
  ): void => {
    const id = idOf(instance, name);
    for (const candidate of candidatesOf(instance, name)) {
      const manifest = candidate.declaration;
      if (only !== undefined && (manifest === undefined || scope.ownerOf(nodeIdFor(manifest)) !== only)) continue;
      const here = logic.and(held, candidate.held);
      if (logic.isFalse(here)) continue;
      if (counting) reportKeyCost({ kind: "boot-visit", declaration: manifest });
      const isTarget = manifest !== undefined && kindOf(manifest) === TARGET_KIND;
      const throughShared = shared || (isTarget && instance.key.startsWith("shared:"));
      const earlier = reaches.get(id) ?? [];
      // Where an earlier reach holds, the first present one in walk order.
      let before = logic.FALSE;
      for (const first of earlier) {
        const part = logic.and(here, logic.and(first.held, logic.not(before)));
        before = logic.or(before, first.held);
        if (!counted || logic.isFalse(part) || (first.throughShared && throughShared)) continue;
        duplicates.push({ held: part, render: duplicate(instance, name, frames, first.frames) });
      }
      if (counted && !guarded) {
        earlier.push({ held: here, frames, throughShared });
        reaches.set(id, earlier);
      }
      if (manifest !== undefined) {
        const known = recorded.get(id) ?? recorded.set(id, new Set()).get(id)!;
        for (const each of recordedAs(instance, name, manifest)) {
          record(each.id, each.name, here);
          known.add(each.id);
        }
      }
      let fresh = logic.and(here, logic.not(before));
      if (!counted && manifest !== undefined) {
        // A reach no root item seeds walks each declaration once where it holds.
        const byManifest = walked.get(id) ?? walked.set(id, new Map()).get(id)!;
        const done = byManifest.get(manifest) ?? logic.FALSE;
        fresh = logic.and(fresh, logic.not(done));
        byManifest.set(manifest, logic.or(done, fresh));
      }
      // Only a started service or runnable acts on what it holds; a cycle is
      // the reference-cycle refusal's, so stop at it.
      if (logic.isFalse(fresh) || manifest === undefined || !startable(manifest)) continue;
      if (depth > MAX_EXPORT_HOPS || frames.some((f) => f.declaration === manifest)) continue;
      for (const entry of startsOf(instance, manifest)) {
        const next = logic.and(fresh, entry.held);
        if (logic.isFalse(next)) continue;
        if (entry.nodes) {
          for (const node of entry.nodes) reach(node.to, logic.and(next, node.held));
          continue;
        }
        const target = resolve(instance, entry.name, entry.alias);
        if (!target) continue;
        if (isTarget && !entry.call) {
          const sure = entry.guarded ? logic.FALSE : logic.and(entry.held, candidate.held);
          entries.push({ from: id, to: idOf(target.instance, target.name), sure });
        }
        const countsOn = counted && isTarget && !entry.step && !entry.call;
        visit(target.instance, target.name, [...frames, entry.frame], guarded || entry.guarded, throughShared, depth + 1, next, countsOn);
      }
    }
  };

  /** A graph node reached where `held`: walked in the module instance it is
   *  placed in, else recorded and followed along its own edges. */
  const reach = (node: string, held: T): void => {
    if (logic.isFalse(held)) return;
    const id = side.declarationOf(node);
    const own = side.placed(id);
    if (own !== undefined) return visit(root, own, [], false, false, 0, held, false, id);
    const imported = rootInstances.get(id);
    if (imported) return visit(imported.instance, imported.name, [], false, false, 0, held, false);
    const found = side.node(node);
    if (!found) return;
    if (counting) reportKeyCost({ kind: "boot-visit", declaration: found.manifest });
    record(id, found.name, held);
    const done = nodesWalked.get(node) ?? logic.FALSE;
    const fresh = logic.and(held, logic.not(done));
    if (logic.isFalse(fresh)) return;
    nodesWalked.set(node, logic.or(done, fresh));
    if (!startable(found.manifest)) return;
    for (const edge of nodeEdgesOf(node)) reach(edge.to, logic.and(fresh, edge.held));
  };

  // (1) The root `targets:` items, an inline invoke step's target among them.
  for (const item of side.items) {
    if (logic.isFalse(item.held)) continue;
    const ref = entryReference(item.entry);
    if (!ref) continue;
    const target = resolve(root, ref.name, ref.alias);
    if (!target) continue;
    if (!ref.call) entries.push({ from: undefined, to: idOf(target.instance, target.name), sure: ref.guarded ? logic.FALSE : item.held });
    visit(target.instance, target.name, [item.frame], ref.guarded, false, 0, item.held, !ref.call);
  }
  // (2) What the entry's modules are handed, and — a library checked on its
  // own — what whoever imports it may start.
  for (const { id, name, held } of side.injected) record(id, name, held);
  if (app?.kind === "Telo.Library") {
    const exportedList = (app as { exports?: { resources?: unknown } }).exports?.resources;
    const exported = [
      ...(Array.isArray(exportedList) ? exportedList.filter((e): e is string => typeof e === "string") : []),
      ...stampedReexports(app).resources,
    ];
    for (const entry of exported) {
      const { alias, name } = parseExportEntry(entry);
      const target = resolve(root, name, alias);
      if (target) visit(target.instance, target.name, [], false, false, 0, logic.TRUE, false);
    }
  }
  // (3) What a declaration that is neither a service nor a runnable reaches,
  // wherever it is: in the entry's graph, then in each library instance.
  for (const { to, held } of side.ungated) reach(to, held);
  const instances: Instance[] = [];
  const seenInstances = new Set<string>();
  const enter = (from: Instance, names: readonly string[], depth: number): void => {
    for (const alias of names) {
      const instance = instanceOf(from, alias);
      const library = instance && libraries.get(instance.module);
      if (!instance || !library || instance.module === from.module || seenInstances.has(instance.key)) continue;
      seenInstances.add(instance.key);
      instances.push(instance);
      if (depth < MAX_EXPORT_HOPS) enter(instance, library.aliases, depth + 1);
    }
  };
  enter(root, rootAliases, 0);
  for (const instance of instances) {
    for (const m of declarations.get(instance.module)?.values() ?? []) {
      for (const entry of asStarts(m, written(m).ungated)) {
        const target = resolve(instance, entry.name, entry.alias);
        if (target) visit(target.instance, target.name, [entry.frame], false, false, 1, logic.TRUE, false);
      }
    }
  }

  // The services and runnables the entry can write a `!ref` to, each naming
  // what its own edges reach.
  const namedBy = new Map<string, BootNaming<T>[]>();
  const name = (id: string, naming: BootNaming<T>) => {
    if (logic.isFalse(naming.held)) return;
    (namedBy.get(id) ?? namedBy.set(id, []).get(id)!).push(naming);
  };
  const names = (instance: Instance, declaration: ResourceManifest, target: string, label: string, held: T) => {
    for (const entry of startsOf(instance, declaration)) {
      const at = logic.and(held, entry.held);
      if (logic.isFalse(at)) continue;
      if (entry.nodes) {
        for (const node of entry.nodes) name(side.declarationOf(node.to), { target, label, held: logic.and(at, node.held) });
        continue;
      }
      const reached = resolve(instance, entry.name, entry.alias);
      if (!reached) continue;
      for (const candidate of candidatesOf(reached.instance, reached.name)) {
        const here = logic.and(at, candidate.held);
        if (candidate.declaration === undefined) continue;
        for (const each of recordedAs(reached.instance, reached.name, candidate.declaration)) name(each.id, { target, label, held: here });
      }
    }
  };
  for (const { declaration, held } of side.startables) {
    names(root, declaration, nodeIdFor(declaration), declaration.metadata?.name as string, held);
  }
  for (const [id, labels] of rootNames) {
    const [key, module, declared] = id.split("\0") as [string, string, string];
    const declaration = declarations.get(module)?.get(declared);
    if (!declaration || !startable(declaration)) continue;
    const label = labels[0]!;
    const dot = label.indexOf(".");
    const target = scope.declarationOf(label.slice(0, dot), label.slice(dot + 1));
    if (target !== undefined) names({ module, key }, declaration, target, label, logic.TRUE);
  }
  return { started, duplicates, namedBy, entries, recordedAs: recorded };
}

/** What the plain driver reads the start walk from: one configuration's set
 *  and its call graph — a templated declaration's body dispatches among its
 *  edges (`withBodyDispatchEdges`). */
export interface BootTargetsInput extends Omit<BootScope, "app" | "imports" | "ownerOf"> {
  readonly manifests: readonly ResourceManifest[];
  readonly graph: CallGraph;
  /** The declarations the analysis adds beside the written ones (a body
   *  entry's view): placed in no module instance. */
  readonly analysisOnly?: ReadonlySet<ResourceManifest>;
}

/** A plain graph resource node's declaration: a scope member by its scope and
 *  itself, anything else by its node id — the identity every graph and every
 *  `resources.<name>` read agree on. */
export function graphDeclarationOf(graph: CallGraph, id: string): string {
  const node = graph.nodes.get(id);
  if (node?.type !== "resource" || !node.scoped || node.scopeOwner === undefined || node.scopeSite === undefined) return id;
  const owner = graph.nodes.get(node.scopeOwner);
  const holder = owner?.type === "resource" ? addressOf(owner.manifest) : undefined;
  return holder ? scopedMemberId({ holder, field: node.scopeSite }, node.kind, node.name) : id;
}

/** The start walk over one configuration's set. */
export function readBootTargets(input: BootTargetsInput, ownerOf: (id: string) => string): BootGraph<boolean> {
  const { rootModules, graph } = input;
  const root = input.manifests.find(
    (m) => (m.kind === "Telo.Application" || m.kind === "Telo.Library") && rootModules.has(moduleIdentityOfDocument(m)!),
  );
  const rootModule = root ? moduleIdentityOfDocument(root) : undefined;
  const startable = startableReader(input);
  const inEntry = (m: ResourceManifest) => {
    const module = moduleOf(m);
    return module === undefined ? true : rootModule !== undefined ? module === rootModule : rootModules.has(module);
  };
  const declarationOf = (id: string) => ownerOf(graphDeclarationOf(graph, id));
  const own = new Map<string, ResourceManifest>();
  const byId = new Map<string, string>();
  const startables: { declaration: ResourceManifest; held: boolean }[] = [];
  for (const m of input.manifests) {
    if (!inEntry(m) || !isDeclaration(m) || input.analysisOnly?.has(m)) continue;
    const name = m.metadata!.name as string;
    if (own.has(name)) continue;
    own.set(name, m);
    byId.set(ownerOf(nodeIdFor(m)), name);
    if (startable(m)) startables.push({ declaration: m, held: true });
  }
  const byOwner = edgesByOwner(graph);
  const options = { aliases: input.aliases, aliasesByModule: input.aliasesByModule as Map<string, AliasResolver> | undefined };
  /** Whether an edge is followed in the graph rather than by its name. */
  const throughGraph = (edge: CallGraphEdge) =>
    edge.coReferrer || edge.scoped || (edge.alias === undefined && edge.to !== undefined && !byId.has(declarationOf(edge.to)));
  const ownerManifest = (edge: CallGraphEdge) => {
    const from = graph.nodes.get(edge.from);
    const owner = graph.nodes.get(from?.type === "step" ? from.owner : edge.from);
    return owner?.type === "resource" ? owner.manifest : undefined;
  };
  const ungated: BootNode<boolean>[] = [];
  for (const edge of graph.edges) {
    if (!controlEdge(edge) || edge.to === undefined) continue;
    const owner = ownerManifest(edge);
    if (owner && (isModuleKind(owner.kind) || startable(owner))) continue;
    ungated.push({ to: edge.to, held: true });
  }
  const written = root?.kind === "Telo.Application" ? (root as { targets?: unknown }).targets : undefined;
  const side: BootEntrySide<boolean> = {
    logic: BOOLEAN_LOGIC,
    items: root && Array.isArray(written) ? written.map((entry, index) => ({ entry, held: true, frame: writtenFrame(root, `targets[${index}]`) })) : [],
    named: (name) => {
      const declaration = own.get(name);
      return declaration ? [{ declaration, held: true }] : [];
    },
    starts: (m) => {
      const accepted = new Map(referencePlacesOf(m, input.defs, options).map((p) => [p.path, p.kinds]));
      const out: BootStart<boolean>[] = [];
      for (const edge of byOwner.get(nodeIdFor(m)) ?? []) {
        if (!controlEdge(edge)) continue;
        const step = graph.nodes.get(edge.from)?.type === "step";
        const frame = writtenFrame(m, edge.path);
        if (throughGraph(edge)) {
          if (edge.to !== undefined) out.push({ name: edge.toName, guarded: false, call: true, ...(step ? { step: true } : {}), nodes: [{ to: edge.to, held: true }], held: true, frame });
          continue;
        }
        const entry = entryOf(edge, accepted, step, slotKindRole(input.defs));
        out.push({ ...entry, guarded: !entry.call && guardedAt(m, edge.path), held: true, frame });
      }
      return out;
    },
    startables,
    placed: (id) => byId.get(id),
    injected: input.manifests.filter(isInjectedDeclaration).map((m) => ({ id: ownerOf(nodeIdFor(m)), name: m.metadata?.name as string, held: true })),
    ungated,
    declarationOf,
    node: (id) => {
      const node = graph.nodes.get(id);
      return node?.type === "resource" ? { name: node.name, manifest: node.manifest } : undefined;
    },
    nodeEdges: (id) =>
      (byOwner.get(id) ?? []).flatMap((edge) => (controlEdge(edge) && edge.to !== undefined ? [{ to: edge.to, held: true }] : [])),
  };
  const imports = input.manifests.filter((m) => m.kind === "Telo.Import" && rootModules.has(moduleOf(m) ?? rootModule ?? ""));
  return walkBootGraph({ ...input, app: root, imports, ownerOf }, side);
}

/** What the boot graph over the union reads. */
export interface LiftedBootInputs extends Omit<BootScope, "app" | "imports" | "ownerOf"> {
  readonly union: ConditionedExpansion;
  /** The conditioned call graph, a templated declaration's body dispatches
   *  among its edges (`withConditionedBodyDispatchEdges`). */
  readonly graph: ConditionedCallGraph;
  readonly names: ConditionedNameIndex;
  /** The root module document's declaration in the union, if the set holds one. */
  readonly application: ConditionedDeclaration | undefined;
}

/** The start walk over every configuration, and at the witness of each branch
 *  no configuration takes — each walked once. */
export interface BootGraphs {
  readonly live: BootGraph<Condition>;
  at(witness: World): BootGraph<boolean>;
}

/** Each root `targets:` item as written — every option of a choice on the way
 *  — with where it is taken, the Application's own holding `base` first. */
function targetItems(targets: unknown, space: ConditionSpace, base: Holding): { entry: unknown; index: number; at: HeldAt }[] {
  const out: { entry: unknown; index: number; at: HeldAt }[] = [];
  const item = (value: unknown, index: number, holdings: readonly Holding[], condition: Condition): void => {
    if (!isAlternatives(value)) {
      out.push({ entry: value, index, at: { condition, holdings } });
      return;
    }
    for (const option of value.options) {
      if (option.present) item(option.value, index, [...holdings, holdingOf(option)], space.and(condition, option.condition));
    }
  };
  const list = (value: unknown, holdings: readonly Holding[], condition: Condition): void => {
    if (isAlternatives(value)) {
      for (const option of value.options) {
        if (option.present) list(option.value, [...holdings, holdingOf(option)], space.and(condition, option.condition));
      }
      return;
    }
    if (Array.isArray(value)) value.forEach((entry, index) => item(entry, index, holdings, condition));
  };
  list(targets, [base], base.condition);
  return out;
}

/** The start walk lifted over the union: the root `targets:` items with their
 *  holdings, the entry module's declarations through the conditioned name
 *  index, their edges and every other node's as edges of the conditioned call
 *  graph. */
export function liftedBootGraphs(inputs: LiftedBootInputs): BootGraphs {
  const { union, graph, names, application, rootModules } = inputs;
  const { space } = union;
  const app = application?.manifest;
  const module = app ? moduleIdentityOfDocument(app)! : ([...rootModules][0] ?? "");
  const byManifest = new Map<ResourceManifest, ConditionedDeclaration>(union.declarations.map((d) => [d.manifest, d]));
  const unionFrame = (declaration: ConditionedDeclaration, keys: Keys): BootFrame => ({
    declaration: declaration.manifest,
    pathBy: (read) => {
      if (!read) throw new Error("internal: a boot frame of the union is read without deciding its choices.");
      return pathText(placeByUnionKeysBy(union, declaration, keys, read).at);
    },
  });
  const items = application
    ? targetItems((application.manifest as { targets?: unknown }).targets, space, { condition: application.condition, path: application.path }).map(
        (item) => ({ entry: item.entry, at: item.at, frame: unionFrame(application, ["targets", item.index]) }),
      )
    : [];
  const imports = union.declarations
    .map((d) => d.manifest)
    .filter((m) => m.kind === "Telo.Import" && rootModules.has(moduleOf(m) ?? module));
  const scope: BootScope = { ...inputs, app, imports, ownerOf: (id) => graph.declarationOf(id) };
  const startable = startableReader(inputs);
  // The entry module's module-scope declarations, each by its graph declaration.
  const own = union.declarations.filter(
    (d) => !d.declaredIn && d.condition !== FALSE && isDeclaration(d.manifest) && (moduleOf(d.manifest) ?? module) === module,
  );
  const placedAs = new Map<string, string>(own.map((d) => [graph.declarationOf(nodeIdFor(d.manifest)), d.manifest.metadata!.name as string]));
  const ownStartables = own.filter((d) => startable(d.manifest));
  const injected = union.declarations.filter((d) => isInjectedDeclaration(d.manifest));
  // The accepted kinds of each view's reference places, read once.
  const placesRead = new WeakMap<ResourceManifest, ReadonlyMap<string, readonly string[]>>();
  const placesOf = (m: ResourceManifest) => {
    let found = placesRead.get(m);
    if (!found) {
      const options = { aliases: inputs.aliases, aliasesByModule: inputs.aliasesByModule as Map<string, AliasResolver> | undefined };
      placesRead.set(m, (found = new Map(referencePlacesOf(m, inputs.defs, options).map((p) => [p.path, p.kinds]))));
    }
    return found;
  };
  const presentAt = <T>(world: GraphWorld<T>, d: ConditionedDeclaration): T =>
    world.at({ condition: d.condition, holdings: [{ condition: d.condition, path: d.path }] });
  const reached = <T>(world: GraphWorld<T>, edge: HeldGraphEdge): BootNode<T>[] =>
    world.targets(edge).flatMap((t) => (t.to !== undefined && !world.logic.isFalse(t.held) ? [{ to: t.to, held: t.held }] : []));
  const side = <T>(world: GraphWorld<T>, named: BootEntrySide<T>["named"]): BootEntrySide<T> => ({
    logic: world.logic,
    items: items.map((item) => ({ entry: item.entry, held: world.at(item.at), frame: item.frame })),
    named,
    starts: (m) => {
      const declaration = byManifest.get(m);
      if (!declaration) throw new Error(`internal: the boot walk reads the starts of '${m.metadata?.name}', which is no declaration of the union.`);
      const out: BootStart<T>[] = [];
      for (const edge of graph.edgesOf(nodeIdFor(m))) {
        if (edge.declaration !== declaration || !controlEdge(edge.edge)) continue;
        const step = edge.from !== edge.owner;
        const frame = unionFrame(declaration, edge.keys);
        const nodes = reached(world, edge);
        if (
          edge.target.form === "entry" ||
          edge.edge.coReferrer ||
          edge.edge.scoped ||
          (edge.edge.alias === undefined && nodes.some((node) => !placedAs.has(graph.declarationOf(node.to))))
        ) {
          out.push({ name: edge.edge.toName, guarded: false, call: true, ...(step ? { step: true as const } : {}), nodes, held: world.at(edge), frame });
          continue;
        }
        const { reading } = edge;
        if (!reading) throw new Error(`internal: the start edge '${edge.edge.path}' of '${m.metadata?.name}' is read by no view.`);
        const entry = entryOf(edge.edge, placesOf(reading), step, slotKindRole(inputs.defs));
        out.push({ ...entry, guarded: !entry.call && guardedAt(reading, edge.edge.path), held: world.at(edge), frame });
      }
      return out;
    },
    startables: ownStartables.map((d) => ({ declaration: d.manifest, held: presentAt(world, d) })),
    placed: (id) => placedAs.get(id),
    injected: injected.map((d) => ({
      id: graph.declarationOf(nodeIdFor(d.manifest)),
      name: d.manifest.metadata?.name as string,
      held: presentAt(world, d),
    })),
    ungated: graph.edges.flatMap((edge) => {
      if (!controlEdge(edge.edge)) return [];
      const owner = graph.node(edge.owner)?.node;
      if (owner?.type === "resource" && (isModuleKind(owner.manifest.kind) || startable(owner.manifest))) return [];
      return reached(world, edge);
    }),
    declarationOf: (id) => graph.declarationOf(id),
    node: (id) => {
      const node = graph.node(id)?.node;
      return node?.type === "resource" ? { name: node.name, manifest: node.manifest } : undefined;
    },
    nodeEdges: (id) => graph.edgesOf(id).flatMap((edge) => (controlEdge(edge.edge) ? reached(world, edge) : [])),
  });
  const resolved = (outcome: { outcome: { status: string; declaration?: unknown } }): ResourceManifest | undefined =>
    outcome.outcome.status === "resolved" ? (outcome.outcome.declaration as ResourceManifest) : undefined;
  const writtenRead = new Map<ResourceManifest, ReturnType<typeof writtenEntries>>();
  const live = walkBootGraph(
    scope,
    side(graph.conditionWorld(), (name) =>
      names.inModule("declaredNodes", name, module).flatMap((found) => {
        const declaration = resolved(found);
        return declaration && found.condition !== FALSE ? [{ declaration, held: found.condition }] : [];
      }),
    ),
    writtenRead,
  );
  const atWitness = new Map<World, BootGraph<boolean>>();
  return {
    live,
    at: (witness) => {
      let found = atWitness.get(witness);
      if (!found) {
        found = walkBootGraph(
          scope,
          side(graph.witnessWorld(witness), (name) => {
            const declaration = resolved(names.inModuleAt("declaredNodes", name, module, undefined, witness));
            return declaration ? [{ declaration, held: true }] : [];
          }),
          writtenRead,
        );
        atWitness.set(witness, found);
      }
      return found;
    },
  };
}

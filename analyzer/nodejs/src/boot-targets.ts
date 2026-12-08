/**
 * The application's boot graph: the root `targets:` in order, and every
 * `Telo.Target` they reach, transitively and across imports, read from the
 * target's start slots — the reference slots whose every accepted kind is a
 * startable (`Telo.Runnable`, `Telo.Service`) and whose use transfers control.
 *
 * An instance starts at most once per kernel, so two reaches of one instance
 * are `TARGET_DUPLICATE` at the second, unless both pass through a
 * `Telo.Target` of a `lifecycle: shared` library, which every importer is meant
 * to name. The same walk tells which imported instances a boot path starts, by
 * the `<Alias>.<name>` a root expression reads them under.
 *
 * Browser-safe.
 */
import type { ResourceManifest } from "@telorun/sdk";
import type { AliasResolver } from "./alias-resolver.js";
import { buildCallGraph, nodeIdFor, referencePlacesOf } from "./call-graph.js";
import type { DefinitionRegistry } from "./definition-registry.js";
import { parseExportEntry } from "./flatten-for-analyzer.js";
import { isKindDocument } from "./kind-declaration.js";
import { moduleAliasScope } from "./module-alias-scope.js";
import { refSentinelTarget } from "./ref-sentinel-target.js";
import { isResolvedReference } from "./resolved-reference.js";
import type { ModuleDocuments } from "./module-documents.js";
import { DiagnosticSeverity, type AnalysisDiagnostic } from "./types.js";
import { printedKindOf } from "./kind-spelling.js";

const SOURCE = "telo-analyzer";
/** The built-in kind whose run starts its start slots' targets in order. */
const TARGET_KIND = "Telo.Target";
const STARTABLE_KINDS = new Set(["Telo.Runnable", "Telo.Service"]);
/** Re-export hops followed before giving up on a name. */
const MAX_EXPORT_HOPS = 32;

/** A module instance: the root's modules (`key` empty), an isolated import
 *  (`key` the alias path from the root) or a shared library (`shared:<name>`). */
interface Instance {
  readonly module: string;
  readonly key: string;
}

/** One place on a reach's way: the declaration holding the entry, and where. */
interface Frame {
  readonly manifest: ResourceManifest;
  readonly path: string;
}

interface Reached {
  readonly frames: readonly Frame[];
  readonly throughShared: boolean;
}

export interface BootTargets {
  /** The `<Alias>.<name>` of every imported instance a boot path starts, as a
   *  root expression reads it. */
  readonly startedImports: ReadonlySet<string>;
  readonly findings: readonly AnalysisDiagnostic[];
}

export interface BootTargetsInput {
  readonly manifests: readonly ResourceManifest[];
  readonly moduleDocuments: readonly ModuleDocuments[] | undefined;
  readonly defs: DefinitionRegistry;
  readonly aliases: AliasResolver | undefined;
  readonly aliasesByModule: ReadonlyMap<string, AliasResolver> | undefined;
  readonly rootModules: ReadonlySet<string>;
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

/** What a root boot entry names, or nothing for an inline invoke step (a
 *  call, never a start). */
function entryReference(entry: unknown): { name: string; alias?: string; guarded: boolean } | undefined {
  if (typeof entry === "string") return { name: entry, guarded: false };
  const sentinel = refSentinelTarget(entry);
  if (sentinel) return { name: sentinel.name, ...(sentinel.alias ? { alias: sentinel.alias } : {}), guarded: false };
  if (isResolvedReference(entry)) {
    return { name: entry.name, ...(entry.alias ? { alias: entry.alias } : {}), guarded: false };
  }
  if (entry && typeof entry === "object" && "ref" in entry) {
    const inner = entryReference((entry as { ref: unknown }).ref);
    return inner ? { ...inner, guarded: (entry as { when?: unknown }).when !== undefined } : undefined;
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

export function readBootTargets(input: BootTargetsInput): BootTargets {
  const { defs, aliases, aliasesByModule, rootModules } = input;
  const app = input.manifests.find(
    (m) => m.kind === "Telo.Application" && (moduleOf(m) === undefined || rootModules.has(moduleOf(m)!)),
  );
  const empty: BootTargets = { startedImports: new Set(), findings: [] };
  const targets = (app as { targets?: unknown } | undefined)?.targets;
  if (!app || !Array.isArray(targets)) return empty;
  const appModule = moduleOf(app) ?? (app.metadata?.name as string);

  const declarations = new Map<string, Map<string, ResourceManifest>>();
  const declare = (module: string, m: ResourceManifest) => {
    let byName = declarations.get(module);
    if (!byName) declarations.set(module, (byName = new Map()));
    if (!byName.has(m.metadata!.name as string)) byName.set(m.metadata!.name as string, m);
  };
  for (const m of input.manifests) {
    const module = moduleOf(m) ?? appModule;
    if (rootModules.has(module) && isDeclaration(m)) declare(module, m);
  }
  const libraries = new Map<string, { shared: boolean; exports: string[] }>();
  for (const doc of input.moduleDocuments ?? []) {
    for (const m of doc.manifests) {
      if (m.kind === "Telo.Library") {
        const list = (m as { exports?: { resources?: unknown } }).exports?.resources;
        libraries.set(doc.module, {
          shared: (m as { lifecycle?: unknown }).lifecycle === "shared",
          exports: [
            ...(Array.isArray(list) ? list.filter((e): e is string => typeof e === "string") : []),
            ...(doc.reexportedResources ?? []),
          ],
        });
      } else if (isDeclaration(m)) declare(doc.module, m);
    }
  }

  const scopeOf = (instance: Instance) =>
    rootModules.has(instance.module) ? (aliasesByModule?.get(instance.module) ?? aliases) : aliasesByModule?.get(instance.module);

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
    const module = scopeOf(from)?.moduleForAlias(alias);
    if (!module) return undefined;
    const key = libraries.get(module)?.shared ? `shared:${module}` : `${from.key}/${alias}`;
    return resolveExport({ module, key }, name, hops);
  };
  const resolve = (from: Instance, name: string, alias: string | undefined) =>
    alias !== undefined && alias !== "Self" ? resolveAlias(from, alias, name) : { instance: from, name };

  // The `<Alias>.<name>` each root import's exported instance is read under.
  const rootNames = new Map<string, string[]>();
  const idOf = (instance: Instance, name: string) => `${instance.key}\0${instance.module}\0${name}`;
  const root: Instance = { module: appModule, key: "" };
  for (const m of input.manifests) {
    if (m.kind !== "Telo.Import" || !rootModules.has(moduleOf(m) ?? appModule)) continue;
    const alias = m.metadata?.name as string | undefined;
    const module = alias ? scopeOf(root)?.moduleForAlias(alias) : undefined;
    if (!alias || !module) continue;
    for (const entry of libraries.get(module)?.exports ?? []) {
      const { name } = parseExportEntry(entry);
      const target = resolveAlias(root, alias, name);
      if (!target) continue;
      const id = idOf(target.instance, target.name);
      rootNames.set(id, [...(rootNames.get(id) ?? []), `${alias}.${name}`]);
    }
  }

  const kindOf = (m: ResourceManifest) =>
    moduleAliasScope(m.metadata, aliases, aliasesByModule)?.resolveKind(m.kind as string) ?? m.kind;

  /** The start slots of a target, in written order. */
  const startEntries = (m: ResourceManifest) => {
    const options = { aliases, aliasesByModule: aliasesByModule as Map<string, AliasResolver> | undefined };
    const accepted = new Map(referencePlacesOf(m, defs, options).map((p) => [p.path, p.kinds]));
    const graph = buildCallGraph([m], defs, { ...options, coReferrers: false, moduleCalls: false });
    const id = nodeIdFor(m);
    const out: { path: string; name: string; alias?: string; guarded: boolean }[] = [];
    for (const edge of graph.edgesFrom(id)) {
      if (edge.moduleCall || edge.coReferrer || edge.scoped || !edge.use.includes("call")) continue;
      const kinds = accepted.get(edge.path) ?? [];
      if (kinds.length === 0 || !kinds.every((k) => STARTABLE_KINDS.has(k))) continue;
      const alias = edge.alias;
      const name = alias !== undefined ? edge.toName.slice(alias.length + 1) : edge.toName.replace(/^Self\./, "");
      const holder = valueAt(m, edge.path.replace(/(\.[^.[\]]+|\[\d+\])$/, ""));
      const guarded = !!holder && typeof holder === "object" && "when" in holder && (holder as { when?: unknown }).when !== undefined;
      out.push({ path: edge.path, name, ...(alias !== undefined ? { alias } : {}), guarded });
    }
    return out;
  };

  const started = new Map<string, Reached>();
  const startedImports = new Set<string>();
  const findings: AnalysisDiagnostic[] = [];
  const reportAt = (frames: readonly Frame[]): Frame =>
    [...frames].reverse().find((f) => rootModules.has(moduleOf(f.manifest) ?? appModule)) ?? frames[0]!;
  const describe = (frame: Frame) => `${printedKindOf(frame.manifest)}/${frame.manifest.metadata?.name} '${frame.path}'`;
  const through = (frames: readonly Frame[], from: Frame) => {
    const beyond = frames.slice(frames.indexOf(from) + 1).map((f) => `${printedKindOf(f.manifest)}/${f.manifest.metadata?.name}`);
    return beyond.length > 0 ? ` through ${beyond.join(", ")}` : "";
  };
  const labelOf = (instance: Instance, name: string) =>
    rootNames.get(idOf(instance, name))?.[0] ?? (instance.key === "" ? name : `${instance.module}.${name}`);

  const visit = (instance: Instance, name: string, frames: readonly Frame[], guarded: boolean, shared: boolean, depth: number) => {
    const id = idOf(instance, name);
    const manifest = declarations.get(instance.module)?.get(name);
    const isTarget = manifest !== undefined && kindOf(manifest) === TARGET_KIND;
    const throughShared = shared || (isTarget && instance.key.startsWith("shared:"));
    const prior = started.get(id);
    if (prior) {
      if (prior.throughShared && throughShared) return;
      const at = reportAt(frames);
      const first = reportAt(prior.frames);
      findings.push({
        severity: DiagnosticSeverity.Warning,
        code: "TARGET_DUPLICATE",
        source: SOURCE,
        message:
          `${describe(at)} starts '${labelOf(instance, name)}', which ${describe(first)} already started` +
          `${through(prior.frames, first)}; ` +
          `an instance starts once, so this entry starts nothing. Remove one of the two.`,
        data: {
          resource: { kind: at.manifest.kind, name: at.manifest.metadata?.name },
          filePath: (at.manifest.metadata as { source?: string } | undefined)?.source,
          path: at.path,
        },
      });
      return;
    }
    if (!guarded) {
      started.set(id, { frames, throughShared });
      for (const n of rootNames.get(id) ?? []) startedImports.add(n);
    }
    // A cycle among targets is the reference-cycle refusal's; stop at it.
    if (!isTarget || depth > MAX_EXPORT_HOPS || frames.some((f) => f.manifest === manifest)) return;
    for (const entry of startEntries(manifest)) {
      const target = resolve(instance, entry.name, entry.alias);
      if (!target) continue;
      visit(target.instance, target.name, [...frames, { manifest, path: entry.path }], guarded || entry.guarded, throughShared, depth + 1);
    }
  };

  targets.forEach((entry, i) => {
    const ref = entryReference(entry);
    if (!ref) return;
    const target = resolve(root, ref.name, ref.alias);
    if (!target) return;
    visit(target.instance, target.name, [{ manifest: app, path: `targets[${i}]` }], ref.guarded, false, 0);
  });
  return { startedImports, findings };
}

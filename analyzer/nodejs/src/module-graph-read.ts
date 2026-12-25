import type {
  GraphLoadError,
  ImportEdge,
  LoadedFile,
  LoadedModule,
  ScopedImportEdge,
  UnloadedModules,
} from "./loaded-types.js";
import { isRefusedImport } from "./loader-expansion-refusals.js";
import type { ImportRequest, ImportTargetLoad } from "./manifest-loader.js";
import { moduleWalk } from "./module-origin.js";
import { reconcileModuleVersions, replacedImportFinding, type VersionReconciliation } from "./reconcile-module-versions.js";
import { scopedImportsOf, scopedMemberPath, type ScopedImportSite } from "./scoped-imports.js";
import type { AnalysisDiagnostic } from "./types.js";

/** What an entry loads, chosen from everything read to find it. */
export interface ModuleGraphRead {
  modules: Map<string, LoadedModule>;
  importEdges: Map<string, Map<string, ImportEdge>>;
  scopedImportEdges: Map<string, ScopedImportEdge[]>;
  unloaded: UnloadedModules;
  overrides: Map<string, string>;
  versionDiagnostics: AnalysisDiagnostic[];
  /** The failure of every import a loaded file writes. */
  errors: GraphLoadError[];
  /** The modules whose files are reported on: the loaded ones, and the target an
   *  import of a loaded file was refused for. In the order they were read. */
  reported: Map<string, LoadedModule>;
}

/** Reads an import's target, keeping it in `modules`, or answers why it is unusable. */
export type ReadImportTarget = (request: ImportRequest, modules: Map<string, LoadedModule>) => Promise<ImportTargetLoad>;

/** What became of the imports one file writes, under `imports:` or in its scopes. */
interface ImportFailures {
  errors: GraphLoadError[];
  /** The targets obtained and refused. */
  refused: string[];
}

/** A scoped import as read, once however often its holder's kind is chosen again. */
interface ScopedReading extends ImportFailures {
  /** The file writing it. */
  file: string;
  edge?: ScopedImportEdge;
}

const filesOf = (mod: LoadedModule): LoadedFile[] => [mod.owner, ...mod.partials];

/**
 * Read every module `entry` reaches and choose the versions it loads: every
 * module's `imports:` first, so a holder's kind resolves through its module's
 * whole import closure, then the scoped imports, whose targets are read in turn.
 *
 * Which fields of a holder hold scoped imports is its kind's to say, and that
 * kind may itself change version, so scoped imports are read through the versions
 * chosen so far and read again when the choice changes. One found once keeps
 * asking for its version, so this ends.
 */
export async function readModuleGraph(entry: LoadedModule, readTarget: ReadImportTarget): Promise<ModuleGraphRead> {
  return new ModuleGraphReader(entry, readTarget).read();
}

class ModuleGraphReader {
  private readonly rootSource: string;
  /** Everything read, in the order it was read; the edges as written. */
  private readonly modules: Map<string, LoadedModule>;
  private readonly importEdges = new Map<string, Map<string, ImportEdge>>();
  private readonly importFailures = new Map<string, ImportFailures>();
  private readonly scopedReadings = new Map<string, ScopedReading>();
  /** The scoped imports of every file as the current versions read them. */
  private readonly scopedByFile = new Map<string, Set<ScopedReading>>();
  private readonly walked: Set<string>;
  private readonly queue: LoadedModule[];

  constructor(
    entry: LoadedModule,
    private readonly readTarget: ReadImportTarget,
  ) {
    this.rootSource = entry.owner.source;
    this.modules = new Map([[this.rootSource, entry]]);
    this.walked = new Set([this.rootSource]);
    this.queue = [entry];
  }

  async read(): Promise<ModuleGraphRead> {
    let reconciliation: VersionReconciliation | undefined;
    const scanned = new Set<string>();
    for (;;) {
      for (let mod = this.queue.shift(); mod; mod = this.queue.shift()) {
        for (const file of filesOf(mod)) await this.readImports(file);
      }

      const next = this.reconcile();
      if (!reconciliation || !sameEntries(next.overrides, reconciliation.overrides)) {
        scanned.clear();
        this.scopedByFile.clear();
      }
      reconciliation = next;

      const found = this.scopedReadings.size;
      const scope = { modules: new Map(this.modules), importEdges: repointed(this.importEdges, next.overrides) };
      for (const source of [...this.walked]) {
        if (scanned.has(source)) continue;
        scanned.add(source);
        const mod = this.modules.get(source)!;
        for (const file of filesOf(mod)) {
          for (const site of scopedImportsOf(scope, mod, file.manifests)) await this.readScopedImport(file, site);
        }
      }
      if (this.scopedReadings.size === found) return this.chosen(reconciliation);
    }
  }

  private reconcile(): VersionReconciliation {
    return reconcileModuleVersions({
      rootSource: this.rootSource,
      modules: this.modules,
      importEdges: this.importEdges,
      scopedImportEdges: scopedEdgesOf(this.scopedReadings.values()),
    });
  }

  /** Read the imports of one file's `Telo.Import` documents. A failure is that
   *  import's alone, which gets no edge: the rest of the graph still loads. */
  private async readImports(file: LoadedFile): Promise<void> {
    const edges = new Map<string, ImportEdge>();
    const failures: ImportFailures = { errors: [], refused: [] };
    for (const [index, manifest] of file.manifests.entries()) {
      if (manifest?.kind !== "Telo.Import") continue;
      // Refused by the parse (`loader-expansion-refusals.ts`): read no further.
      if (isRefusedImport(manifest as unknown as Record<string, unknown>)) continue;
      const source = (manifest as { source?: string }).source;
      const alias = manifest.metadata?.name as string | undefined;
      if (!source || !alias) continue;
      const sourceLine = file.positions[index]?.sourceLine ?? 0;
      const edge = await this.readTargetOf({ fromSource: file.source, source, alias, sourceLine }, failures);
      if (edge) edges.set(alias, edge);
    }
    if (edges.size > 0) this.importEdges.set(file.source, edges);
    this.importFailures.set(file.source, failures);
  }

  private async readScopedImport(file: LoadedFile, site: ScopedImportSite): Promise<void> {
    const key = JSON.stringify([file.source, site.document, site.place]);
    let reading = this.scopedReadings.get(key);
    if (!reading) {
      reading = await this.scopedReading(file, site);
      this.scopedReadings.set(key, reading);
    }
    const inFile = this.scopedByFile.get(file.source);
    if (inFile) inFile.add(reading);
    else this.scopedByFile.set(file.source, new Set([reading]));
  }

  private async scopedReading(file: LoadedFile, site: ScopedImportSite): Promise<ScopedReading> {
    const reading: ScopedReading = { file: file.source, errors: [], refused: [] };
    const sourceLine = file.positions[site.document]?.sourceLine;
    const holder = { kind: site.holderKind, name: site.holders[0]!.name };
    const path = scopedMemberPath(site.place);
    for (const refusal of site.refusals) {
      reading.errors.push({
        url: file.source,
        fromSource: file.source,
        ...(site.alias !== undefined ? { alias: site.alias } : {}),
        ...(sourceLine !== undefined ? { sourceLine } : {}),
        reason: refusal.code === "BRANCH_POSITION_INVALID" ? "branch-position" : "repeat-outside-template",
        scope: { holder, path: `${path}.${refusal.place}` },
        error: new Error(refusal.message),
      });
    }
    const source = (site.member as { source?: unknown }).source;
    if (site.refusals.length > 0 || typeof source !== "string" || source === "" || site.alias === undefined) return reading;
    const edge = await this.readTargetOf({ fromSource: file.source, source, alias: site.alias, sourceLine }, reading, { holder, path });
    if (edge) {
      reading.edge = {
        ...edge,
        alias: site.alias,
        holders: site.holders,
        holderKind: site.holderKind,
        member: site.member as unknown as Record<string, unknown>,
        place: site.place,
        options: site.options,
      };
    }
    return reading;
  }

  /** The edge of an import whose target is usable, the target queued to be read
   *  in turn; otherwise its failure, recorded in `failures`. */
  private async readTargetOf(
    request: ImportRequest,
    failures: ImportFailures,
    scope?: GraphLoadError["scope"],
  ): Promise<ImportEdge | undefined> {
    const target = await this.readTarget(request, this.modules);
    if ("failure" in target) {
      failures.errors.push(scope ? { ...target.failure, scope } : target.failure);
      if (target.refused) failures.refused.push(target.refused.owner.source);
      return undefined;
    }
    const { module, identity } = target;
    const targetSource = module.owner.source;
    if (!this.walked.has(targetSource)) {
      this.walked.add(targetSource);
      this.queue.push(module);
    }
    return {
      targetSource,
      targetRef: request.source,
      targetModule: identity.name,
      targetNamespace: identity.namespace,
    };
  }

  /** Part everything read into what the chosen versions load and the rest. */
  private chosen(reconciliation: VersionReconciliation): ModuleGraphRead {
    const scopedImportEdges = scopedEdgesOf([...this.scopedByFile.values()].flatMap((readings) => [...readings]));
    const reaching = {
      modules: this.modules,
      importEdges: repointed(this.importEdges, reconciliation.overrides),
      scopedImportEdges: repointed(scopedImportEdges, reconciliation.overrides),
    };

    const modules = new Map<string, LoadedModule>();
    const importEdges = new Map<string, Map<string, ImportEdge>>();
    const scopedEdges = new Map<string, ScopedImportEdge[]>();
    const refused = new Set<string>();
    const errors: GraphLoadError[] = [];
    const versionDiagnostics: AnalysisDiagnostic[] = [];
    const report = (file: string, edges: Iterable<[string, ImportEdge]>, failures: Iterable<ImportFailures>): void => {
      for (const failure of failures) {
        errors.push(...failure.errors);
        for (const source of failure.refused) refused.add(source);
      }
      for (const [alias, edge] of edges) {
        const finding = replacedImportFinding(reconciliation, file, edge, alias);
        if (finding) versionDiagnostics.push(finding);
      }
    };
    // A partial two modules include is one file.
    const reportedFiles = { imports: new Set<string>(), scoped: new Set<string>() };
    for (const { source, edges } of moduleWalk(reaching, this.rootSource)) {
      const mod = this.modules.get(source)!;
      modules.set(source, mod);
      for (const { source: file } of filesOf(mod)) {
        if (reportedFiles[edges].has(file)) continue;
        reportedFiles[edges].add(file);
        if (edges === "imports") {
          const imports = reaching.importEdges.get(file);
          if (imports) importEdges.set(file, imports);
          report(file, this.importEdges.get(file) ?? [], [this.importFailures.get(file)!]);
        } else {
          const scoped = reaching.scopedImportEdges.get(file);
          if (scoped) scopedEdges.set(file, scoped);
          report(file, (scopedImportEdges.get(file) ?? []).map((edge) => [edge.alias, edge]), this.scopedByFile.get(file) ?? []);
        }
      }
    }

    const isUnloaded = (file: string) => !reportedFiles.imports.has(file);
    return {
      modules,
      importEdges,
      scopedImportEdges: scopedEdges,
      unloaded: {
        modules: selected(this.modules, (source) => !modules.has(source)),
        importEdges: selected(this.importEdges, isUnloaded),
        scopedImportEdges: selected(scopedImportEdges, isUnloaded),
      },
      overrides: new Map([...reconciliation.overrides].filter(([, winner]) => modules.has(winner))),
      versionDiagnostics,
      errors,
      reported: selected(this.modules, (source) => modules.has(source) || refused.has(source)),
    };
  }
}

function scopedEdgesOf(readings: Iterable<ScopedReading>): Map<string, ScopedImportEdge[]> {
  const byFile = new Map<string, ScopedImportEdge[]>();
  for (const { file, edge } of readings) {
    if (!edge) continue;
    const edges = byFile.get(file);
    if (edges) edges.push(edge);
    else byFile.set(file, [edge]);
  }
  return byFile;
}

/** `edges` with every one naming a replaced version pointing at the version
 *  loaded instead, the written ones untouched. */
function repointed(edges: Map<string, Map<string, ImportEdge>>, overrides: ReadonlyMap<string, string>): Map<string, Map<string, ImportEdge>>;
function repointed(edges: Map<string, ScopedImportEdge[]>, overrides: ReadonlyMap<string, string>): Map<string, ScopedImportEdge[]>;
function repointed(
  edges: Map<string, Map<string, ImportEdge> | ScopedImportEdge[]>,
  overrides: ReadonlyMap<string, string>,
): Map<string, Map<string, ImportEdge> | ScopedImportEdge[]> {
  const at = <E extends ImportEdge>(edge: E): E => ({ ...edge, targetSource: overrides.get(edge.targetSource) ?? edge.targetSource });
  return new Map(
    [...edges].map(([file, written]) => [
      file,
      Array.isArray(written) ? written.map(at) : new Map([...written].map(([alias, edge]) => [alias, at(edge)])),
    ]),
  );
}

function selected<V>(entries: ReadonlyMap<string, V>, keep: (key: string) => boolean): Map<string, V> {
  return new Map([...entries].filter(([key]) => keep(key)));
}

function sameEntries(a: ReadonlyMap<string, string>, b: ReadonlyMap<string, string>): boolean {
  return a.size === b.size && [...a].every(([key, value]) => b.get(key) === value);
}

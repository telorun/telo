import { findPositions } from "./diagnostic-location.js";
import { edgesFrom } from "./flatten-for-analyzer.js";
import { importResolutionDiagnostics } from "./import-resolution-diagnostics.js";
import type { LoadedGraph } from "./loaded-types.js";
import { remapMigratedPaths } from "./migrations/index.js";
import type { AnalysisDiagnostic } from "./types.js";

/**
 * Files whose static-analysis output is an unreliable cascade rather than a set
 * of independent defects:
 *
 * - every file of a module that **did not load as written** — one of its files
 *   carries a parse or loader finding — and of every module reaching it through
 *   `imports:` or a scoped `Telo.Import`, at any distance: what the module
 *   declares is not what its author wrote, so nothing read through it is sound;
 * - a file whose **import failed to resolve** has broken kind resolution, so it
 *   emits a wall of secondary `UNDEFINED_KIND` etc. for every use of the missing
 *   alias.
 *
 * The cause is reported by its own coded parse / import diagnostic (kept, always);
 * the *analysis* diagnostics of these files are what a host suppresses so it is
 * not buried. Every host computes this set from the one function, so the CLI,
 * the editor engine (whose diagnostics telo studio shows) and the kernel's
 * `check()` seam agree on exactly what is compromised.
 */
export function compromisedFiles(graph: LoadedGraph): Set<string> {
  const entrySource = graph.entry.owner.source;
  const files = new Set<string>();
  // An import target the loader refused is no module of the graph: its file alone.
  for (const d of graph.parseDiagnostics) {
    const f = (d.data as { filePath?: string } | undefined)?.filePath;
    if (f) files.add(f);
  }
  for (const source of modulesReachingAny(graph, files)) {
    const mod = graph.modules.get(source)!;
    for (const file of [mod.owner, ...mod.partials]) files.add(file.source);
  }
  for (const e of graph.errors) files.add(e.fromSource ?? entrySource);
  return files;
}

/** Every module holding one of `files`, and every module importing one of those. */
function modulesReachingAny(graph: LoadedGraph, files: ReadonlySet<string>): Set<string> {
  const reaching = new Set<string>();
  if (files.size === 0) return reaching;
  const importers = new Map<string, string[]>();
  for (const [source, mod] of graph.modules) {
    if ([mod.owner, ...mod.partials].some((file) => files.has(file.source))) reaching.add(source);
    for (const { targetSource } of edgesFrom(graph, source)) {
      const known = importers.get(targetSource);
      if (known) known.push(source);
      else importers.set(targetSource, [source]);
    }
  }
  for (const source of reaching) for (const importer of importers.get(source) ?? []) reaching.add(importer);
  return reaching;
}

/**
 * Assemble the complete diagnostic set for a loaded graph and partition it into
 * what to surface (`diagnostics`) and the compromised-file cascade held back
 * (`suppressed`) — the one presentation policy every host applies.
 *
 * `diagnostics` folds parse, migration, version-reconciliation, module-file,
 * metadata-stamp, import-resolution, and the *live* analysis diagnostics (those on
 * non-compromised files) into one list, in that order. `suppressed` carries the
 * analysis cascade dropped from compromised files, still available to a host
 * that wants to render it dimmed / as related information rather than hide it.
 *
 * A diagnostic's owning file is resolved via {@link findPositions} (resource
 * identity first), falling back to the raw `data.filePath` — which
 * `findPositions` cannot resolve for a file absent from `graph.modules` (e.g. a
 * refused import target) — then the entry source.
 *
 * Its callers are the CLI, the editor engine (whose diagnostics telo studio
 * shows) and the kernel's `check()` seam.
 */
export function assembleGraphDiagnostics(
  graph: LoadedGraph,
  analysisDiagnostics: AnalysisDiagnostic[],
): { diagnostics: AnalysisDiagnostic[]; suppressed: AnalysisDiagnostic[] } {
  const { live, suppressed } = partitionAnalysisDiagnostics(graph, analysisDiagnostics);
  return {
    diagnostics: [
      ...graph.parseDiagnostics,
      ...graph.migrationDiagnostics,
      ...graph.versionDiagnostics,
      ...graph.moduleFileDiagnostics,
      ...graph.metadataDiagnostics,
      ...importResolutionDiagnostics(graph),
      ...live,
    ],
    suppressed,
  };
}

/**
 * The analysis half of {@link assembleGraphDiagnostics}: each diagnostic's path
 * remapped to the author's file, then split into the `live` ones and the
 * cascade `suppressed` on compromised files.
 */
export function partitionAnalysisDiagnostics(
  graph: LoadedGraph,
  analysisDiagnostics: readonly AnalysisDiagnostic[],
): { live: AnalysisDiagnostic[]; suppressed: AnalysisDiagnostic[] } {
  const compromised = compromisedFiles(graph);
  const entrySource = graph.entry.owner.source;
  const live: AnalysisDiagnostic[] = [];
  const suppressed: AnalysisDiagnostic[] = [];
  // Analysis ran over the MIGRATED tree, while positions come from the raw
  // file. Remapping each `data.path` back through the driver's provenance
  // record is what keeps a squiggle on the author's own line after a key
  // rename — and what stops a fix among them writing across a parent's span.
  // A no-op when nothing in the graph was migrated.
  for (const d of remapMigratedPaths(graph, analysisDiagnostics)) {
    const rawFilePath = (d.data as { filePath?: string } | undefined)?.filePath;
    const file = findPositions(graph, d.data)?.file ?? rawFilePath ?? entrySource;
    (compromised.has(file) ? suppressed : live).push(d);
  }
  return { live, suppressed };
}

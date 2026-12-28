import {
  Loader,
  StaticAnalyzer,
  analyzeLoadedGraph,
  diagnosticFix,
  locateDiagnostic,
  type AnalysisDiagnostic,
  type DiagnosticData,
  type LoadedGraph,
  type ManifestSource,
} from "@telorun/analyzer";
import type { CheckDiagnostic, CheckDiagnosticSeverity, RuntimeCheckOptions, RuntimeCheckResult } from "@telorun/sdk";
import { nodeCelHandlers } from "./cel-handlers.js";
import { nodeHostVersions } from "./host-versions.js";
import { defaultTransportRegistry } from "./transports/transport-registry.js";

const SEVERITY_NAMES: Record<number, CheckDiagnosticSeverity> = {
  1: "error",
  2: "warning",
  3: "info",
  4: "hint",
};

/** Flatten an analyzer finding to the seam's plain-data shape. Severity becomes
 *  a name because the integer is an LSP protocol detail, and this contract is
 *  read by kernels that speak no LSP. An unlabelled severity is an error: the
 *  analyzer's own default, and the safe reading for a caller gating on it. */
function toCheckDiagnostic(diagnostic: AnalysisDiagnostic, graph: LoadedGraph): CheckDiagnostic {
  // The repair is read through the analyzer's accessor rather than by casting
  // `data`, so the stamp's shape stays owned by one module. `resource` / `path`
  // ride along because a repair replaces the value AT `path`; forwarding the
  // fix without its anchor gives a consumer something it cannot apply.
  const fix = diagnosticFix(diagnostic);
  const stamp = diagnostic.data as DiagnosticData | undefined;
  const range = locateDiagnostic(graph, diagnostic)?.range;
  return {
    code: String(diagnostic.code ?? ""),
    ...(typeof stamp?.rule === "string" ? { rule: stamp.rule } : {}),
    message: diagnostic.message,
    severity: SEVERITY_NAMES[diagnostic.severity ?? 1] ?? "error",
    ...(diagnostic.source !== undefined ? { source: diagnostic.source } : {}),
    ...(range ? { line: range.start.line, column: range.start.character } : {}),
    ...(stamp?.resource ? { resource: `${stamp.resource.kind}/${stamp.resource.name}` } : {}),
    ...(stamp?.path ? { path: stamp.path } : {}),
    ...(fix
      ? { fix: { replacement: fix.replacement, ...(fix.tag ? { tag: fix.tag } : {}) } }
      : {}),
  };
}

/**
 * `ctx.runtime.check` (`Runtime.Check`), as a checker process runs it: a fresh
 * loader over the asking kernel's resolution chain — its sources as the runtime
 * link mirrors them, highest priority first — so a check resolves an import
 * exactly as a run of the same manifest would. Fresh because a checked manifest
 * is often deliberately broken and has no business in a running kernel's cache.
 */
export async function checkManifest(
  sources: readonly ManifestSource[],
  source: string,
  options?: RuntimeCheckOptions,
): Promise<RuntimeCheckResult> {
  const loader = new Loader(defaultTransportRegistry().sources(), { celHandlers: nodeCelHandlers });
  for (const injected of [...sources].reverse()) loader.register(injected);

  let graph: LoadedGraph;
  try {
    // `migrate` unconditionally: this seam answers "does this manifest load
    // and check", and the runtime it stands in for reads a legacy spelling
    // through the same rewrite. A raw view is a round-trip editor's need, not
    // a supervisor's.
    graph = await loader.loadGraph(source, {
      desugarImports: options?.desugarImports ?? true,
      migrate: true,
    });
  } catch (err) {
    // A graph that would not load at all is an answer, not a failure of the
    // call. A failed IMPORT is not this case: the loader records it and loads
    // the rest, and it is reported below as the coded diagnostic `telo check`
    // reports.
    return { diagnostics: [], loadError: err instanceof Error ? err.message : String(err) };
  }

  // The analysis and the assembly `telo check` performs, so a caller reads
  // the same codes, messages and locations: the compromised-file cascade held
  // back, migrated paths remapped, every diagnostic located by the shared rule.
  // Every library the graph loads is judged by its own verdict, as `telo
  // check` reports it.
  const { diagnostics } = await analyzeLoadedGraph(graph, {
    analyzer: new StaticAnalyzer({ celHandlers: nodeCelHandlers }),
    hostVersions: nodeHostVersions(),
  });
  return { diagnostics: diagnostics.map((d) => toCheckDiagnostic(d, graph)) };
}

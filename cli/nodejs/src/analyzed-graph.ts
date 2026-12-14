import {
  AnalysisRegistry,
  analyzeLoadedGraph,
  isModuleKind,
  type AnalysisDiagnostic,
  type LoadedGraph,
} from "@telorun/analyzer";
import type { ResourceManifest } from "@telorun/sdk";
import * as path from "node:path";
import { verdictStoreFor } from "./dependency-verdict-store.js";
import { nodeHostVersions } from "@telorun/kernel";
import { cacheTargetFor, loadFreshGraph, openSession } from "./check-session.js";
import { resolveLocation, type Logger } from "./logger.js";
import { resolveManifestInput, type ManifestInput } from "./manifest-input.js";
import { output, type Output } from "./output.js";
import { EXIT_TEMPORARY } from "./exit-status.js";
import { diagnosticsStatus, failureStatus, isTemporaryFailure } from "./temporary-failure.js";

/** A manifest's graph, loaded and analyzed with nothing booted. */
export interface AnalyzedGraph {
  /** What the command was handed, resolved — a packaged executable included. */
  input: ManifestInput;
  entryPath: string;
  graph: LoadedGraph;
  /** The flattened set the analysis ran over. */
  manifests: ResourceManifest[];
  /** The registry that analysis filled. */
  registry: AnalysisRegistry;
  /** The entry's module doc in that set. */
  root: ResourceManifest | undefined;
  /** The analysis's error diagnostics. */
  errors: AnalysisDiagnostic[];
}

/** A manifest's graph, loaded and not analyzed. */
export type LoadedManifestGraph = Pick<AnalyzedGraph, "input" | "entryPath" | "graph">;

/**
 * Load `manifest`'s graph through the check session, as `telo check` does. A
 * graph that does not load — or a packaged executable that cannot be unpacked —
 * is refused here: its failures are printed on stderr, `process.exitCode` is
 * set, and the result is `undefined`.
 */
export async function loadCheckedGraph(
  manifest: string,
  log: Logger,
  out: Output = output(),
): Promise<LoadedManifestGraph | undefined> {
  let input: ManifestInput;
  try {
    input = await resolveManifestInput(manifest);
  } catch (err) {
    out.errLine(`${log.err.error("error")}  ${err instanceof Error ? err.message : String(err)}`);
    process.exitCode = failureStatus(err);
    return undefined;
  }
  const entryPath = input.entryPath;
  const target = cacheTargetFor(input);
  const session = openSession(target ? [target] : []);
  let graph: LoadedGraph;
  try {
    ({ graph } = await loadFreshGraph(entryPath, session, log));
  } catch (err) {
    // An entry that cannot be read at all, reported as `telo check` reports it.
    const sourceLine = (err as { sourceLine?: number }).sourceLine;
    const isUrl = entryPath.startsWith("http://") || entryPath.startsWith("https://");
    const at = isUrl ? entryPath : path.relative(process.cwd(), entryPath);
    out.errLine(
      `${at}${sourceLine !== undefined ? `:${sourceLine + 1}` : ""}  ${log.err.error("error")}  ` +
        (err instanceof Error ? err.message : String(err)),
    );
    process.exitCode = failureStatus(err);
    return undefined;
  }

  const loadFailures = [
    ...graph.errors.map((e) => e.error.message),
    ...graph.parseDiagnostics.map((d) => d.message),
  ];
  if (loadFailures.length > 0) {
    for (const message of loadFailures) out.errLine(`${log.err.error("error")}  ${message}`);
    const temporary =
      graph.parseDiagnostics.length === 0 &&
      graph.errors.every((e) => isTemporaryFailure(e.error));
    process.exitCode = temporary ? EXIT_TEMPORARY : 1;
    return undefined;
  }

  return { input, entryPath, graph };
}

/** {@link loadCheckedGraph}, then analyzed as `telo check` analyzes it. */
export async function loadAnalyzedGraph(
  manifest: string,
  log: Logger,
  out: Output = output(),
): Promise<AnalyzedGraph | undefined> {
  const loaded = await loadCheckedGraph(manifest, log, out);
  if (!loaded) return undefined;
  const { input, entryPath, graph } = loaded;
  // Library verdicts persist as `telo check` persists them; a describe-like
  // command is read-only toward the cache, so it only reads.
  const store = verdictStoreFor(input, false, log);
  const { manifests, registry, errors } = await analyzeLoadedGraph(graph, {
    hostVersions: nodeHostVersions(),
    ...(store ? { store } : {}),
  });
  const root = manifests.find(
    (m) =>
      isModuleKind(m.kind) &&
      (m.metadata as { source?: string } | undefined)?.source === graph.entry.owner.source,
  );
  return { input, entryPath, graph, manifests, registry, root, errors };
}

/** Print the refusals that keep `subject` from yielding `product`, each where
 *  it is written, and set `process.exitCode`. */
export function printRefusals(
  analyzed: AnalyzedGraph,
  refusals: readonly AnalysisDiagnostic[],
  log: Logger,
  subject: string,
  product: string,
  out: Output = output(),
): void {
  for (const d of refusals) {
    const at = resolveLocation(analyzed.graph, d, analyzed.entryPath);
    out.errLine(
      `${at ? `${at}  ` : ""}${log.err.error("error")}  ${d.message}${d.code ? `  ${log.err.dim(String(d.code))}` : ""}`,
    );
  }
  out.errLine(
    `\n${refusals.length} error${refusals.length === 1 ? "" : "s"} — the ${subject} does not load, so it has no ${product}.`,
  );
  process.exitCode = diagnosticsStatus(refusals, analyzed.graph.errors);
}

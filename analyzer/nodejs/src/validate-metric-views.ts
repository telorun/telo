import type { ResourceManifest } from "@telorun/sdk";
import { metricViewProblems } from "./metric-view.js";
import { DiagnosticSeverity, type AnalysisDiagnostic } from "./types.js";

const SOURCE = "telo-analyzer";

/**
 * `METRIC_VIEW_INVALID` — a root Application's `metrics.views[]` entry the
 * kernel cannot apply (`kernel/specs/metrics.md` §4): not exactly one
 * aggregation, explicit bucket boundaries that are not strictly increasing, an
 * aggregation a runtime instrument it selects cannot take, or a rename beside a
 * wildcard selector. The kernel refuses the same views at load
 * (`ERR_METRIC_VIEW_INVALID`) through the same reader.
 */
export function validateMetricViews(manifests: readonly ResourceManifest[]): AnalysisDiagnostic[] {
  const diagnostics: AnalysisDiagnostic[] = [];
  for (const manifest of manifests) {
    if (manifest.kind !== "Telo.Application") continue;
    const views = (manifest as { metrics?: { views?: unknown } }).metrics?.views;
    if (!Array.isArray(views)) continue;
    const name = (manifest.metadata as { name?: string } | undefined)?.name;
    const filePath = (manifest.metadata as { source?: string } | undefined)?.source;
    views.forEach((view, index) => {
      for (const problem of metricViewProblems(view)) {
        diagnostics.push({
          severity: DiagnosticSeverity.Error,
          code: "METRIC_VIEW_INVALID",
          source: SOURCE,
          message: `Telo.Application/${name ?? "(unnamed)"}: metrics.views[${index}] ${problem.message}.`,
          data: {
            resource: { kind: manifest.kind, name },
            filePath,
            path: `metrics.views[${index}].${problem.path}`,
          },
        });
      }
    });
  }
  return diagnostics;
}

import { fileURLToPath } from "node:url";
import { reportedDimensions, type NeedApplicationSite, type RequirementDimension } from "@telorun/analyzer";
import { loadNeedTable, type LoadedNeedTable } from "./load-need-table.js";
import type { Logger } from "./logger.js";
import { buildNeedsReport, type NeedsReportApplication } from "./needs-report.js";
import { outErrLine } from "./output.js";

/** The dimensions each reported application's `requiredWhen` is keyed by. */
export type ApplicationDimensions = Map<NeedsReportApplication, readonly RequirementDimension[]>;

/** The location of a child's own manifest, loadable as a command's argument. */
function locationOf(rootSource: string): string {
  return rootSource.startsWith("file://") ? fileURLToPath(rootSource) : rootSource;
}

/** The source a resource writes at the field holding its child application's, when a literal. */
function literalSource(site: NeedApplicationSite): string | undefined {
  if (site.field === undefined) return undefined;
  const value = (site.manifest as Record<string, unknown>)[site.field];
  return typeof value === "string" ? value : undefined;
}

/**
 * The child applications `loaded`'s resources run, each read as the application it
 * is: its needs from its own need table. A child whose source is computed is only
 * known when it starts, so it is listed with no needs. A child that does not load
 * refuses the report, printed as any other refusal; the result is then `undefined`.
 */
export async function reportApplications(
  loaded: LoadedNeedTable,
  log: Logger,
  dimensions: ApplicationDimensions = new Map(),
  reading: readonly string[] = [loaded.graph.rootSource],
): Promise<NeedsReportApplication[] | undefined> {
  const out: NeedsReportApplication[] = [];
  for (const site of loaded.table.applicationSites) {
    const path = site.path.join(".");
    const source = literalSource(site);
    const module = loaded.graph.modules.get(site.module);
    let load;
    for (const file of module ? [module.owner, ...module.partials] : []) {
      load =
        loaded.graph.applicationSources?.get(file.source)?.get(source ?? "") ??
        loaded.graph.moduleApplicationSources?.get(file.source)?.get(source ?? "");
      if (load) break;
    }
    if (source === undefined || !load) {
      out.push({ path, needs: [] });
      continue;
    }
    if ("failure" in load) {
      outErrLine(`${log.err.error("error")}  child application '${path}' (${source}) does not load: ${load.failure.error.message}`);
      process.exitCode = 1;
      return undefined;
    }
    const location = load.graph.rootSource;
    const child = await loadNeedTable(locationOf(location), log, "needs report");
    if (!child) return undefined;
    const report = buildNeedsReport(child.graph, child.table, child.needType, child.requirements, child.dimensions);
    const entry: NeedsReportApplication = { path, needs: report.needs };
    dimensions.set(entry, child.dimensions);
    if (child.dimensions.length > 0) entry.dimensions = reportedDimensions(child.dimensions);
    // A child that runs itself again is listed once, never followed around.
    if (!reading.includes(location)) {
      const nested = await reportApplications(child, log, dimensions, [...reading, location]);
      if (!nested) return undefined;
      if (nested.length > 0) entry.applications = nested;
    }
    out.push(entry);
  }
  return out;
}

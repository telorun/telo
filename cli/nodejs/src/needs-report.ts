import {
  needFeatures,
  needParametersWithDefaults,
  needVersionRange,
  reportedDimensions,
  type Assignment,
  type InputRequirements,
  type LoadedGraph,
  type ReportedDimension,
  type RequirementDimension,
  type NeedTable,
  type NeedEnvironmentEntry,
  type NeedTypeShape,
} from "@telorun/analyzer";
import { isModulePathSentinel, normalizeModulePath } from "@telorun/templating";
import * as path from "path";
import { fileURLToPath } from "url";

/**
 * THE NEEDS REPORT — every need a root application reads from the environment,
 * with nothing booted: what an operator provisions before starting it. Fields
 * are added within a `reportVersion`; a field changing meaning is a new version.
 */
export interface NeedsReport {
  reportVersion: 1;
  /** The dimensions a need's `requiredWhen` is keyed by, each with its values
   *  and the environment variables its value is read from. */
  dimensions: ReportedDimension[];
  needs: NeedsReportEntry[];
  /** The child applications the application's resources run, each by its path
   *  as the host's `apps/<path>` state directory spells it, with the needs it
   *  reads from the environment as an application of its own. */
  applications: NeedsReportApplication[];
}

export interface NeedsReportApplication {
  path: string;
  needs: NeedsReportEntry[];
  /** The dimensions the child's needs are required by; absent when it has none. */
  dimensions?: ReportedDimension[];
  /** The child's own child applications, by their path beneath it; absent when it runs none. */
  applications?: NeedsReportApplication[];
}

export interface NeedsReportEntry {
  /** The need path: its name beneath each importer's alias. */
  path: string;
  /** Location of the module declaring the need. */
  declaredBy: string;
  type: { module: string; name: string };
  /** The version range the need states, or null. */
  version: string | null;
  /** The features the need asks for. */
  features: string[];
  /** As the need states them, with its type's schema defaults filled in; a
   *  `!module-path` as its module-root-relative path, `./icon.png`. */
  parameters: unknown;
  optional: boolean;
  /** True when some configuration of the application requires the need. */
  required: boolean;
  /** The configurations requiring it, as partial assignments keyed by
   *  dimension; absent when it is required in every configuration or none. */
  requiredWhen?: Assignment[];
  fields: Record<
    string,
    { env: string; envSource: "bound" | "derived"; required: boolean; sensitive: boolean }
  >;
}

export function buildNeedsReport(
  graph: LoadedGraph,
  table: NeedTable,
  needType: (kind: string) => NeedTypeShape | undefined,
  requirements: InputRequirements,
  dimensions: readonly RequirementDimension[],
): NeedsReport {
  return {
    reportVersion: 1,
    dimensions: reportedDimensions(dimensions),
    needs: table.environment.map((entry) => reportEntry(graph, entry, needType, requirements)),
    applications: [],
  };
}

function reportEntry(
  graph: LoadedGraph,
  entry: NeedEnvironmentEntry,
  needType: (kind: string) => NeedTypeShape | undefined,
  requirements: InputRequirements,
): NeedsReportEntry {
  const path = entry.path.join(".");
  const requirement = requirements.inputs.find((input) => input.block === "needs" && input.name === path);
  const type = entry.need.type ?? entry.need.kind;
  const fields: NeedsReportEntry["fields"] = {};
  for (const [name, field] of Object.entries(entry.fields ?? {})) {
    fields[name] = {
      env: field.env,
      envSource: field.envSource,
      required: field.required,
      sensitive: field.sensitive,
    };
  }
  return {
    path,
    declaredBy: moduleLocation(graph, entry.declaredBy),
    type: {
      // A type no module document declares is the kernel's: its canonical module name.
      module:
        entry.typeModule !== undefined ? moduleLocation(graph, entry.typeModule) : type.slice(0, type.indexOf(".")),
      name: type.slice(type.indexOf(".") + 1),
    },
    version: needVersionRange(entry.need)?.raw ?? null,
    features: needFeatures(entry.need),
    parameters: withModulePaths(
      needParametersWithDefaults(entry.need.type ? needType(entry.need.type) : undefined, entry.need.parameters),
    ),
    optional: entry.need.optional,
    required: requirement?.required ?? true,
    ...(requirement?.requiredWhen ? { requiredWhen: [...requirement.requiredWhen] } : {}),
    fields,
  };
}

/** Each `!module-path` in `value` as the module-root-relative path it names,
 *  prefixed `./`; a path the grammar refuses was refused before the report. */
function withModulePaths(value: unknown): unknown {
  if (isModulePathSentinel(value)) {
    const { path: relative } = normalizeModulePath(value.source);
    return `./${relative ?? value.source.trim()}`;
  }
  if (Array.isArray(value)) return value.map(withModulePaths);
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, withModulePaths(item)]));
  }
  return value;
}

/**
 * Where a module lives, independent of its version: a registry or URL location
 * with no `@<version>` and no `#<pin>`, or — for a module on the filesystem —
 * its POSIX path relative to the root manifest's directory, prefixed `./`, a
 * module's `telo.yaml` named by its directory as an import names it.
 */
export function moduleLocation(graph: LoadedGraph, key: string): string {
  const requested = graph.modules.get(key)?.owner.requestedUrl ?? key;
  const local = localPath(key);
  if (local === undefined) return withoutVersion(requested);
  const rootDir = path.dirname(localPath(graph.rootSource) ?? graph.rootSource);
  let relative = path.relative(rootDir, local).split(path.sep).join("/");
  if (path.posix.basename(relative) === "telo.yaml") relative = path.posix.dirname(relative);
  return relative === "." || relative === "" ? "./" : `./${relative}`;
}

function localPath(source: string): string | undefined {
  if (source.startsWith("file://")) return fileURLToPath(source);
  return path.isAbsolute(source) ? source : undefined;
}

function withoutVersion(location: string): string {
  const hash = location.indexOf("#");
  const unpinned = hash === -1 ? location : location.slice(0, hash);
  const lastSlash = unpinned.lastIndexOf("/");
  const at = unpinned.indexOf("@", lastSlash + 1);
  return at === -1 ? unpinned : unpinned.slice(0, at);
}

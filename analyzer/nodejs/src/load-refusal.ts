import { collectFilePositions } from "./diagnostic-location.js";
import { FindingOrder } from "./finding-order.js";
import { importFailureDiagnostics } from "./import-resolution-diagnostics.js";
import { libraryMigrationDiagnostics, withLibraryMigrationsApplied } from "./library-migrations/report.js";
import type { GraphLoadError, LoadedGraph } from "./loaded-types.js";
import { runtimeCodeOf } from "./load-refusal-code.js";
import { METADATA_RESERVED_FIELD } from "./metadata-stamps.js";
import { SCHEMA_NESTING_EXCEEDED } from "./schema-validation.js";
import { describeModuleSource } from "./nested-module-origin.js";
import { RuntimeError, type ResourceManifest } from "@telorun/sdk";
import { DiagnosticSeverity, type AnalysisDiagnostic } from "./types.js";
import { isNeedTableDiagnostic } from "./validate-needs.js";
import { PORT_LOCAL_BIND_EXPOSED, PORT_LOOPBACK_BIND } from "./validate-port-binds.js";

/**
 * How a kernel refuses a load, decided from the loaded graph and what its
 * analysis found — the one rule every kernel applies, so a manifest is refused
 * with the same code, message and carried findings whichever kernel loads it.
 * A static code is raised under `runtimeCodeOf`'s answer at every group.
 * Browser-safe: the result is data, and the kernel raises it as its own error.
 */

/** A refusal of a need, raised under its runtime code. */
export interface NeedRefusal {
  runtimeCode: string;
  message: string;
  filePath?: string;
  path: string;
  resource?: { kind: string; name: string };
}

/** One finding a refusal carries: a diagnostic, under `code` when the refusal
 *  raises it under another code than its own, or a need refusal. */
export type CarriedFinding = { diagnostic: AnalysisDiagnostic; code?: string } | { need: NeedRefusal };

export interface LoadRefusal {
  /** The code the refusal is raised under. */
  code: string;
  message: string;
  carried: CarriedFinding[];
}

/** What the rule asks of the kernel between its groups. */
export interface LoadRefusalHost {
  /** Between the parse group and the version conflicts: the module artifacts. */
  buildModuleArtifacts(): void;
  /** After the module-file group: registers the graph and returns its flattened
   *  manifests and the entry's module document. A named shape nested past the depth a
   *  validation follows joins the graph's parse findings there. */
  register(): { manifests: readonly ResourceManifest[]; rootModuleDocument: ResourceManifest | undefined };
  /** After the root-module group: the analysis of the registered graph. */
  analyze(): readonly AnalysisDiagnostic[] | Promise<readonly AnalysisDiagnostic[]>;
}

const MANIFEST_VALIDATION_FAILED = "ERR_MANIFEST_VALIDATION_FAILED";
const PORT_BIND_CODES: ReadonlySet<string> = new Set([PORT_LOOPBACK_BIND, PORT_LOCAL_BIND_EXPOSED]);
const MIGRATION_FAILED = "MIGRATION_FAILED";
const MANIFEST_READ_FAILED = "ERR_MANIFEST_READ_FAILED";

/**
 * The refusal of a load of `graph` from `entryUrl`, or `undefined` when it
 * loads, by the first group that refuses, in order: (1) the import failures;
 * (2) the parse and coded loader findings; the module artifacts are built;
 * (3) the version conflicts; (4) the module-file findings; the graph is
 * registered; (5) the named shapes registration refused; (6) an entry that is
 * a library; the analysis runs; a failed library migration; (7) the metadata
 * stamps; (8) the validations that could not finish; (9) the analysis's
 * need-table findings, as their twins; (10) the bind findings, as their twins;
 * each of the last five beside every other error the analysis found; (11) the
 * analysis's errors.
 */
export async function loadRefusal(
  graph: LoadedGraph,
  entryUrl: string,
  host: LoadRefusalHost,
): Promise<LoadRefusal | undefined> {
  if (graph.errors.length > 0) return importFailureRefusal(graph.errors, graph.entry.owner.source);
  // A YAML parse failure yields a mangled tree: fatal before any controller sees it.
  const unparsed = parseFindingsRefusal(graph);
  if (unparsed) return unparsed;
  host.buildModuleArtifacts();
  // A same-major hoist is advisory; an incompatible major would silently run the wrong one.
  const conflicts = graph.versionDiagnostics.filter((d) => d.code === "MODULE_VERSION_CONFLICT");
  if (conflicts.length > 0) {
    return {
      code: MANIFEST_VALIDATION_FAILED,
      message: conflicts.map((d) => d.message).join("\n"),
      carried: conflicts.map((diagnostic) => ({ diagnostic })),
    };
  }
  if (graph.moduleFileDiagnostics.length > 0) return fileFindingsRefusal(graph, graph.moduleFileDiagnostics);
  const { manifests, rootModuleDocument } = host.register();
  const deepShapes = parseFindingsRefusal(graph);
  if (deepShapes) return deepShapes;
  if (rootModuleDocument?.kind === "Telo.Library") {
    return {
      code: MANIFEST_VALIDATION_FAILED,
      message: `Root manifest '${entryUrl}' is a Telo.Library. Only Telo.Application manifests can be run directly — libraries are imported via Telo.Import.`,
      carried: [],
    };
  }
  // A node a library migration failed on is left as written: the findings
  // beneath it are held back, as `telo check` holds them back.
  const errors = withLibraryMigrationsApplied(graph, await host.analyze()).filter(
    (d) => d.severity === DiagnosticSeverity.Error,
  );
  const migrationRefusal = migrationFailureRefusal(graph, errors);
  if (migrationRefusal) return migrationRefusal;
  const stamps = [...graph.metadataDiagnostics, ...errors.filter((d) => d.code === METADATA_RESERVED_FIELD)];
  if (stamps.length > 0) {
    return ownCodeRefusal(graph, manifests, METADATA_RESERVED_FIELD, stamps, errors.filter((d) => d.code !== METADATA_RESERVED_FIELD));
  }
  // A validation that could not finish holds no verdict on its value.
  const unfinished = errors.filter((d) => d.code === SCHEMA_NESTING_EXCEEDED);
  if (unfinished.length > 0) {
    return ownCodeRefusal(graph, manifests, SCHEMA_NESTING_EXCEEDED, unfinished, errors.filter((d) => d.code !== SCHEMA_NESTING_EXCEEDED));
  }
  // A load refused for a need-table problem reports its twins beside every other
  // error, rather than the analysis's aggregate — whatever configurations the
  // analysis holds each in.
  const analysed = errors.filter(isNeedTableDiagnostic);
  if (analysed.length > 0) {
    return needRefusal(
      analysed.map((diagnostic) => ({ diagnostic, code: runtimeCodeOf(String(diagnostic.code)) })),
      errors.filter((d) => !isNeedTableDiagnostic(d)),
    );
  }
  // A bind endpoint's address against its port's exposure, as its twins beside
  // every other error.
  const binds = errors.filter((d) => PORT_BIND_CODES.has(String(d.code)));
  if (binds.length > 0) {
    const [first] = new FindingOrder(manifests, collectFilePositions(graph)).sort(binds);
    return ownCodeRefusal(graph, manifests, String(first!.code), binds, errors.filter((d) => !PORT_BIND_CODES.has(String(d.code))));
  }
  if (errors.length > 0) {
    return {
      code: MANIFEST_VALIDATION_FAILED,
      message: "Manifest validation failed",
      carried: errors.map((diagnostic) => ({ diagnostic })),
    };
  }
  return undefined;
}

/**
 * The refusal of import failures: one error carrying every import's diagnostic
 * as `telo check` reports it, headed by the first failure's own message. Its
 * code is the first failure's own when its error is a Telo `RuntimeError`,
 * else the twin of that diagnostic's code — a platform error's code
 * (`ERR_INVALID_FILE_URL_HOST`) is not Telo's. Also what an import no load
 * walked is refused with; `entrySource` is the file a failure with no
 * `fromSource` is reported against.
 */
export function importFailureRefusal(errors: readonly GraphLoadError[], entrySource: string): LoadRefusal {
  const [first] = errors;
  if (!first) throw new Error("importFailureRefusal called with no import failure");
  const diagnostics = importFailureDiagnostics(errors, entrySource);
  return {
    code: first.error instanceof RuntimeError ? first.error.code : runtimeCodeOf(String(diagnostics[0]!.code)),
    message: first.error.message,
    carried: diagnostics.map((diagnostic) => ({ diagnostic })),
  };
}

/**
 * The refusal of an entry module that could not be read, so no graph was loaded:
 * `error`'s own message, under its own code when it is a Telo `RuntimeError`, else
 * `ERR_MANIFEST_READ_FAILED` — a platform error's code (`ENOENT`) is not Telo's.
 * Only what reading the entry's own files threw is handed here.
 */
export function entryFailureRefusal(error: unknown): LoadRefusal {
  return {
    code: error instanceof RuntimeError ? error.code : MANIFEST_READ_FAILED,
    message: error instanceof Error ? error.message : String(error),
    carried: [],
  };
}

/** Every `MIGRATION_FAILED` of `graph`, raised as `ERR_MIGRATION_FAILED` beside
 *  `others`; `undefined` when no migration failed. */
export function migrationFailureRefusal(
  graph: LoadedGraph,
  others: readonly AnalysisDiagnostic[],
): LoadRefusal | undefined {
  const failed = libraryMigrationDiagnostics(graph).filter((d) => d.code === MIGRATION_FAILED);
  if (failed.length === 0) return undefined;
  const code = runtimeCodeOf(MIGRATION_FAILED);
  const carried: CarriedFinding[] = [
    ...failed.map((diagnostic) => ({ diagnostic, code })),
    ...others.map((diagnostic) => ({ diagnostic })),
  ];
  return { code, message: carried.map(codedLine).join("\n"), carried };
}

/** A need refusal: one the environment read makes, or an analysis need-table
 *  finding carried as its own diagnostic under its runtime code. */
export type NeedFinding = NeedRefusal | { diagnostic: AnalysisDiagnostic; code: string };

/** Need refusals raised together with `others`, each line naming its own code —
 *  the refusal's code is only the first's. */
export function needRefusal(refusals: readonly NeedFinding[], others: readonly AnalysisDiagnostic[]): LoadRefusal {
  const [first] = refusals;
  if (!first) throw new Error("needRefusal called with no refusal");
  const carried: CarriedFinding[] = [
    ...refusals.map((r): CarriedFinding => ("diagnostic" in r ? r : { need: r })),
    ...others.map((diagnostic) => ({ diagnostic })),
  ];
  return { code: "diagnostic" in first ? first.code : first.runtimeCode, message: carried.map(codedLine).join("\n"), carried };
}

/** `found`, raised under the runtime twin of `code` with each finding naming its
 *  file, beside `others`. */
function ownCodeRefusal(
  graph: LoadedGraph,
  manifests: readonly ResourceManifest[],
  code: string,
  found: readonly AnalysisDiagnostic[],
  others: readonly AnalysisDiagnostic[],
): LoadRefusal {
  const sorted = new FindingOrder(manifests, collectFilePositions(graph)).sort(found);
  return {
    code: runtimeCodeOf(code),
    message: sorted.map((d) => `${located(graph, d)}${d.message}`).join("\n"),
    carried: [
      ...sorted.map((diagnostic) => ({ diagnostic, code: runtimeCodeOf(String(diagnostic.code)) })),
      ...others.map((diagnostic) => ({ diagnostic })),
    ],
  };
}

/** The refusal of `graph`'s parse findings, none when it has none: a schema nested
 *  past the depth a validation follows is raised under its own runtime code, beside
 *  every other finding. Also what a library no load walked is refused with. */
export function parseFindingsRefusal(graph: LoadedGraph): LoadRefusal | undefined {
  const diagnostics = graph.parseDiagnostics;
  if (diagnostics.length === 0) return undefined;
  const deep = diagnostics.filter((d) => d.code === SCHEMA_NESTING_EXCEEDED);
  if (deep.length === 0) return fileFindingsRefusal(graph, diagnostics);
  return {
    code: runtimeCodeOf(SCHEMA_NESTING_EXCEEDED),
    message: deep.map((d) => `${located(graph, d)}${d.message}`).join("\n"),
    carried: [
      ...deep.map((diagnostic) => ({ diagnostic, code: runtimeCodeOf(SCHEMA_NESTING_EXCEEDED) })),
      ...diagnostics.filter((d) => d.code !== SCHEMA_NESTING_EXCEEDED).map((diagnostic) => ({ diagnostic })),
    ],
  };
}

/** Findings that each name their file, refused as one validation failure. */
function fileFindingsRefusal(graph: LoadedGraph, diagnostics: readonly AnalysisDiagnostic[]): LoadRefusal {
  return {
    code: MANIFEST_VALIDATION_FAILED,
    message: diagnostics.map((d) => `${located(graph, d)}${d.message}`).join("\n"),
    carried: diagnostics.map((diagnostic) => ({ diagnostic })),
  };
}

/** `<module source>: ` for a diagnostic naming its file, else nothing. */
function located(graph: LoadedGraph, d: AnalysisDiagnostic): string {
  const filePath = (d.data as { filePath?: string } | undefined)?.filePath;
  return filePath ? `${describeModuleSource(graph, filePath)}: ` : "";
}

/** `<file>: <message> (<code>)`, each part present when the finding has it. */
function codedLine(finding: CarriedFinding): string {
  if ("need" in finding) {
    const { need } = finding;
    return `${need.filePath ? `${need.filePath}: ` : ""}${need.message} (${need.runtimeCode})`;
  }
  const { diagnostic } = finding;
  const filePath = (diagnostic.data as { filePath?: string } | undefined)?.filePath;
  const code = finding.code ?? (diagnostic.code !== undefined ? String(diagnostic.code) : undefined);
  return `${filePath ? `${filePath}: ` : ""}${diagnostic.message}${code ? ` (${code})` : ""}`;
}

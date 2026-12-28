import type {
  AnalysisDiagnostic,
  DiagnosticFix,
  LibraryMigrationDiagnosticData,
  LoadedGraph,
} from "@telorun/analyzer";
import { DiagnosticSeverity, describeModuleSource, diagnosticFix, locateDiagnostic } from "@telorun/analyzer";
import {
  describeBlockedGroup,
  groupBlockedResources,
  type RuntimeDiagnostic,
} from "@telorun/kernel";
import * as path from "path";
import { fileURLToPath } from "url";
import { output } from "./output.js";

/** Render a manifest source for display: a local `file://` URL (how the loader
 *  canonicalizes on-disk manifests) becomes a CWD-relative path, a real remote
 *  URL (`http(s)://`) is kept absolute, and a bare path is made relative.
 *
 *  A `file://` URL that names no path ON THIS HOST renders as the URL, which is
 *  what the remote branch below already does. `fileURLToPath` THROWS rather than
 *  returning null, and on Windows it throws for any file URL without a drive
 *  letter — so `file:///app/telo.yaml`, perfectly ordinary from a Linux-authored
 *  manifest or a container path, took down the whole formatter. Nothing is
 *  swallowed: this function only prettifies a source for display, the raw URL is
 *  the honest rendering when it cannot be shortened, and the caller's actual
 *  diagnostic — the thing the user needs — survives instead of being replaced by
 *  an ERR_INVALID_FILE_URL_PATH from the code trying to report it. */
export function displaySourcePath(raw: string): string {
  if (raw.startsWith("file://")) {
    try {
      return path.relative(process.cwd(), fileURLToPath(raw));
    } catch {
      return raw;
    }
  }
  if (raw.includes("://")) return raw;
  return path.relative(process.cwd(), raw);
}

/** Resolve a diagnostic's manifest site to `file:line:col`. `d` is an analyzer
 *  diagnostic, or a `RuntimeDiagnostic.origin` rebuilt into one — located by
 *  the analyzer's `locateDiagnostic`, the rule the editor engine and the
 *  kernel's `check()` seam also use, so `run`, `check`, the editor and a
 *  module asking the seam agree on where an error is. That rule does more than
 *  a direct field-path lookup: it walks parent paths when the leaf is absent
 *  from the index (a `imports.Foo.source` failure lands on `imports.Foo`) and
 *  prefers the entry's key over its value.
 *
 *  Undefined when nothing located it — a diagnostic whose resource is synthetic
 *  and whose file matches no graph source. A pointer to line 1 would be worse
 *  than none: it sends the reader somewhere the error is not. */
export function resolveLocationParts(
  graph: LoadedGraph,
  d: AnalysisDiagnostic,
  fallbackSource: string,
): { file: string; line: number; column: number } | undefined {
  const located = locateDiagnostic(graph, d);
  if (!located) return undefined;
  // 1-based for display; the analyzer's own range is 0-based.
  // A module shipped inside another's artifact is named by its parent as
  // written, never by the digest identity it was loaded under.
  // A file outside the graph — a child application's — is named by the diagnostic itself.
  const written = (d.data as { filePath?: unknown } | undefined)?.filePath;
  const source = located.file ?? (typeof written === "string" ? written : fallbackSource);
  const described = describeModuleSource(graph, source);
  return {
    file: described !== source ? described : displaySourcePath(source),
    line: located.range.start.line + 1,
    column: located.range.start.character + 1,
  };
}

export function resolveLocation(
  graph: LoadedGraph,
  d: AnalysisDiagnostic,
  fallbackSource: string,
): string | undefined {
  const parts = resolveLocationParts(graph, d, fallbackSource);
  return parts && `${parts.file}:${parts.line}:${parts.column}`;
}

/** What a diagnostic's line ends with: the violated rule's own name, where it is about one, then the code, which stays the last word. */
export function codeSuffix(d: { readonly rule?: string; readonly code?: string }, dim: (text: string) => string): string {
  return [d.rule, d.code].map((name) => (name ? `  ${dim(name)}` : "")).join("");
}

/** An analysis diagnostic's severity as `telo check` prints and reports it. */
export type JsonSeverity = "error" | "warning" | "info" | "hint";

function severityOf(d: AnalysisDiagnostic): JsonSeverity {
  const severity = d.severity ?? DiagnosticSeverity.Warning;
  if (severity <= DiagnosticSeverity.Error) return "error";
  if (severity === DiagnosticSeverity.Information) return "info";
  if (severity === DiagnosticSeverity.Hint) return "hint";
  return "warning";
}

/** Where `telo migrate` is pointed to apply a library migration to the module
 *  owning `modulePath`: the entry's own file as given, another module by its
 *  directory when its owner is a `telo.yaml`. */
function migrateTargetOf(modulePath: string, graph: LoadedGraph): string {
  const shown = displaySourcePath(modulePath);
  if (modulePath === graph.rootSource || shown.includes("://")) return shown;
  return path.basename(shown) === "telo.yaml" ? path.dirname(shown) || "." : shown;
}

/** One diagnostic as `-o json` reports it. The shape is the machine contract
 *  that replaces parsing the prose form: `code` is what a caller branches on,
 *  and the location is pre-resolved because deriving it needs the loaded graph,
 *  which the consumer does not have. */
export interface JsonDiagnostic {
  file: string;
  line: number;
  column: number;
  severity: JsonSeverity;
  code?: string;
  /** The `code` of the kind's own rule the diagnostic is about. */
  rule?: string;
  message: string;
  /** `<kind>/<name>` of the resource the diagnostic is pinned to. */
  resource?: string;
  /** Dotted path of the offending value within that resource. */
  path?: string;
  /** A mechanically applicable repair: the whole corrected value at `path`,
   *  written behind `tag` when one is present. Present only when the repair is
   *  decidable, so a consumer can apply it without re-deriving it from the
   *  message. */
  fix?: DiagnosticFix;
  /** Present only on a diagnostic that holds in some configurations of the
   *  application but not all: partial assignments covering where it holds, each
   *  `{ "<dimension path>": <JSON value> }` naming only the dimensions it
   *  narrows (one it leaves out holds every value; the finding holds where
   *  some entry agrees on every key it names). Empty when it holds in none.
   *  The configuration label lives in `message` only. */
  configurations?: Array<Record<string, unknown>>;
}

/** The logger's colouring delegates to `Output`'s per-stream palettes.
 *
 *  Its methods paint text destined for STDOUT; `log.err` is the same palette
 *  bound to stderr. Which one a caller wants is decided by where it writes, not
 *  by the process — `formatDiagnostics` writes to stderr and `check`'s summary
 *  to stdout, and one shared decision was wrong for whichever stream was
 *  redirected. Under `-o json` both palettes are plain, so structured output
 *  cannot carry escapes. */
export function createLogger(verbose: boolean) {
  const out = output();
  return {
    info: (...args: any[]) => {
      if (!out.isJson) out.line(args.map((a) => String(a)).join(" "));
    },
    ok: (text: string) => out.stdout.ok(text),
    warn: (text: string) => out.stdout.warn(text),
    error: (text: string) => out.stdout.error(text),
    dim: (text: string) => out.stdout.dim(text),
    /** Palette for text written to stderr. */
    err: out.stderr,
    verbose,
  };
}

export type Logger = ReturnType<typeof createLogger>;

/** Count the errors a reader actually has to act on: entries the kernel marked
 *  `derived` are shadows of another failure, and an entry that only wraps a
 *  nested context (an import) counts as whatever failed inside it. Never
 *  reports zero for a real failure — a wrapper whose children are all derived
 *  still counts as one. */
export function countRootErrors(diagnostics: RuntimeDiagnostic[]): number {
  let count = 0;
  for (const d of diagnostics) {
    if (d.severity === "warning") continue;
    const fromChildren = d.children?.length ? countRootErrors(d.children) : 0;
    // A collapsed entry contributes nothing itself, but a nested context it
    // wraps still carries its own root causes.
    if (d.derived) count += fromChildren;
    else count += fromChildren || 1;
  }
  return count;
}

/**
 * Render runtime diagnostics. Entries the kernel classified as `derived` (they
 * failed only because a dependency did) collapse into one line per blocked
 * chain — a ten-resource chain is one real error and nine shadows of it, and
 * printing them flat buries the only line a reader can act on. `--verbose`
 * prints every entry in full.
 *
 * An entry the kernel raised from static analysis carries `origin`; given the
 * loaded graph it renders with the same `file:line:col` prefix `telo check`
 * prints, so a manifest error points at its line whichever command surfaced it.
 */
export function formatDiagnostics(
  diagnostics: RuntimeDiagnostic[],
  log: Logger,
  displayPath: string,
  graph?: LoadedGraph,
): void {
  // Column the `error`/`warning` label occupies, so a collapsed group line sits
  // under the resource names it summarizes rather than under the label.
  const NAME_COLUMN = " ".repeat("  error  ".length);
  const out = output();
  // This renderer writes to stderr throughout, so it paints with the stderr
  // palette — the stdout one may be coloured when stderr is redirected.
  const paint = log.err;

  const render = (entries: RuntimeDiagnostic[], indent: string): void => {
    for (const d of entries) {
      const skip = d.derived && !log.verbose;
      if (!skip) {
        const severityLabel = d.severity === "warning" ? paint.warn("warning") : paint.error("error");
        const code = codeSuffix(d, paint.dim);

        // A static failure that nothing could locate falls through to the
        // resource / bare-path branches below, which at least name what failed.
        const location =
          d.origin && graph
            ? resolveLocation(
                graph,
                { message: d.message, range: d.origin.range, data: d.origin },
                displayPath,
              )
            : undefined;

        // Details sit under the message; how far under depends on which branch
        // printed it, so the branch picks the indent and the printing is one place.
        const printDetails = (detailIndent: string): void => {
          if (!d.details) return;
          for (const line of d.details.split("\n")) {
            out.errLine(`${detailIndent}${paint.dim(line)}`);
          }
        };

        if (location) {
          // Static-analysis failure — the position names the exact spot, so it
          // renders exactly as `telo check` does. Repeating the resource here
          // would duplicate it: an analyzer message already names its own.
          out.errLine(`${indent}${location}  ${severityLabel}  ${d.message}${code}`);
          printDetails(`${indent}  `);
        } else if (d.resource) {
          // Runtime diagnostic — the failure is pinned to a resource, so the
          // entry manifest path adds no information. Show kind + name + message
          // and any structured details indented below.
          const who = `${d.kind ? `${paint.dim(d.kind)} ` : ""}${d.resource}`;
          out.errLine(`${indent}  ${severityLabel}  ${who}: ${d.message}${code}`);
          printDetails(`${indent}${NAME_COLUMN}  `);
        } else {
          // Non-resource diagnostic (e.g. loader/parse failure) — keep the file
          // path since it is the only location cue we have. A nested entry is
          // some other context's, and the entry path is not where it failed.
          const place = indent === "" ? `${displayPath}  ` : "  ";
          out.errLine(`${indent}${place}${severityLabel}  ${d.message}${code}`);
          printDetails(`${indent}  `);
        }
      }

      // A nested context's failures (an import initializing its library) render
      // one level in — for a collapsed parent too, since a child context's root
      // causes are not shadows of THIS context's failure.
      if (d.children?.length) render(d.children, `${indent}    `);
    }

    if (!log.verbose) {
      for (const [blockedBy, names] of groupBlockedResources(entries)) {
        out.errLine(`${indent}${NAME_COLUMN}${paint.dim(describeBlockedGroup(blockedBy, names))}`);
      }
    }
  };

  render(diagnostics, "");
}

/** Format analysis diagnostics with file:line:col locations resolved via
 *  the canonical `LoadedGraph` — no need to thread positionIndex through
 *  manifest metadata. `stderr` writes them there in both formats, for a
 *  command whose stdout is a document or nothing. */
export function formatAnalysisDiagnostics(
  diagnostics: readonly AnalysisDiagnostic[],
  graph: LoadedGraph,
  log: Logger,
  entryPath: string,
  stream: "stdout" | "stderr" = "stdout",
): { errorCount: number; warnCount: number; diagnostics: JsonDiagnostic[] } {
  let errorCount = 0;
  let warnCount = 0;
  const out = output();
  const write = (text: string) => (stream === "stderr" ? out.errLine(text) : out.line(text));
  const paint = stream === "stderr" ? log.err : log;
  const collected: JsonDiagnostic[] = [];

  for (const d of diagnostics) {
    // `check` prints one line per diagnostic and has no resource-named form to
    // fall back to, so an unlocatable one still leads with the entry manifest.
    const parts = resolveLocationParts(graph, d, entryPath) ?? {
      file: displaySourcePath(entryPath),
      line: 1,
      column: 1,
    };
    const severity = severityOf(d);
    const isError = severity === "error";
    const severityLabel = isError ? paint.error(severity) : paint.warn(severity);
    const stamp = d.data as
      | {
          resource?: { kind: string; name: string };
          path?: string;
          rule?: string;
          configurations?: Array<Record<string, unknown>>;
        }
      | undefined;
    const named = {
      ...(d.code === undefined ? {} : { code: String(d.code) }),
      ...(stamp?.rule === undefined ? {} : { rule: stamp.rule }),
    };
    const code = codeSuffix(named, paint.dim);
    const migration = (d.data as { libraryMigration?: LibraryMigrationDiagnosticData } | undefined)
      ?.libraryMigration;

    // On stdout, silent under `-o json`: the structured payload carries the
    // same diagnostics with their location resolved, so printing here too would
    // interleave prose into a document a consumer parses.
    if (migration && !isError) {
      // A library migration that applied names the library responsible and the
      // command that writes it, each on a line of its own, then its code.
      write(`${parts.file}:${parts.line}:${parts.column}  ${severityLabel}  ${d.message}`);
      write(`declared by ${migration.module} (${displaySourcePath(migration.source)})`);
      write(`run \`telo migrate ${migrateTargetOf(migration.modulePath, graph)}\` to apply`);
      if (d.code) write(paint.dim(String(d.code)));
    } else {
      write(`${parts.file}:${parts.line}:${parts.column}  ${severityLabel}  ${d.message}${code}`);
    }

    // stdout under `-o json` is the machine surface, and a repair the analyzer
    // already computed is the most actionable thing on it — dropping it forced
    // every consumer to re-derive the fix by parsing prose.
    collected.push({
      ...parts,
      severity,
      ...named,
      message: d.message,
      ...(stamp?.resource ? { resource: `${stamp.resource.kind}/${stamp.resource.name}` } : {}),
      ...(stamp?.path ? { path: stamp.path } : {}),
      ...(diagnosticFix(d) ? { fix: diagnosticFix(d) } : {}),
      ...(Array.isArray(stamp?.configurations) ? { configurations: stamp.configurations } : {}),
    });

    if (isError) errorCount++;
    else warnCount++;
  }

  return { errorCount, warnCount, diagnostics: collected };
}


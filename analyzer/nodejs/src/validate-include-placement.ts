import type { ResourceManifest } from "@telorun/sdk";
import {
  INCLUDE_ENGINE_NAMES,
  MODULE_FILE_ENGINE_NAMES,
  walkCelExpressions,
} from "@telorun/templating";
import { stampedNeedParametersPaths } from "./flatten-for-analyzer.js";
import { importInputValuePaths } from "./import-input-values.js";
import { carriedImportPaths } from "./inline-imports.js";
import { isModuleKind } from "./module-kinds.js";
import { isAtOrBeneathPath, needParametersPaths } from "./need-type.js";
import { DiagnosticSeverity, type AnalysisDiagnostic } from "./types.js";
import { printedKindOf } from "./kind-spelling.js";

const SOURCE = "telo-analyzer";

/**
 * Docs that are never instantiated as resources.
 *
 * `Telo.Application` / `Telo.Library` are module declarations and never reach a
 * controller's `create()`. A `Telo.Import` is created — its import controller
 * initializes the library — but only the values it hands the library are read
 * there (`importInputValues`); the rest of it is a dependency edge.
 * `Telo.Definition` and `Telo.Abstract` are deliberately absent: a definition's
 * template body (`resources:` / `invoke:` / `run:` / `provide:`) DOES become
 * resources, so an embed there resolves normally.
 */
const NEVER_INSTANTIATED: ReadonlySet<string> = new Set([
  "Telo.Application",
  "Telo.Library",
  "Telo.Import",
]);

/** Whether a doc of this kind resolves no tag outside the positions
 *  {@link resolvedPositions} names. */
export function isNeverInstantiated(kind: string): boolean {
  return NEVER_INSTANTIATED.has(kind);
}

/**
 * The positions of a doc of a {@link isNeverInstantiated} kind whose tags are
 * resolved: a module document's needs' `parameters:` (and the copies an import's
 * `metadata.requiredNeeds` stamp carries), and an import's input values. The
 * fields of a module document's `imports:` entries that a desugared import
 * carries are listed too — each is judged at that `Telo.Import`, so a finding
 * there is not reported twice; an entry's `source` and `integrity` are not.
 */
export function resolvedPositions(manifest: ResourceManifest): string[] {
  return [
    ...needParametersPaths(manifest),
    ...stampedNeedParametersPaths(manifest),
    ...(manifest.kind === "Telo.Import" ? importInputValuePaths(manifest) : []),
    ...(isModuleKind(manifest.kind) ? carriedImportPaths(manifest) : []),
  ];
}

/** Why a tag outside {@link resolvedPositions} of a doc of `kind` is read by nothing. */
export function neverReadReason(kind: string): string {
  return kind === "Telo.Import"
    ? "a Telo.Import reads only what it hands its library (its variables:, its secrets: and the fields of a need it supplies)"
    : `a ${kind} doc is not instantiated`;
}

/**
 * An `!include-text` / `!include-bytes` / `!module-path` in a doc that is never
 * instantiated, outside the positions it resolves, is never read.
 *
 * The tags resolve when the resource owning them is created — deferred so
 * that loading a manifest does not pull payload layers, which is the property
 * the artifact spec protects by giving `telo.yaml` a layer of its own. The cost
 * of that choice is this dead spot: a doc with no `create()` has no moment at
 * which the file would be read, so the value stays an unresolved marker and
 * whatever reads it sees a sentinel object instead of the file's contents.
 *
 * Nothing else would report it. There is no controller to validate against a
 * schema and no runtime consumer to fail, so the manifest ships looking correct
 * — exactly the silent-no-op failure mode that makes a descriptive field worth
 * checking. Hence an error at the one place that can see it.
 *
 * Deliberately narrow: it reports only where the argument is complete ("this
 * doc is never instantiated"). A JSON-Schema region *inside* a definition —
 * `schema:`, `inputType:` — is equally unreadable, but that is a general
 * question about tags in schema metadata rather than one about these two, and
 * no pass answers it for any tag today.
 *
 * A need's `parameters:` are the exception: the kernel resolves a `!module-path`
 * there at load, and the need table judges every tag written there. An import's
 * input values are the other: the import controller resolves them against the
 * importing module when the import initializes.
 */
export function validateIncludePlacement(manifests: ResourceManifest[]): AnalysisDiagnostic[] {
  const out: AnalysisDiagnostic[] = [];
  for (const manifest of manifests) {
    if (!NEVER_INSTANTIATED.has(manifest.kind)) continue;
    const name = (manifest.metadata as { name?: string } | undefined)?.name;
    const filePath = (manifest.metadata as { source?: string } | undefined)?.source;
    const resolved = resolvedPositions(manifest);
    walkCelExpressions(manifest, "", (source, path, engineName) => {
      if (!MODULE_FILE_ENGINE_NAMES.has(engineName)) return;
      if (isAtOrBeneathPath(path, resolved)) return;
      const embed = INCLUDE_ENGINE_NAMES.has(engineName);
      out.push({
        severity: DiagnosticSeverity.Error,
        code: embed ? "INCLUDE_OUTSIDE_RESOURCE" : "MODULE_PATH_OUTSIDE_RESOURCE",
        source: SOURCE,
        message:
          `${printedKindOf(manifest)}${name ? `/${name}` : ""}: \`!${engineName} ${source}\` at '${path}' is ` +
          `never read — ${neverReadReason(manifest.kind)}, and ` +
          (embed
            ? `a file embed is resolved when the resource holding it is created. Move it onto ` +
              `the resource that needs the file, or read the file at runtime with a file-reading kind.`
            : `a module path is resolved when the resource holding it is created. Move it onto ` +
              `the resource that needs the location.`),
        data: {
          resource: { kind: manifest.kind, name: name ?? "" },
          filePath,
          path,
        },
      });
    });
  }
  return out;
}

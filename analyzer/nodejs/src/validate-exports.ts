import { nearestName } from "./nearest-name.js";
import { isCelEnvironmentDoc } from "./cel-environment-document.js";
import { isKindDocument } from "./kind-declaration.js";
import type { ResourceManifest } from "@telorun/sdk";
import type { AliasResolver } from "./alias-resolver.js";
import type { DefinitionRegistry } from "./definition-registry.js";
import { parseExportEntry } from "./flatten-for-analyzer.js";
import { BOOLEAN_LOGIC, type LoopLogic } from "./dependency-graph.js";
import { moduleImports, ROOT_MODULE_KEY } from "./module-imports.js";
import { DiagnosticSeverity, type AnalysisDiagnostic } from "./types.js";
import { moduleIdentityOfDocument } from "./module-identity.js";

const SOURCE = "telo-analyzer";

/**
 * A LIBRARY'S EXPORT LIST IS CHECKED WHERE IT IS WRITTEN.
 *
 * `exports.kinds` and `exports.resources` are a library's public contract, and
 * they were read as a GATE only: a listed name resolved when a consumer asked
 * for it, and one that named nothing failed in the consumer's file
 * (`UNDEFINED_KIND` on `kind: L.Client`, with nothing wrong in that file) while
 * the author who could fix it saw a clean check. Both entries are resolved here,
 * against what the library declares:
 *
 *  - a bare kind names a `Telo.Definition` / `Telo.Abstract` / `Telo.NeedType` of this module, and
 *    `Alias.Kind` re-exports through an import declared in this file
 *    (`EXPORT_KIND_UNKNOWN`). The one mistake that reads as intended — a bare
 *    name that IS a kind, of an imported module — gets the re-export spelling
 *    in its message, because a clean check was read as confirmation it worked;
 *  - a bare instance names a resource declared in this module — or an evaluation
 *    environment (`Telo.CelEnvironment`) it declares — and `Alias.name` one the
 *    aliased import exports
 *    (`EXPORT_RESOURCE_UNKNOWN`).
 *
 * Runs on the library as an ENTRY — a consumer's flattened analysis drops the
 * library doc, and the list is not the consumer's to fix. Browser-safe.
 */
/** A declaration of the analysis, held where it is present. */
export interface HeldExportDeclaration<T> {
  readonly manifest: ResourceManifest;
  readonly held: T;
}

/** One entry of an export list: where it holds a finding, and what it says
 *  where `present` decides which declarations are there. */
export interface ExportEntryFinding<T> {
  readonly held: T;
  render(present: (held: T) => boolean): AnalysisDiagnostic[];
}

export interface ExportFindingInputs<T> {
  readonly logic: LoopLogic<T>;
  readonly declarations: readonly HeldExportDeclaration<T>[];
  readonly registry: DefinitionRegistry;
  readonly aliases: AliasResolver;
  readonly rootModules: ReadonlySet<string>;
}

/**
 * Every entry of every entry-module library's export lists, as findings held
 * where the entry names nothing: a bare name where no declaration of it is
 * present, an `Alias.Name` entry wherever the library is.
 */
export function exportFindings<T>(inputs: ExportFindingInputs<T>): ExportEntryFinding<T>[] {
  const { logic, registry, aliases, rootModules } = inputs;
  const out: ExportEntryFinding<T>[] = [];
  const heldOf = new Map(inputs.declarations.map((d) => [d.manifest, d.held]));
  const imports = moduleImports(inputs.declarations.map((d) => d.manifest));
  const anyOf = (held: readonly T[]): T => held.reduce((a, b) => logic.or(a, b), logic.FALSE);

  for (const { manifest: lib, held: libHeld } of inputs.declarations) {
    if (lib.kind !== "Telo.Library") continue;
    const moduleName = moduleIdentityOfDocument(lib);
    if (!moduleName || !rootModules.has(moduleName)) continue;
    const written = String(lib.metadata?.name);
    const exports = (lib as { exports?: { kinds?: unknown; resources?: unknown } }).exports;
    if (!exports || typeof exports !== "object") continue;
    const filePath = (lib.metadata as { source?: string } | undefined)?.source;
    const resource = { kind: lib.kind, name: written };

    const own = (m: ResourceManifest): boolean => {
      const mod = (m.metadata as { module?: string } | undefined)?.module;
      return mod === undefined || mod === moduleName;
    };
    // What the library declares, each name where it is declared.
    type Named = { readonly name: string; readonly held: T };
    const kinds: Named[] = [];
    const instances: Named[] = [];
    const environments: Named[] = [];
    const forwarded: { readonly module: string; readonly name: string; readonly held: T }[] = [];
    const importAliases: { readonly alias: string; readonly target: string | undefined; readonly held: T }[] = [];
    for (const { manifest: m, held } of inputs.declarations) {
      const name = m.metadata?.name;
      if (typeof name !== "string") continue;
      const meta = m.metadata as { module?: string; forwardedExport?: boolean };
      if (meta.forwardedExport && meta.module) {
        forwarded.push({ module: meta.module, name, held });
        continue;
      }
      if (!own(m)) continue;
      if (isCelEnvironmentDoc(m)) environments.push({ name, held });
      else if (isKindDocument(m)) kinds.push({ name, held });
      else if (m.kind !== "Telo.Import" && m.kind !== "Telo.Library" && m.kind !== "Telo.Application") {
        instances.push({ name, held });
      }
    }
    for (const { alias, manifest, module } of imports) {
      if (manifest.kind !== "Telo.Import" || (module !== ROOT_MODULE_KEY && module !== moduleName)) continue;
      importAliases.push({
        alias,
        target: (manifest.metadata as { resolvedModule?: string } | undefined)?.resolvedModule,
        held: heldOf.get(manifest) ?? logic.TRUE,
      });
    }
    const where = (list: readonly Named[], name: string): T => anyOf(list.filter((each) => each.name === name).map((each) => each.held));
    const namesIn = (list: readonly Named[], present: (held: T) => boolean): string[] => [
      ...new Set(list.filter((each) => present(each.held)).map((each) => each.name)),
    ];

    const report = (code: string, path: string, message: string, fix?: string): AnalysisDiagnostic => ({
      severity: DiagnosticSeverity.Error,
      code,
      source: SOURCE,
      message: `Telo.Library/${written}: ${message}`,
      data: { resource, filePath, path, ...(fix ? { fix: { replacement: fix } } : {}) },
    });

    const kindEntries = exports.kinds;
    if (Array.isArray(kindEntries)) {
      kindEntries.forEach((entry, i) => {
        if (typeof entry !== "string") return;
        const path = `exports.kinds[${i}]`;
        const { alias, name } = parseExportEntry(entry);
        out.push({
          held: alias ? libHeld : logic.and(libHeld, logic.not(where(kinds, name))),
          render: (present) => {
            if (!present(libHeld)) return [];
            const aliasNames = namesIn(importAliases.map((a) => ({ name: a.alias, held: a.held })), present);
            if (alias) {
              if (!aliasNames.includes(alias)) {
                return [
                  report(
                    "EXPORT_KIND_UNKNOWN",
                    path,
                    `'exports.kinds: ${entry}' re-exports through '${alias}', which is not an import ` +
                      `of this library. Imports: ${aliasNames.join(", ") || "(none)"}.`,
                  ),
                ];
              }
              const canonical = aliases.resolveKind(entry);
              if (canonical && !registry.resolve(canonical)) {
                return [report("EXPORT_KIND_UNKNOWN", path, `'exports.kinds: ${entry}' names no kind '${name}' exported by '${alias}'.`)];
              }
              return [];
            }
            const declaredKinds = namesIn(kinds, present);
            if (declaredKinds.includes(name)) return [];
            // The natural first attempt at a re-export: the imported kind's bare
            // suffix. It resolves as a kind — just not as one this library owns.
            const viaImport = aliasNames.find((a) => {
              const canonical = aliases.resolveKind(`${a}.${name}`);
              return canonical !== undefined && registry.resolve(canonical) !== undefined;
            });
            if (viaImport) {
              return [
                report(
                  "EXPORT_KIND_UNKNOWN",
                  path,
                  `'exports.kinds: ${name}' is not a kind this library declares — it is ` +
                    `'${viaImport}.${name}', an imported kind. Re-export it as '${viaImport}.${name}', ` +
                    `or declare a local kind that extends it.`,
                  `${viaImport}.${name}`,
                ),
              ];
            }
            const suggestion = nearestName(name, declaredKinds);
            return [
              report(
                "EXPORT_KIND_UNKNOWN",
                path,
                `'exports.kinds: ${name}' names no Telo.Definition or Telo.Abstract of this library ` +
                  `(nor a Telo.NeedType). ` +
                  `Declared: ${declaredKinds.join(", ") || "(none)"}.` +
                  (suggestion ? ` Did you mean '${suggestion}'?` : ""),
                suggestion,
              ),
            ];
          },
        });
      });
    }

    const resourceEntries = exports.resources;
    if (Array.isArray(resourceEntries)) {
      resourceEntries.forEach((entry, i) => {
        if (typeof entry !== "string") return;
        const path = `exports.resources[${i}]`;
        const { alias, name } = parseExportEntry(entry);
        out.push({
          held: alias ? libHeld : logic.and(libHeld, logic.not(logic.or(where(instances, name), where(environments, name)))),
          render: (present) => {
            if (!present(libHeld)) return [];
            const aliasNames = namesIn(importAliases.map((a) => ({ name: a.alias, held: a.held })), present);
            if (alias) {
              if (!aliasNames.includes(alias)) {
                return [
                  report(
                    "EXPORT_RESOURCE_UNKNOWN",
                    path,
                    `'exports.resources: ${entry}' re-exports through '${alias}', which is not an ` +
                      `import of this library. Imports: ${aliasNames.join(", ") || "(none)"}.`,
                  ),
                ];
              }
              if (aliases.resolveEnvironment(entry) !== undefined) return [];
              const targetModule = importAliases.find((a) => a.alias === alias && present(a.held))?.target;
              const exported = targetModule
                ? new Set(forwarded.filter((f) => f.module === targetModule && present(f.held)).map((f) => f.name))
                : undefined;
              // A module forwarding nothing is no list to check against.
              const listed = targetModule && forwarded.some((f) => f.module === targetModule && present(f.held));
              if (exported && listed && !exported.has(name)) {
                return [
                  report(
                    "EXPORT_RESOURCE_UNKNOWN",
                    path,
                    `'exports.resources: ${entry}' names no instance '${name}' exported by '${alias}'. ` +
                      `Exported: ${[...exported].join(", ") || "(none)"}.`,
                  ),
                ];
              }
              return [];
            }
            const declaredInstances = namesIn(instances, present);
            const declaredEnvironments = namesIn(environments, present);
            if (declaredEnvironments.includes(name) || declaredInstances.includes(name)) return [];
            const everything = [...new Set([...declaredInstances, ...declaredEnvironments])];
            const suggestion = nearestName(name, everything);
            return [
              report(
                "EXPORT_RESOURCE_UNKNOWN",
                path,
                `'exports.resources: ${name}' names no resource declared in this library. ` +
                  `Declared: ${everything.join(", ") || "(none)"}.` +
                  (suggestion ? ` Did you mean '${suggestion}'?` : ""),
                suggestion,
              ),
            ];
          },
        });
      });
    }
  }
  return out;
}

/** The plain analysis of one set of declarations, every one present. */
export function validateExports(
  manifests: readonly ResourceManifest[],
  registry: DefinitionRegistry,
  aliases: AliasResolver,
  rootModules: ReadonlySet<string>,
): AnalysisDiagnostic[] {
  return exportFindings<boolean>({
    logic: BOOLEAN_LOGIC,
    declarations: manifests.map((manifest) => ({ manifest, held: true })),
    registry,
    aliases,
    rootModules,
  }).flatMap((entry) => (entry.held ? entry.render((held) => held) : []));
}

import { scopedImportAnchorOf } from "./flatten-for-analyzer.js";
import { stampedIn } from "./analysis-families.js";
import type { ResourceDefinition, ResourceManifest } from "@telorun/sdk";
import { needSupplyOf, needTypeOf, readSuppliedNeeds } from "./need-type.js";
import {
  needGraphFromManifests,
  resolveNeedTable,
  type NeedGraph,
  type NeedGraphImport,
  type NeedProblem,
  type NeedTable,
} from "./need-table.js";
import type { ModuleDocuments } from "./module-documents.js";
import type { AliasResolver } from "./alias-resolver.js";
import type { AnalysisRegistry } from "./analysis-registry.js";
import { declaringModuleScope } from "./module-alias-scope.js";
import { importAnchoredDiagnostic } from "./reaching-import.js";
import { isModuleKind } from "./module-kinds.js";
import type { ReachSite } from "./reach-sites.js";
import { type AnalysisDiagnostic, DiagnosticSeverity } from "./types.js";
import { moduleIdentityOfDocument } from "./module-identity.js";

const SOURCE = "telo-analyzer";

/** The `data` key marking a diagnostic the need table also raises. */
export const NEED_TABLE_MARK = "needTable";

/** True for a diagnostic the need table produced — one the kernel raises as its
 *  `ERR_` twin when it resolves the same table over the loaded graph, so a load
 *  refuses with that twin rather than with the analysis's aggregate. */
export function isNeedTableDiagnostic(diagnostic: AnalysisDiagnostic): boolean {
  return (diagnostic.data as Record<string, unknown> | undefined)?.[NEED_TABLE_MARK] === true;
}

/**
 * The need table's refusals, as `telo check` reports them. A problem in the
 * entry's own modules is reported where it is written. One in an imported
 * library — the analysis builds every library it holds documents for whole —
 * is reported once, at the entry's `imports:` entry that reaches the library:
 * the kernel refuses the consumer at load all the same, and the repair is the
 * library's, so the consumer is told which import brings it in.
 */
export function needTableDiagnostics(
  manifests: readonly ResourceManifest[],
  rootModules: ReadonlySet<string>,
  resolveKind: (module: string, kind: string) => string | undefined,
  resolveDefinition: (kind: string) => ResourceDefinition | undefined,
  libraries: readonly ModuleDocuments[] = [],
  referenceSites?: (manifest: ResourceManifest) => readonly ReachSite[],
  applicationNeedsFeed?: (kind: string) => readonly string[] | undefined,
  runsApplication?: (kind: string) => boolean,
): AnalysisDiagnostic[] {
  const built = needGraphFromManifests(
    manifests,
    rootModules,
    {
      resolveKind,
      needType: (kind) => needTypeOf(resolveDefinition(kind)),
      isKind: (kind) => resolveDefinition(kind) !== undefined,
      ...(referenceSites ? { referenceSites } : {}),
      ...(applicationNeedsFeed ? { applicationNeedsFeed } : {}),
      ...(runsApplication ? { runsApplication } : {}),
    },
    libraries,
  );
  if (!built) return [];
  return needProblemDiagnostics(built, resolveNeedTable(built).problems, rootModules).map((d) => d.diagnostic);
}

/** Each of a need table's `problems` as `telo check` reports it, with the
 *  problems it stands for: one in the entry's own modules where it is written,
 *  one in an imported library once, at the entry's import reaching it. */
export function needProblemDiagnostics(
  graph: NeedGraph,
  problems: readonly NeedProblem[],
  rootModules: ReadonlySet<string>,
): { diagnostic: AnalysisDiagnostic; problems: NeedProblem[]; reached?: unknown }[] {
  const reaching = reachingImports(graph, rootModules);
  const out: { diagnostic: AnalysisDiagnostic; problems: NeedProblem[]; reached?: unknown }[] = [];
  const reported = new Map<string, NeedProblem[]>();
  for (const p of problems) {
    if (rootModules.has(p.module)) {
      out.push({
        diagnostic: {
          severity: DiagnosticSeverity.Error,
          code: p.code,
          source: SOURCE,
          message: p.message,
          data: {
            ...(p.resource ? { resource: p.resource } : {}),
            filePath: p.filePath,
            path: p.path,
            [NEED_TABLE_MARK]: true,
          },
        },
        problems: [p],
      });
      continue;
    }
    const reach = reaching.get(p.module);
    if (!reach) continue;
    const via = reach.via;
    const key = `${p.code}\0${p.module}\0${p.message}`;
    const known = reported.get(key);
    if (known) {
      known.push(p);
      continue;
    }
    const stands = [p];
    reported.set(key, stands);
    const anchor = (via.anchor
      ? { resource: via.anchor.resource, filePath: (via.anchor.manifest.metadata as { source?: string } | undefined)?.source, path: via.anchor.path }
      : scopedImportAnchorOf(via.manifest)) ?? {
      resource: { kind: "Telo.Import", name: via.alias },
      filePath: (via.manifest.metadata as { source?: string } | undefined)?.source,
      path: "",
    };
    const anchored = importAnchoredDiagnostic(
      p.code,
      p.module,
      { alias: via.alias, ...anchor },
      `${p.message} The repair is the library's — import a version of it that resolves this.`,
      { ...(p.resource ? { resource: p.resource } : {}), filePath: p.filePath, path: p.path },
    );
    out.push({
      diagnostic: { ...anchored, data: { ...(anchored.data as object), [NEED_TABLE_MARK]: true } },
      problems: stands,
      ...(reach.held !== undefined ? { reached: reach.held } : {}),
    });
  }
  return out.map((found) => {
    const family = found.problems[0]?.family;
    return family ? { ...found, diagnostic: stampedIn(family, found.diagnostic) } : found;
  });
}

/** The need table of an analysed set — every module built whole, as
 *  {@link needTableDiagnostics} builds it — for what reads its paths and supply
 *  forms rather than its refusals. */
function needTableOf(
  manifests: readonly ResourceManifest[],
  rootModules: ReadonlySet<string>,
  resolveKind: (module: string, kind: string) => string | undefined,
  resolveDefinition: (kind: string) => ResourceDefinition | undefined,
  libraries: readonly ModuleDocuments[] = [],
): NeedTable | undefined {
  const graph = needGraphFromManifests(
    manifests,
    rootModules,
    {
      resolveKind,
      needType: (kind) => needTypeOf(resolveDefinition(kind)),
      isKind: (kind) => resolveDefinition(kind) !== undefined,
    },
    libraries,
  );
  return graph ? resolveNeedTable(graph) : undefined;
}

/** For every module of the graph that is not one of the entry's own: the
 *  entry's import through which it is first reached, and — where the graph's
 *  findings are held — where some import of the entry reaches it. */
function reachingImports(
  graph: NeedGraph,
  rootModules: ReadonlySet<string>,
): Map<string, { via: NeedGraphImport; held?: unknown }> {
  const out = new Map<string, { via: NeedGraphImport; held?: unknown }>();
  const logic = graph.logic;
  for (const module of graph.modules.values()) {
    if (!rootModules.has(module.identity)) continue;
    for (const imp of module.imports) {
      const queue = imp.target ? [imp.target] : [];
      const seen = new Set<string>();
      const present = imp.held ?? logic?.TRUE;
      while (queue.length > 0) {
        const key = queue.shift()!;
        if (seen.has(key)) continue;
        seen.add(key);
        const target = graph.modules.get(key);
        if (!target || rootModules.has(target.identity)) continue;
        const known = out.get(target.identity);
        if (!known) out.set(target.identity, { via: imp, ...(logic ? { held: present } : {}) });
        else if (logic) known.held = logic.or(known.held, present);
        for (const next of target.imports) if (next.target) queue.push(next.target);
      }
    }
  }
  return out;
}

/**
 * The schema an import's field-by-field `needs:` supply is held to — each
 * supplied field typed by the target's need type — so an expression's type is
 * judged against the field it fills, as a resource field's is. Undefined for a
 * document that supplies no need field by field.
 */
export function importNeedsSlotSchema(
  importDoc: ResourceManifest,
  resolveKind: (module: string, kind: string) => string | undefined,
  resolveDefinition: (kind: string) => ResourceDefinition | undefined,
): Record<string, unknown> | undefined {
  if (importDoc.kind !== "Telo.Import") return undefined;
  const meta = importDoc.metadata as {
    resolvedModule?: string;
    requiredNeeds?: Record<string, { kind: string }>;
  };
  const target = meta.resolvedModule;
  if (!target || !meta.requiredNeeds) return undefined;
  const needs: Record<string, unknown> = {};
  for (const [name, value] of Object.entries(readSuppliedNeeds(importDoc))) {
    const declared = meta.requiredNeeds[name];
    if (!declared || needSupplyOf(value).form !== "fields") continue;
    const type = resolveKind(target, declared.kind);
    const shape = type ? needTypeOf(resolveDefinition(type)) : undefined;
    if (!shape) continue;
    needs[name] = { type: "object", properties: shape.fields };
  }
  if (Object.keys(needs).length === 0) return undefined;
  return { type: "object", properties: { needs: { type: "object", properties: needs } } };
}

/** {@link needTableOf} with kinds resolved in `registry`, once the set's
 *  definitions and alias tables are registered into it — what a choice reads a
 *  dependency's need through. */
export function registeredNeedTable(
  manifests: readonly ResourceManifest[],
  registry: AnalysisRegistry,
  libraries: readonly ModuleDocuments[] = [],
): NeedTable | undefined {
  const ctx = registry._context();
  const aliases = ctx.aliases!;
  const aliasesByModule = ctx.aliasesByModule ?? new Map<string, AliasResolver>();
  const rootModules = new Set<string>();
  for (const m of manifests) if (isModuleKind(m.kind) && moduleIdentityOfDocument(m)) rootModules.add(moduleIdentityOfDocument(m)!);
  return needTableOf(
    manifests,
    rootModules,
    (module, kind) => declaringModuleScope(module, aliases, { aliasesByModule, rootModules }).resolveKind(kind),
    (kind) => ctx.definitions!.resolve(kind),
    libraries,
  );
}

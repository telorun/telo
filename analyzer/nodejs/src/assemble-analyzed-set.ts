/**
 * The set every pass over a module reads: inline declarations extracted from
 * reference slots (Phase 2), `!ref` sentinels resolved (Phase 2.5), the
 * `x-telo-scope` members collected as declarations of their holder's module,
 * and the named shapes' schemas registered under their canonical ids (Phase 2.6).
 */
import { canonicalTypeSchemaId } from "@telorun/sdk";
import type { ResourceManifest } from "@telorun/sdk";
import { type AnalysisDiagnostic, DiagnosticSeverity } from "./types.js";
import type { AliasResolver } from "./alias-resolver.js";
import type { DefinitionRegistry } from "./definition-registry.js";
import { normalizeInlineResources } from "./normalize-inline-resources.js";
import { listResolution } from "./reference-resolution.js";
import { resolveRefSentinels } from "./resolve-ref-sentinels.js";
import { collectScopeMembers, ScopeMembers } from "./scope-members.js";

const SOURCE = "telo-analyzer";

/** The declarations of `manifests` with their inline declarations extracted
 *  and their `!ref` sentinels resolved, and the scope members collected from them. */
export function assembleAnalyzedSet(
  manifests: ResourceManifest[],
  defs: DefinitionRegistry,
  aliases: AliasResolver | undefined,
  aliasesByModule: Map<string, AliasResolver>,
) {
  // Phase 2: extract inline resources from x-telo-ref slots into first-class
  // manifests, each stamped with its holder's module.
  const allManifests = normalizeInlineResources(manifests, defs, aliases, aliasesByModule);

  // Phase 2.5: resolve `!ref <name>` sentinels at every ref slot to canonical
  // {kind, name} objects so downstream phases (validation, dependency graph,
  // kernel controllers) see a uniform shape. Runs after normalize so both
  // original and inline-extracted manifests have their sentinels resolved.
  resolveRefSentinels(allManifests, aliases, aliasesByModule, listResolution(allManifests), defs);

  // Every `x-telo-scope` member is a declaration of its holder's module,
  // scoped to the holder: it joins the analysed set and runs through every
  // pass a top-level resource does, and `scopeMembers.relocate` reports
  // what a pass finds about it at its place inside the holder.
  const collectedMembers = collectScopeMembers(allManifests as unknown as ResourceManifest[], (d) =>
    defs.referenceSites(d, aliases, aliasesByModule),
  );
  const scopeMembers = new ScopeMembers([
    ...collectedMembers.analysed,
    ...collectedMembers.kindDocuments,
  ]);
  allManifests.push(...collectedMembers.analysed.map((member) => member.declaration));
  return { allManifests, collectedMembers, scopeMembers };
}

/** Phase 2.6: register each named `Telo.Type` resource's schema under its
 *  canonical module-scoped id (`telo://<module>/<name>`); a shape whose id a
 *  kind already claims is a `DUPLICATE_SCHEMA_ID` finding. The schema registered
 *  is the shape's with its `extends` parents folded, as the kernel registers it. */
export function registerNamedShapeSchemas(
  defs: DefinitionRegistry,
  shapes: ReadonlyArray<{ m: ResourceManifest; id: string; schema: Record<string, any> }>,
): AnalysisDiagnostic[] {
  const duplicates: AnalysisDiagnostic[] = [];
  for (const { m, id, schema } of shapes) {
    const typeName = m.metadata.name as string;
    const ownModule = (m.metadata as { module: string }).module;
    const registered = defs.registerNamedTypeSchema(id, schema);
    // Kinds and named types share one `telo://<module>/<Name>` id space. A
    // collision would leave every `$ref` to that id resolving to the kind's
    // schema — validating the wrong shape, silently — so it is an error, not
    // a last-writer-wins.
    if (!registered) duplicates.push(duplicateSchemaIdDiagnostic(m, ownModule, typeName));
  }
  return duplicates;
}

export function duplicateSchemaIdDiagnostic(m: ResourceManifest, ownModule: string, typeName: string): AnalysisDiagnostic {
  return {
    severity: DiagnosticSeverity.Error,
    code: "DUPLICATE_SCHEMA_ID",
    source: SOURCE,
    message:
      `Type '${typeName}' collides with the kind '${ownModule}.${typeName}': both claim the ` +
      `schema id '${canonicalTypeSchemaId(ownModule, typeName)}'. A '$ref' to it would ` +
      `resolve to the kind's schema. Rename one of them.`,
    data: {
      resource: { kind: m.kind, name: typeName },
      filePath: (m.metadata as { source?: string } | undefined)?.source,
      path: "metadata.name",
    },
  };
}


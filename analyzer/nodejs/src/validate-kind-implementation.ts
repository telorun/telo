import { importerDefResolver, isInheritedDelegation, kindRole } from "./extends-resolution.js";
import type { ResourceDefinition, ResourceManifest } from "@telorun/sdk";
import { isEntryOwned } from "./entry-ownership.js";
import type { AliasResolver } from "./alias-resolver.js";
import type { DefinitionRegistry } from "./definition-registry.js";
import { kindImplementationMissing } from "./template-dispatch-role.js";
import { DiagnosticSeverity, type AnalysisDiagnostic } from "./types.js";
import { printedKindOf } from "./kind-spelling.js";

const SOURCE = "telo-analyzer";

/**
 * Whether a `Telo.Definition` of the entry's own modules is implemented, as its
 * role reads it (`template-dispatch-role.ts`, the reader the kernel's
 * registration shares): KIND_IMPLEMENTATION_MISSING for a concrete kind with no
 * controller, no inherited controller and no body, at the document. A body key
 * its role does not dispatch (TEMPLATE_DISPATCH_ROLE_MISMATCH) is judged with
 * the other role refusals, a dependency's at the import reaching it.
 *
 * What a dispatch slot NAMES — that it is a `!ref`, that the entry exists, that
 * its kind is entered the way the slot dispatches — is `validate-template-body`'s.
 */
export function validateKindImplementation(
  manifests: ResourceManifest[],
  registry: DefinitionRegistry,
  aliases: AliasResolver,
  rootModules: ReadonlySet<string>,
): AnalysisDiagnostic[] {
  const diagnostics: AnalysisDiagnostic[] = [];
  const resolveDef = importerDefResolver(registry, aliases);
  for (const m of manifests) {
    if (m.kind !== "Telo.Definition") continue;
    const name = m.metadata?.name as string | undefined;
    if (!name || !isEntryOwned(m, rootModules)) continue;
    const filePath = (m.metadata as { source?: string } | undefined)?.source;
    const resource = { kind: m.kind, name };
    const label = `${printedKindOf(m)}/${name}`;
    const definition = m as unknown as ResourceDefinition;
    const record = m as unknown as Record<string, unknown>;
    const role = kindRole(definition, resolveDef);
    const missing = kindImplementationMissing(record, role, isInheritedDelegation(definition, resolveDef));
    if (missing) {
      diagnostics.push({
        severity: DiagnosticSeverity.Error,
        code: "KIND_IMPLEMENTATION_MISSING",
        source: SOURCE,
        message: `${label}: ${missing}`,
        data: { resource, filePath, path: "" },
      });
    }
  }
  return diagnostics;
}

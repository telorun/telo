import { validateZoneSlotDeclarations, zoneEnlistsHopIssues } from "@telorun/analyzer";
import { RuntimeError, type ResourceManifest } from "@telorun/sdk";

/**
 * The zone annotations a kind cannot register with, through the analyzer's
 * reader — a malformed `x-telo-zone-enlists` (not at the schema root, not
 * pointers, a first hop that is no reference property of the kind) and an
 * `x-telo-requires-zone` naming neither a `zone` nor any `attributes`. `telo
 * check` reports the same as `ZONE_ANNOTATION_INVALID`; this refuses them in a
 * dependency's schema, which the entry-scoped check never reports.
 */
export function refuseInvalidZoneAnnotations(
  document: ResourceManifest,
  effectiveSchema: Record<string, unknown> | undefined,
): void {
  const [problem] = [
    ...validateZoneSlotDeclarations(document),
    ...zoneEnlistsHopIssues(document, effectiveSchema),
  ].filter((issue) => issue.refusedAtRegistration);
  if (problem) {
    throw new RuntimeError(
      "ERR_ZONE_ANNOTATION_INVALID",
      `${document.kind} '${String(document.metadata?.name)}': ${problem.message}`,
    );
  }
}

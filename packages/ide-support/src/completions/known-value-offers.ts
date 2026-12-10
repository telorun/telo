/**
 * The analyzer's known values at a field, as an editor reads them.
 *
 * `ManifestAnalysis.knownValuesAt` is the only reader of `x-telo-known-values`;
 * this file only addresses it (a concrete path becomes keys) and words a
 * description for display.
 */
import type { KnownValue, ManifestAnalysis } from "@telorun/analyzer";

/** A description as written: a string, or a `Text` — shown as its source
 *  message (`text`, or a plural selection's `other` case), unformatted. */
export function describeKnownValue(description: unknown): string | undefined {
  if (typeof description === "string") return description || undefined;
  if (!description || typeof description !== "object") return undefined;
  const record = description as { text?: unknown; cases?: { other?: unknown } };
  if (typeof record.text === "string") return record.text;
  return describeKnownValue(record.cases?.other);
}

/** The known values at the field `path` of the document's resource, keys as
 *  written; none when the resource is not in the analysis. */
export function knownValuesOf(
  analysis: ManifestAnalysis | undefined,
  kind: string | undefined,
  name: string | undefined,
  path: readonly (string | number)[],
): KnownValue[] {
  const resource = analysis?.resourceFor(kind, name);
  if (!analysis || !resource || path.length === 0) return [];
  return analysis.knownValuesAt(resource, path);
}

/**
 * The values the analyzer knows at a field, as an editor reads them.
 *
 * `ManifestAnalysis.knownValuesAt` is the only reader of `x-telo-known-values`;
 * this file only addresses it (a concrete path becomes keys) and words a
 * description for display. A kind declaration's `extends:` knows the roles a
 * module may extend, from the role roster.
 */
import {
  declarableRoles,
  roleDescription,
  type KnownValue,
  type ManifestAnalysis,
} from "@telorun/analyzer";

/** A description as written: a string, or a `Text` — shown as its source
 *  message (`text`, or a plural selection's `other` case), unformatted. */
export function describeKnownValue(description: unknown): string | undefined {
  if (typeof description === "string") return description || undefined;
  if (!description || typeof description !== "object") return undefined;
  const record = description as { text?: unknown; cases?: { other?: unknown } };
  if (typeof record.text === "string") return record.text;
  return describeKnownValue(record.cases?.other);
}

const DECLARES_A_KIND: ReadonlySet<string> = new Set(["Telo.Definition", "Telo.Abstract"]);

/** The known values at the field `path` of the document's resource, keys as
 *  written; none when the resource is not in the analysis. The roles offered at
 *  `extends:` are the roster's and need no analysis. */
export function knownValuesOf(
  analysis: ManifestAnalysis | undefined,
  kind: string | undefined,
  name: string | undefined,
  path: readonly (string | number)[],
): KnownValue[] {
  if (kind && DECLARES_A_KIND.has(kind) && path.length === 1 && path[0] === "extends") {
    return declarableRoles().map((role) => ({ value: role, description: roleDescription(role) }));
  }
  const resource = analysis?.resourceFor(kind, name);
  if (!analysis || !resource || path.length === 0) return [];
  return analysis.knownValuesAt(resource, path);
}

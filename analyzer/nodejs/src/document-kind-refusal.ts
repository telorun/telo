import { isExpansionSentinel } from "@telorun/templating";
import type { ParseError } from "./loaded-types.js";
import type { DocumentPosition } from "./position-metadata.js";

/**
 * `SCHEMA_VIOLATION` at the `kind:` of each document whose kind is written but
 * is not a kind name — a number, a boolean, a list, a mapping, a tagged value.
 * Such a document names no kind any reader can resolve, so the loader holds it
 * back: its manifest is dropped, as an unparseable document's is. A `!if` /
 * `!switch` / `!for-each` choosing the kind is the expansion's to decide.
 */
export function documentKindRefusals(
  manifests: Array<unknown>,
  positions: readonly DocumentPosition[],
): ParseError[] {
  const errors: ParseError[] = [];
  manifests.forEach((manifest, documentIndex) => {
    if (!writesNonTextKind(manifest)) return;
    const kind = manifest.kind;
    const range = positions[documentIndex]?.positionIndex.get("kind");
    errors.push({
      documentIndex,
      code: "SCHEMA_VIOLATION",
      message: `${KIND_AS_TEXT}; this document's kind is ${describeValue(kind)}, so the document is not loaded.`,
      path: "kind",
      ...(range ? { range } : {}),
    });
    manifests[documentIndex] = null;
  });
  return errors;
}

/** What a declaration's `kind:` must be, wherever one is written. */
export const KIND_AS_TEXT =
  "'kind' must be the name of a kind, such as 'Telo.Definition' or '<Alias>.<Kind>', written as text";

/** True when `value` writes a `kind:` that is not text — an expansion construct
 *  choosing it is the expansion's. */
export function writesNonTextKind(value: unknown): value is { kind: unknown } {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const kind = (value as { kind?: unknown }).kind;
  return kind !== undefined && kind !== null && typeof kind !== "string" && !isExpansionSentinel(kind);
}

/** Why a scope entry whose `kind:` is `kind` declares nothing. */
export function scopeEntryKindProblem(kind: unknown): string {
  return `${KIND_AS_TEXT}; it is ${describeValue(kind)}, so the scope entry declares nothing.`;
}

export function describeValue(value: unknown): string {
  if (Array.isArray(value)) return "a list";
  if (typeof value === "object") return "a mapping or a tagged value";
  return `the ${typeof value} ${JSON.stringify(value)}`;
}

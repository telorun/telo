/**
 * The one normal form of a user identifier, twin of the `normalizeIdentifier`
 * CEL function in this module's `telo.yaml`: NFKC, full Unicode lower-casing,
 * NFKC again, then the catalog `trim` (ECMAScript white space and line
 * terminators). Trimming runs last so the form is idempotent.
 */
export function normalizeIdentifier(text: string): string {
  return text.normalize("NFKC").toLowerCase().normalize("NFKC").trim();
}

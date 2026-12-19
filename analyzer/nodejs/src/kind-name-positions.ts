/**
 * WHERE A DOCUMENT NAMES A KIND — the one reader of every position a manifest
 * writes a kind name in, other than a declaration's own `kind:`: a kind
 * document's `extends:` (and the legacy `capability:`, which named a role), a
 * library's `resources:` and `needs:` entries, and every annotation that names
 * one (`x-telo-ref` and its `callsCoReferrers`, `x-telo-requires-zone`, referrer
 * and resource rules, `x-telo-text-keys`) inside a schema region
 * (`isInSchemaRegion`), through the walk that canonicalizes them
 * (`annotationKindPositions`). An annotation-shaped node outside every schema
 * region is data, never a kind name.
 *
 * Read by the migration engine's `kindName` selector, so a rename of a kind
 * reaches every place the kind is written. Browser-safe.
 */
import { annotationKindPositions } from "./resolve-schema-ref-kinds.js";
import { isInSchemaRegion } from "./schema-region.js";

export interface KindNamePosition {
  /** Key path from the document root to the string naming the kind. */
  readonly path: (string | number)[];
  readonly kind: string;
}

const KIND_DOCUMENTS = new Set(["Telo.Definition", "Telo.Abstract"]);

/** The `kind` of each entry of the mapping at `key`, an entry being a mapping. */
function entryKinds(document: Record<string, unknown>, key: string): KindNamePosition[] {
  const map = document[key];
  if (!map || typeof map !== "object" || Array.isArray(map)) return [];
  const out: KindNamePosition[] = [];
  for (const [name, entry] of Object.entries(map as Record<string, unknown>)) {
    const kind = entry && typeof entry === "object" && !Array.isArray(entry) ? (entry as { kind?: unknown }).kind : undefined;
    if (typeof kind === "string") out.push({ path: [key, name, "kind"], kind });
  }
  return out;
}

/** Every position `document` names a kind at, in document order of the regions above. */
export function kindNamePositions(document: unknown): KindNamePosition[] {
  if (!document || typeof document !== "object" || Array.isArray(document)) return [];
  const doc = document as Record<string, unknown>;
  const out: KindNamePosition[] = [];
  if (typeof doc.kind === "string" && KIND_DOCUMENTS.has(doc.kind)) {
    for (const key of ["extends", "capability"]) {
      if (typeof doc[key] === "string") out.push({ path: [key], kind: doc[key] as string });
    }
  }
  if (doc.kind === "Telo.Library") out.push(...entryKinds(doc, "resources"), ...entryKinds(doc, "needs"));
  out.push(...annotationKindPositions(doc).filter((position) => isInSchemaRegion(position.path)));
  return out;
}

import { normalizeIdentifier } from "@telorun/auth";

/**
 * The text a search compares: two texts match when they read the same in capital
 * letters, with `İ` counting as `I`. Accents count. Never an identity: who
 * somebody is stays the normal form (`normalizeIdentifier`), which keeps ß and
 * ss apart. The order of the steps is normative (`docs/store-contract.md`).
 */
export function foldForSearch(text: string): string {
  return normalizeIdentifier(text)
    .toUpperCase()
    .replace(/I\u0307/g, "I")
    .toLowerCase()
    .replace(/ς/g, "σ")
    .normalize("NFKC");
}

/** A name and its folded form; a name that folds to nothing is none. */
export function namePair(name: string | null | undefined): { name: string | null; foldedName: string | null } {
  const foldedName = name == null ? "" : foldForSearch(name);
  return foldedName === "" ? { name: null, foldedName: null } : { name: name!, foldedName };
}

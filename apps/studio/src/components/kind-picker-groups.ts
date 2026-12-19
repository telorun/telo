import { entryPointOf } from "@telorun/analyzer";
import type { AvailableKind } from "../model";

export interface KindGroup {
  /** The import alias the kinds came from. */
  alias: string;
  kinds: AvailableKind[];
}

/** Entry points first, then by name — the order every list of creatable kinds
 *  uses. A kind that is started on its own (a service, a task) is what an
 *  author reaches for first; the rest are things those use. */
export function compareKinds(a: AvailableKind, b: AvailableKind): number {
  const rank = (kind: AvailableKind) => {
    const entryPoint = entryPointOf(kind.role);
    return entryPoint === "start" || entryPoint === "run" ? 0 : 1;
  };
  return rank(a) - rank(b) || a.kindName.localeCompare(b.kindName);
}

/** Groups the resource picker by the import the kinds came from — the one thing
 *  an author already knows about them. */
export function groupKinds(kinds: AvailableKind[]): KindGroup[] {
  const groups = new Map<string, KindGroup>();
  for (const kind of kinds) {
    let group = groups.get(kind.alias);
    if (!group) {
      group = { alias: kind.alias, kinds: [] };
      groups.set(kind.alias, group);
    }
    group.kinds.push(kind);
  }
  for (const group of groups.values()) group.kinds.sort(compareKinds);
  return Array.from(groups.values()).sort((a, b) => a.alias.localeCompare(b.alias));
}

/** The kinds whose name, import or description holds every word of `query`,
 *  case-insensitively. An empty query keeps them all. */
export function searchKinds(kinds: AvailableKind[], query: string): AvailableKind[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return kinds;
  return kinds.filter((kind) => {
    const text = `${kind.fullKind} ${kind.description ?? ""}`.toLowerCase();
    return words.every((word) => text.includes(word));
  });
}

/** The category chips to offer: whatever the reachable kinds declare, an open
 *  vocabulary derived from the data rather than a list held here.
 *
 *  Categories are authored DISPLAY LABELS, matched case-insensitively so `AI`
 *  and `ai` written by two modules don't become two chips; the first spelling
 *  seen wins. No slug rule is involved — a category never crosses an authorship
 *  boundary here, it only groups kinds already in one workspace. */
export function categoryLabels(kinds: AvailableKind[]): string[] {
  const seen = new Map<string, string>();
  for (const kind of kinds) {
    for (const label of kind.categories) {
      const key = label.toLowerCase();
      if (!seen.has(key)) seen.set(key, label);
    }
  }
  return Array.from(seen.values()).sort((a, b) => a.localeCompare(b));
}

/** The kinds under one category chip, matched the same case-insensitive way the
 *  chips were built. An empty label means "no filter". */
export function filterByCategory(kinds: AvailableKind[], label: string | null): AvailableKind[] {
  if (!label) return kinds;
  const wanted = label.toLowerCase();
  return kinds.filter((kind) => kind.categories.some((c) => c.toLowerCase() === wanted));
}

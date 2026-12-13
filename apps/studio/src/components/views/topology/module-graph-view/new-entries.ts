import type { GraphNewEntry, GraphNode, GraphRowArray } from "@telorun/analyzer";
import type { WireSite } from "./wire";

/** One way to add an entry to a list, as the engine states it. */
export interface NewEntryChoice {
  entry: GraphNewEntry;
  /** "Empty" for the entry the list's own reference site fills; else its variant's title. */
  label: string;
}

/** A model from an engine that predates `addEntries` states one `addEntry`. */
type LegacyArray = GraphRowArray & { addEntry?: { path: string; members: GraphNewEntry["members"] } | null };

/**
 * The entry a list's trailing add row writes: one needing nothing filled in.
 * `undefined` where the engine states nothing about the list (an older one), so
 * the row is drawn and writes an empty entry; `null` where there is none.
 */
export function blankEntryOf(array: GraphRowArray): Pick<GraphNewEntry, "path" | "members"> | null | undefined {
  if (array.addEntries) {
    return array.addEntries.find((entry) => entry.unfilled.length === 0 && entry.variant === undefined) ?? null;
  }
  return (array as LegacyArray).addEntry;
}

/** The list a site appends to, and the entries the engine states for it. */
export function newEntriesOf(
  node: GraphNode,
  site: WireSite,
): { entries: readonly GraphNewEntry[]; steps: boolean } | undefined {
  if (!site.appends || site.plain) return undefined;
  const list = /^(.*)\[\d+\]$/.exec(site.anchor)?.[1];
  if (list === undefined) return undefined;
  const array = node.rowArrays.find((candidate) => candidate.field === list);
  if (array?.addEntries) return { entries: array.addEntries, steps: array.kind === "step" };
  for (const row of node.rows) {
    const branch = row.branches?.find((candidate) => candidate.path === list);
    if (branch?.addEntries) return { entries: branch.addEntries, steps: true };
  }
  return undefined;
}

/**
 * What the add menu offers beside linking and creating: the entry whose
 * reference site the menu's other items fill is "Empty"; every other entry is
 * named by its variant's title — except one that is only another spelling of
 * that reference (all it leaves unfilled is a site those items fill), since
 * linking or creating already writes whichever spelling the resource needs.
 */
export function newEntryChoices(entries: readonly GraphNewEntry[], site: WireSite): NewEntryChoice[] {
  const sites = new Set(site.spellings.map((spelling) => spelling.concretePath));
  let emptied = false;
  const choices: NewEntryChoice[] = [];
  for (const entry of entries) {
    const empty = !emptied && entry.unfilled.some((path) => sites.has(path));
    if (empty) {
      emptied = true;
    } else if (entry.unfilled.length > 0 && entry.unfilled.every((path) => sites.has(path))) {
      continue;
    }
    choices.push({ entry, label: empty ? "Empty" : (entry.variantLabel ?? entry.variant ?? "Empty") });
  }
  return choices;
}

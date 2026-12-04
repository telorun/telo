import { parseExportEntry } from "./flatten-for-analyzer.js";

/** The two export lists of a `Telo.Library`. A kind and an instance or shape may
 *  share a name, so each list is judged on its own. */
export type ExportList = "kinds" | "resources";

/** An entry exporting a name an earlier entry of the same list already exports. */
export interface ExportDuplicate {
  readonly list: ExportList;
  readonly index: number;
  readonly entry: string;
  /** The earliest entry exporting the same name. */
  readonly firstIndex: number;
  readonly firstEntry: string;
  readonly name: string;
}

/**
 * Every entry of `exports.kinds` / `exports.resources` exporting a name an earlier
 * entry of the same list exports — `A.Table` beside `B.Table`, `Table` twice, or a
 * local name beside a re-export of it. An importer names an export by its name
 * alone, so one name exported twice resolves to one of them only; it is refused
 * even when both lead to the same owner. A non-string entry is `INVALID_EXPORT`'s.
 * The one rule both analyzers and both kernels read.
 */
export function exportDuplicates(exportsBlock: unknown): ExportDuplicate[] {
  if (!exportsBlock || typeof exportsBlock !== "object" || Array.isArray(exportsBlock)) return [];
  const out: ExportDuplicate[] = [];
  for (const list of ["kinds", "resources"] as const) {
    const entries = (exportsBlock as Record<string, unknown>)[list];
    if (!Array.isArray(entries)) continue;
    const first = new Map<string, number>();
    entries.forEach((entry, index) => {
      if (typeof entry !== "string") return;
      const { name } = parseExportEntry(entry);
      const earlier = first.get(name);
      if (earlier === undefined) {
        first.set(name, index);
        return;
      }
      out.push({ list, index, entry, firstIndex: earlier, firstEntry: entries[earlier] as string, name });
    });
  }
  return out;
}

/** The diagnostic code of a duplicate; the kernels raise it `ERR_`-prefixed. */
export function exportDuplicateCode(duplicate: ExportDuplicate): "EXPORT_KIND_DUPLICATE" | "EXPORT_RESOURCE_DUPLICATE" {
  return duplicate.list === "kinds" ? "EXPORT_KIND_DUPLICATE" : "EXPORT_RESOURCE_DUPLICATE";
}

/** What is wrong with a duplicate, after the place it is written: `exports.<list>[<index>]: `. */
export function exportDuplicateSentence(duplicate: ExportDuplicate): string {
  const what = duplicate.list === "kinds" ? "a kind" : "an instance or a shape";
  return (
    `'${duplicate.entry}' exports the name '${duplicate.name}', which exports.${duplicate.list}[${duplicate.firstIndex}] ` +
    `('${duplicate.firstEntry}') already exports. An importer names ${what} by its exported name alone, so each ` +
    `name is exported once — remove one of the two entries.`
  );
}

/** How many lines of its tables one report writes, and which. */
import type { ChartCells } from "@telorun/visualization";

export const MOST_LINES = 5_000;
/** Every table is sure of its first lines; past 250 tables, of an equal share, so that the report still holds them. */
const SURE_LINES = 20;

/** A table chart's lines as plain texts. */
export interface ReportTable {
  readonly head: ChartCells["head"];
  readonly headings: number;
  readonly aligns: ChartCells["aligns"];
  readonly lines: readonly (readonly { readonly text: string }[])[];
}

export interface Cut {
  /** By the table's panel, in the order given, which is reading order. */
  readonly tables: readonly (readonly [number, ReportTable])[];
  /** Of each table that lost lines: how many it shows of how many. */
  readonly left: ReadonlyMap<number, { readonly count: number; readonly total: number }>;
}

export function cutTables(tables: ReadonlyMap<number, ChartCells>): Cut {
  const assured = Math.min(SURE_LINES, Math.floor(MOST_LINES / Math.max(1, tables.size)));
  let rest = MOST_LINES;
  for (const { lines } of tables.values()) rest -= Math.min(lines.length, assured);
  const left = new Map<number, { count: number; total: number }>();
  const kept = [...tables].map(([panel, { head, headings, aligns, lines }]): [number, ReportTable] => {
    const sure = Math.min(lines.length, assured);
    const beyond = Math.max(0, Math.min(lines.length - sure, rest));
    rest -= beyond;
    const count = sure + beyond;
    if (count < lines.length) left.set(panel, { count, total: lines.length });
    const written = lines.slice(0, count).map((line) => line.map(({ text }) => ({ text })));
    return [panel, { head, headings, aligns, lines: written }];
  });
  return { tables: kept, left };
}

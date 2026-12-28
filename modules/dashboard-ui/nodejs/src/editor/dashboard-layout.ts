import type { DashboardDocument, Path } from "./dashboard-document.js";
import { isMapping } from "./document-writer.js";

/** A list of cells and what holds it. */
export interface CellList {
  readonly path: Path;
  /** The panel it is in, null for the dashboard's own grid. */
  readonly holder: Path | null;
  /** The tab it is in. */
  readonly tab?: number;
}

const cellsOf = (document: DashboardDocument, list: Path): readonly unknown[] => {
  const cells = document.at(list);
  return Array.isArray(cells) ? cells : [];
};

/** The lists of cells a panel holds. */
export function listsIn(document: DashboardDocument, panel: Path): readonly CellList[] {
  const value = document.at(panel);
  if (!isMapping(value)) return [];
  if (value.kind === "Dashboards.SectionPanel") return [{ path: [...panel, "cells"], holder: panel }];
  if (value.kind === "Dashboards.TabsPanel" && Array.isArray(value.tabs)) return value.tabs.map((_, tab) => ({ path: [...panel, "tabs", tab, "cells"], holder: panel, tab }));
  return [];
}

/** Every list of cells, in the order they are read. */
export function cellLists(document: DashboardDocument): readonly CellList[] {
  const from = (list: CellList): CellList[] => [list, ...cellsOf(document, list.path).flatMap((_, index) => listsIn(document, [...list.path, index, "panel"]).flatMap(from))];
  return from({ path: ["cells"], holder: null });
}

/** Every panel, in the order they are read, the one a repeat holds among them. */
export function panelPaths(document: DashboardDocument, list: Path = ["cells"]): readonly Path[] {
  const within = (panel: Path): Path[] => {
    const value = document.at(panel);
    const inner = isMapping(value) && value.kind === "Dashboards.RepeatPanel" ? within([...panel, "panel"]) : [];
    return [panel, ...inner, ...listsIn(document, panel).flatMap(({ path }) => panelPaths(document, path))];
  };
  return cellsOf(document, list).flatMap((_, index) => within([...list, index, "panel"]));
}

/** What is told of the places of a document by the innermost panel each is in, by its pointer; what is in none by "". */
export function byPanel<T extends { readonly pointer: string }>(document: DashboardDocument, told: readonly T[]): ReadonlyMap<string, readonly T[]> {
  const panels = new Set(told.length === 0 ? [] : panelPaths(document).map(pointerOf));
  const found = new Map<string, T[]>();
  for (const each of told) {
    let panel = each.pointer;
    while (panel !== "" && !panels.has(panel)) panel = panel.slice(0, panel.lastIndexOf("/"));
    found.set(panel, [...(found.get(panel) ?? []), each]);
  }
  return found;
}

/** The cell a panel stands in, null for the one a repeat holds. */
export const cellOf = (panel: Path): Path | null => (panel.at(-1) === "panel" && typeof panel.at(-2) === "number" ? panel.slice(0, -1) : null);

/** A name no panel of a list has, beginning as asked. The tabs of one panel share their names. */
export function freeName(document: DashboardDocument, list: Path, wanted: string): string {
  const siblings = list.includes("tabs") && list.at(-3) === "tabs" ? listsIn(document, list.slice(0, -3)).map(({ path }) => path) : [list];
  const taken = siblings.flatMap((path) => cellsOf(document, path)).map((cell) => (isMapping(cell) && isMapping(cell.panel) ? cell.panel.name : undefined));
  if (!taken.includes(wanted)) return wanted;
  for (let count = 2; ; count += 1) if (!taken.includes(`${wanted}${count}`)) return `${wanted}${count}`;
}

export const pointerOf = (path: Path): string => path.map((step) => `/${String(step).replaceAll("~", "~0").replaceAll("/", "~1")}`).join("");

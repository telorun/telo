/** The columns a page's grid has. */
export const GRID_COLUMNS = 12;

/** One cell in its row: the column it starts at, from 1, and how many it takes. */
export interface PlacedCell<Cell> {
  readonly column: number;
  readonly columns: number;
  readonly cell: Cell;
}

/**
 * The cells of a grid row by row, as a page wider than a phone places them:
 * from the left, a cell that no longer fits starting the next row.
 */
export function gridRows<Cell extends { readonly columns?: unknown }>(cells: readonly Cell[]): PlacedCell<Cell>[][] {
  const rows: PlacedCell<Cell>[][] = [];
  let taken = GRID_COLUMNS;
  for (const cell of cells) {
    const columns = Number(cell.columns ?? GRID_COLUMNS);
    if (taken + columns > GRID_COLUMNS) {
      rows.push([]);
      taken = 0;
    }
    rows.at(-1)!.push({ column: taken + 1, columns, cell });
    taken += columns;
  }
  return rows;
}

/** The spans of one grid cell as written, each optional. A member holding nothing is one left out. */
export interface GridCellSpans {
  columns?: number | null;
  compactColumns?: number | null;
}

/** The grid's whole width in columns, and what a span left out takes. */
const GRID_COLUMNS = 12;

/** Both spans of a cell, each left out one filled. */
export function gridSpans({ columns, compactColumns }: GridCellSpans): { columns: number; compactColumns: number } {
  return { columns: columns ?? GRID_COLUMNS, compactColumns: compactColumns ?? GRID_COLUMNS };
}

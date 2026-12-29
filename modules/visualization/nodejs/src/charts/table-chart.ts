import { CellTable } from "../cell-table.js";
import { asJson } from "../chart-expressions.js";
import type { ColumnValue } from "../chart-input.js";
import type { ChartCell, ChartKind, PreparedKind } from "../chart-kind.js";
import { FigureReader } from "../figure-reader.js";

/** The rows in their order, a line each. */
export const tableChart: ChartKind = {
  prepare(request): PreparedKind {
    const { input } = request;
    const reader = new FigureReader(request);
    const columns = (input.chart.columns as readonly ColumnValue[]).map((column, index) => reader.column(`columns/${index}`, column));
    const aligns = columns.map(({ type }) => (type === "number" ? "end" : "start") as "start" | "end");
    const head = [columns.map(({ heading }, index) => ({ text: heading, span: 1, align: aligns[index]! }))];
    const line = (row: number): readonly ChartCell[] =>
      columns.map((column) => ({ value: asJson(column.at(row) ?? null), text: column.write(column.at(row)), rows: [row] }));
    const fieldsOf = (cells: readonly ChartCell[]) => cells.map(({ text }, index) => ({ title: columns[index]!.heading, text })).filter(({ text }) => text !== "");
    const table = new CellTable(request, {
      head,
      headings: 0,
      aligns,
      count: input.rows.length,
      grouped: false,
      line,
      data: (row, cells) => [{ from: 0, to: columns.length - 1, rows: [row], fields: () => fieldsOf(cells) }],
    });
    return {
      legend: { title: null, entries: [], ramp: null },
      tables: () => [
        {
          overlay: null,
          columns: head[0]!.map(({ text, align }) => ({ title: text, align })),
          rows: reader.rows.map(line),
        },
      ],
      cells: () => ({ head, headings: 0, aligns, lines: reader.rows.map(line) }),
      draw: (height) => table.draw(height),
      naturalHeight: () => table.naturalHeight(),
    };
  },
};

import type { ChartCell, ChartCells, ChartTable } from "@telorun/visualization";
import type { CSSProperties, ReactNode } from "react";
import { DestinationAnchor, type ResolvedDestination } from "../destination.js";
import { useHostStore } from "../host.js";
import { linkAddress } from "../link-address.js";

type Align = "start" | "middle" | "end";

const aligned = (align: Align) => (align === "start" ? undefined : align === "middle" ? "center" : "end");

/** Where pressing what stands for one row leads. */
type LeadsTo = (row: number) => ResolvedDestination | undefined;

/** The row all of `cells` are of, where it is one row alone. */
function rowOf(cells: readonly ChartCell[]): number | undefined {
  const row = cells[0]?.rows[0];
  return row !== undefined && cells.every(({ rows }) => rows.length === 1 && rows[0] === row) ? row : undefined;
}

const words = (cells: readonly ChartCell[]): string => cells.map(({ text }) => text).filter((text) => text !== "").join(", ");

/** The link over what is pressed; nothing where it leads nowhere. */
function Lead({ destination, naming }: { destination: ResolvedDestination | undefined; naming: string }): ReactNode {
  const store = useHostStore();
  const href = destination && linkAddress(store, destination.address);
  return href === undefined ? null : <DestinationAnchor destination={destination!} href={href} naming={naming} data-telo-part="press" aria-label={naming} />;
}

const HOLDS_PRESS: CSSProperties = { position: "relative" };
const PRESSED_THROUGH: CSSProperties = { position: "static" };

/** A line that is of one row leads as a whole; of others, each cell of one row. */
function Line({ cells, headings, aligns, leadsTo }: { cells: readonly ChartCell[]; headings: number; aligns: ChartCells["aligns"]; leadsTo?: LeadsTo }): ReactNode {
  const row = leadsTo && rowOf(cells);
  const whole = row === undefined ? undefined : leadsTo!(row);
  return (
    <tr data-telo-part="table-row" style={whole && HOLDS_PRESS}>
      {cells.map((cell, at) => {
        const own = leadsTo && row === undefined && at >= headings ? rowOf([cell]) : undefined;
        const shown = { "data-telo-part": "table-cell", "data-align": aligned(aligns[at]!), style: whole && at === 0 ? PRESSED_THROUGH : undefined };
        const held = (
          <>
            {whole && at === 0 && <Lead destination={whole} naming={words(cells)} />}
            {own !== undefined && <Lead destination={leadsTo!(own)} naming={words([...cells.slice(0, headings), cell])} />}
            {cell.text}
          </>
        );
        return at < headings ? (
          <th key={at} {...shown} scope="row">
            {held}
          </th>
        ) : (
          <td key={at} {...shown}>
            {held}
          </td>
        );
      })}
    </tr>
  );
}

function Lines({ head, headings, aligns, lines, leadsTo }: ChartCells & { leadsTo?: LeadsTo }): ReactNode {
  return (
    <table data-telo-part="table-grid">
      <thead data-telo-part="table-head">
        {head.map((line, at) => (
          <tr key={at}>
            {line.map(({ text, span, align }, cell) => (
              <th key={cell} data-telo-part="table-header-cell" data-align={aligned(align)} scope={span > 1 ? "colgroup" : "col"} colSpan={span}>
                {text}
              </th>
            ))}
          </tr>
        ))}
      </thead>
      <tbody data-telo-part="table-body">
        {lines.map((line, at) => (
          <Line key={at} cells={line} headings={headings} aligns={aligns} leadsTo={leadsTo} />
        ))}
      </tbody>
    </table>
  );
}

/** The rows of a chart in words, the alternative to its picture: its own, then each overlay's. */
export const tablesOf = (tables: readonly ChartTable[]): readonly ChartCells[] =>
  tables.map(({ overlay, columns, rows }) => ({
    head: [columns.map(({ title, align }) => ({ text: title, span: 1, align }))],
    headings: 0,
    aligns: columns.map(({ align }) => align),
    lines: rows.map((row, at) => row.map((cell) => ({ ...cell, rows: overlay === null ? [at] : [] }))),
  }));

export function ChartLines({ tables, label, leadsTo }: { tables: readonly ChartCells[]; label: string; leadsTo?: LeadsTo }): ReactNode {
  return (
    <div data-telo-part="chart-table" role="region" aria-label={label} tabIndex={0}>
      {tables.map((table, index) => (
        <Lines key={index} {...table} leadsTo={leadsTo} />
      ))}
    </div>
  );
}

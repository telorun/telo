import { stack, pieceBlock, keep, type Block, type Piece } from "./pagination.js";
import { halved, lined, RULE, type Run, type TextMeasuring } from "./text-pieces.js";

export type Align = "left" | "center" | "right";

export interface TableCell {
  readonly runs: readonly Run[];
  /** How many columns a heading stands over. */
  readonly span?: number;
  readonly align?: Align;
}

export interface Table {
  readonly head: readonly (readonly TableCell[])[];
  readonly body: readonly (readonly TableCell[])[];
  readonly aligns: readonly Align[];
  /** How many columns at the start of a line head it; they stand again where the columns take more than one table. */
  readonly headings: number;
}

/** Between the words of two columns, and above and below those of a line. */
const GAP = 10;
const AIR = 3;

/** A real table, every line and column of it: one too wide for the page is set as several, one under another. */
export function tableBlock(table: Table, x: number, width: number, measuring: TextMeasuring): Block {
  const tables = columnSets(table, width, measuring.width).map(({ columns, widths }): Block => {
    const total = widths.reduce((sum, own) => sum + own, 0) + GAP * (widths.length - 1);
    const line = (cells: readonly (TableCell & { width: number })[], head: boolean): Block => pieceBlock(linePiece(x, total, cells.map((cell) => ({ ...cell, runs: lined(cell.runs, cell.width, measuring, { bold: head }) })), head));
    return {
      type: "table",
      header: table.head.map((cells) => line(spanned(cells, columns, widths), true)),
      rows: table.body.map((cells) => line(columns.map((column, at) => ({ ...cells[column]!, align: table.aligns[column], width: widths[at]! })), false)),
    };
  });
  return tables.length === 1 ? tables[0]! : stack(8, tables.map(keep));
}

/** The cells of a heading line over the columns a table takes. */
function spanned(cells: readonly TableCell[], columns: readonly number[], widths: readonly number[]): (TableCell & { width: number })[] {
  let start = 0;
  return cells.flatMap((cell) => {
    const [from, to] = [start, (start += cell.span ?? 1)];
    const own = widths.filter((_, at) => columns[at]! >= from && columns[at]! < to);
    return own.length === 0 ? [] : [{ ...cell, width: own.reduce((sum, width) => sum + width, GAP * (own.length - 1)) }];
  });
}

interface ColumnSet {
  readonly columns: readonly number[];
  readonly widths: readonly number[];
}

/** Which columns stand together and how wide: each at least its longest word, the room left going to the wider ones. */
function columnSets({ head, body, aligns, headings }: Table, width: number, widthOf: TextMeasuring["width"]): ColumnSet[] {
  const headed = Math.min(headings, aligns.length - 1);
  const most = (width - GAP * headed) / (headed + 1);
  const columns = aligns.map((_, column) => {
    const texts = body.map((cells) => ({ text: textOf(cells[column]!), bold: false }));
    for (const line of head) {
      let at = 0;
      for (const cell of line) {
        if (at === column && (cell.span ?? 1) === 1) texts.push({ text: textOf(cell), bold: true });
        at += cell.span ?? 1;
      }
    }
    let [natural, word] = [1, 1];
    for (const { text, bold } of texts) {
      natural = Math.max(natural, widthOf(text, bold) + 1);
      for (const part of text.split(/\s+/)) word = Math.max(word, widthOf(part, bold) + 1);
    }
    return { natural, least: Math.min(word, most) };
  });
  const fixed = columns.slice(0, headed).map((_, column) => column);
  const sets: number[][] = [];
  let set = [...fixed];
  const least = (all: readonly number[]) => all.reduce((sum, column) => sum + columns[column]!.least, GAP * (all.length - 1));
  for (let column = headed; column < columns.length; column++) {
    if (set.length > headed && least([...set, column]) > width) {
      sets.push(set);
      set = [...fixed];
    }
    set.push(column);
  }
  sets.push(set);
  return sets.map((own) => {
    const room = width - GAP * (own.length - 1);
    const sum = (part: "natural" | "least") => own.reduce((all, column) => all + columns[column]![part], 0);
    const [natural, floor] = [sum("natural"), sum("least")];
    const widths = own.map((column) => {
      const { natural: wanted, least: kept } = columns[column]!;
      if (natural <= room) return wanted + (room - natural) / own.length;
      return kept + ((room - floor) * (wanted - kept)) / (natural - floor);
    });
    return { columns: own, widths };
  });
}

const textOf = ({ runs }: TableCell): string => runs.map(({ text }) => text).join("");

function linePiece(x: number, width: number, cells: readonly (TableCell & { width: number })[], head: boolean): Piece {
  return {
    x,
    width,
    node: {
      stack: [
        {
          columns: cells.map((cell) => ({ width: cell.width, text: cell.runs.length > 0 ? cell.runs : " ", alignment: cell.align ?? "left", bold: head })),
          columnGap: GAP,
          margin: [0, AIR, 0, AIR],
        },
        { canvas: [{ type: "line", x1: 0, y1: 0, x2: width, y2: 0, lineWidth: head ? 1 : 0.5, lineColor: head ? "#5f6368" : RULE }] },
      ],
    },
    split() {
      const halves = cells.map((cell) => halved(cell.runs));
      if (halves.every((half) => half === undefined)) return undefined;
      const part = (side: 0 | 1) => cells.map((cell, at) => ({ ...cell, runs: halves[at]?.[side] ?? (side === 0 ? cell.runs : []) }));
      return [linePiece(x, width, part(0), head), linePiece(x, width, part(1), head)];
    },
  };
}

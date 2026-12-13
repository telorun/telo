import type { IBufferLine, ILink, ILinkProvider, Terminal } from "@xterm/xterm";

const URL_PATTERN = /https?:\/\/[^\s"'<>`\\^{|}]+/g;
const TRAILING_PUNCTUATION = /[.,;:!?)\]]+$/;

/** The http(s) URLs in a line of output, with the offset each starts at. */
export function findUrls(text: string): { url: string; index: number }[] {
  return [...text.matchAll(URL_PATTERN)].map((m) => ({ url: m[0].replace(TRAILING_PUNCTUATION, ""), index: m.index }));
}

/** One terminal cell as the buffer holds it: its characters and its width,
 *  which is 0 for the trailing half of a wide character. */
export interface OutputCell {
  chars: string;
  width: number;
}

/** The cell a UTF-16 index of the joined text sits in: 0-based row, 1-based
 *  column, and the columns it spans. */
export interface CellPosition {
  row: number;
  column: number;
  width: number;
}

/**
 * The text of wrapped rows of cells joined, and for each UTF-16 index the
 * cell holding it — a wide character is two columns and one index, so an
 * offset into the text is not a column.
 */
export function joinCells(rows: readonly (readonly OutputCell[])[]): { text: string; positions: CellPosition[] } {
  let text = "";
  const positions: CellPosition[] = [];
  rows.forEach((cells, row) => {
    cells.forEach((cell, x) => {
      if (cell.width === 0) return;
      const chars = cell.chars === "" ? " " : cell.chars;
      text += chars;
      for (let i = 0; i < chars.length; i++) positions.push({ row, column: x + 1, width: cell.width });
    });
  });
  return { text, positions };
}

function cellsOf(line: IBufferLine): OutputCell[] {
  const cells: OutputCell[] = [];
  for (let x = 0; x < line.length; x++) {
    const cell = line.getCell(x);
    if (cell) cells.push({ chars: cell.getChars(), width: cell.getWidth() });
  }
  return cells;
}

/**
 * A link provider over the terminal's URLs. `targetOf` decides each: the
 * address a click opens, or null for text that is not a link.
 */
export function terminalLinkProvider(
  term: Terminal,
  targetOf: (url: string) => string | null,
  open: (address: string) => void,
): ILinkProvider {
  return {
    provideLinks(y, callback) {
      const buffer = term.buffer.active;
      let first = y - 1;
      while (first > 0 && buffer.getLine(first)?.isWrapped) first--;
      const rows: OutputCell[][] = [];
      for (let i = first; ; i++) {
        const line = buffer.getLine(i);
        if (!line || (i > first && !line.isWrapped)) break;
        rows.push(cellsOf(line));
      }
      const { text, positions } = joinCells(rows);
      const links: ILink[] = [];
      for (const { url, index } of findUrls(text)) {
        const target = targetOf(url);
        if (target === null) continue;
        const start = positions[index]!;
        const end = positions[index + url.length - 1]!;
        links.push({
          range: {
            start: { x: start.column, y: first + start.row + 1 },
            end: { x: end.column + end.width - 1, y: first + end.row + 1 },
          },
          text: url,
          activate: () => open(target),
        });
      }
      callback(links.length > 0 ? links : undefined);
    },
  };
}

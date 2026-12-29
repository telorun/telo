/**
 * Draws lines of cells under lines of headings: as many lines and columns as there is room for,
 * and in words how many more there are. Only what may be drawn is measured, so a table of ten
 * thousand rows costs what is seen of it.
 */

import { baselineDrop, chartArea, lineHeight, PADDING } from "./chart-frame.js";
import type { ChartCell, ChartCells, ChartRequest, DrawnChart } from "./chart-kind.js";
import { drawnFigure, inFigure } from "./figure-reader.js";
import { SceneCanvas, type DrawnDatum } from "./scene-canvas.js";
import { segmentPath, type Rectangle } from "./scene-geometry.js";
import type { ValueField } from "./value-field.js";

/** Between the words of two columns. */
const GAP = 16;
/** Above and below the words of a line, together. */
const AIR = 6;
/** A column is never narrower while there are others to leave out. */
const NARROWEST = 36;

export interface TableSource extends Pick<ChartCells, "head" | "headings" | "aligns"> {
  readonly count: number;
  line(index: number): readonly ChartCell[];
  /** The first columns of a line are left empty where they say what the line above said. */
  readonly grouped: boolean;
  /** What of a line can be pointed at: the line itself, or each of its cells. */
  data(index: number, cells: readonly ChartCell[]): readonly { readonly from: number; readonly to: number; readonly rows: readonly number[]; readonly fields: () => readonly ValueField[] }[];
}

export class CellTable {
  private readonly width: number;
  /** Of one line. */
  private readonly height: number;
  private readonly columns: number;
  /** Those the height offered has room for. */
  private readonly lines: (readonly ChartCell[])[];

  constructor(
    private readonly request: ChartRequest,
    private readonly source: TableSource,
  ) {
    const { theme } = request.input;
    const area = chartArea(request.input);
    this.width = area.width;
    this.height = lineHeight(theme) + AIR;
    this.columns = Math.min(source.aligns.length, Math.max(1, Math.floor((this.width + GAP) / (NARROWEST + GAP))));
    this.lines = Array.from({ length: this.shownIn(area, false) }, (_, index) => source.line(index));
    for (const heading of source.head.flat()) request.texts.ask(heading.text, 600);
    for (const line of this.lines) for (const { text } of line.slice(0, this.columns)) request.texts.ask(text);
  }

  /** How many lines are written: all, or one less than there is room for, whose place says how many more there are of lines or columns. */
  private shownIn({ height }: Rectangle, narrowed: boolean): number {
    const { count, head } = this.source;
    // A whole number of lines, however it was rounded.
    const room = Math.max(0, Math.floor(height / this.height + 1e-6) - head.length);
    return count + (narrowed ? 1 : 0) > room ? Math.min(count, Math.max(0, room - 1)) : count;
  }

  naturalHeight(): number {
    const { count, head, aligns } = this.source;
    const narrowed = this.widths().length < aligns.length;
    return 2 * PADDING + (head.length + count + (narrowed ? 1 : 0)) * this.height;
  }

  /** The width of each column drawn, wide ones giving way first, and what is left shared out. */
  private widths(): readonly number[] {
    const { texts } = this.request;
    const { head, aligns } = this.source;
    const natural = aligns.slice(0, this.columns).map((_, column) => texts.widest(this.lines.map((line) => line[column]!.text)));
    for (const line of head) {
      let column = 0;
      for (const { text, span } of line) {
        if (span === 1 && column < natural.length) natural[column] = Math.max(natural[column]!, texts.width(text, 600));
        column += span;
      }
    }
    for (let kept = natural.length; ; kept--) {
      const room = this.width - GAP * (kept - 1);
      const own = natural.slice(0, kept);
      const total = own.reduce((sum, width) => sum + width, 0);
      const all = kept === aligns.length;
      if (total <= room) return all ? own.map((width) => width + (room - total) / kept) : own;
      let [left, most] = [room, 0];
      [...own].sort((a, b) => a - b).some((width, index) => {
        most = left / (kept - index);
        left -= width;
        return width > most;
      });
      if (most >= NARROWEST || kept === 1) return own.map((width) => Math.min(width, Math.max(0, most)));
    }
  }

  draw(offered: number): DrawnChart {
    const { texts, input, writer } = this.request;
    const { theme, words } = input;
    const { head, aligns, headings, grouped, count } = this.source;
    const { height } = this;
    const area = chartArea({ width: input.width, height: offered });
    const data: DrawnDatum[] = [];
    const canvas = new SceneCanvas(data);
    const widths = this.widths();
    const written = this.shownIn(area, widths.length < aligns.length);
    const lefts: number[] = [];
    widths.reduce((x, width) => (lefts.push(x), x + width + GAP), area.x);
    const end = (column: number): number => lefts[column]! + widths[column]!;
    const right = end(widths.length - 1);
    const write = (text: string, from: number, to: number, align: "start" | "middle" | "end", y: number, paint: { readonly fill: string; readonly weight?: 600 }, whole = false): void => {
      const room = end(to) - lefts[from]!;
      // Half a number is another number.
      const shown = whole && texts.width(text) > room ? "…" : texts.fit(text, room, paint.weight ?? 400);
      const x = align === "start" ? lefts[from]! : align === "end" ? end(to) : (lefts[from]! + end(to)) / 2;
      if (shown !== "") canvas.draw({ type: "text", text: shown, x, y: y + height / 2 + baselineDrop(theme), ...(align === "start" ? {} : { anchor: align }), ...paint });
    };

    head.forEach((line, index) => {
      let column = 0;
      for (const { text, span, align } of line) {
        const last = Math.min(column + span, widths.length) - 1;
        if (last >= column) write(text, column, last, align, area.y + index * height, { fill: theme.text, weight: 600 });
        column += span;
      }
    });
    const top = area.y + head.length * height;
    const rule = (y: number, stroke: string): void => canvas.draw({ type: "path", d: segmentPath({ x: area.x, y }, { x: right, y }), stroke, strokeWidth: 1 });
    rule(top, theme.axis);
    this.lines.slice(0, written).forEach((line, index) => {
      const y = top + index * height;
      if (index > 0) rule(y, theme.grid);
      const places = this.source.data(index, line).flatMap(({ from, to, rows, fields }) => {
        if (from >= widths.length) return [];
        const box = { x: lefts[from]! - GAP / 2, y, width: end(Math.min(to, widths.length - 1)) - lefts[from]! + GAP, height };
        return [{ from, to, datum: canvas.datum({ ...inFigure, rows, anchor: { x: box.x + box.width / 2, y: y + height / 2 }, hit: { type: "rectangle", ...box }, along: data.length, fields }) }];
      });
      let repeats = grouped && index > 0;
      line.slice(0, widths.length).forEach(({ text }, column) => {
        repeats &&= column < headings - 1 && text === this.lines[index - 1]![column]!.text;
        if (repeats) return;
        const before = canvas.nodes.length;
        write(text, column, column, aligns[column]!, y, { fill: theme.text }, aligns[column] === "end");
        const place = places.find(({ from, to }) => column >= from && column <= to);
        const node = canvas.nodes[before];
        if (node !== undefined && place !== undefined) canvas.nodes[before] = { ...node, datum: place.datum };
      });
    });

    const more = [
      ...(count > written ? [[words.phrases.moreRows, count - written] as const] : []),
      ...(aligns.length > widths.length ? [[words.phrases.moreColumns, aligns.length - widths.length] as const] : []),
    ].map(([phrase, left]) => writer.phrase(phrase, { count: left }, { count: writer.number(undefined)(left) }));
    if (more.length > 0) {
      const y = top + written * height;
      canvas.draw({ type: "text", text: more.join(", "), x: area.x, y: Math.min(y, area.y + area.height - height) + height / 2 + baselineDrop(theme), fill: theme.mutedText });
    }
    return drawnFigure(area, canvas.nodes, data);
  }
}

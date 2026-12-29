/** A drawn dashboard as the parts of a report, placed by `parent`, `grid`, `row`, `column` and `columns` alone. */
import type { DrawnPanel } from "@telorun/dashboard";
import { markdownBlocks } from "./markdown-blocks.js";
import { keep, pieceBlock, stack, type Block, type Piece } from "./pagination.js";
import type { ReportTable } from "./report-cut.js";
import { tableBlock, type Align } from "./table-blocks.js";
import { framed, MUTED, paragraph, type TextMeasuring, type TextStyle } from "./text-pieces.js";

/** The columns a dashboard's grid has. */
const COLUMNS = 12;
/** Between two cells of a row, and two rows of a grid, in points. */
export const GRID_GAP = 12;
const INSIDE = 4;
const FAILED = "#b3261e";

/** What a report shows of a drawn panel. */
export type ReportPanel = Pick<
  DrawnPanel,
  "path" | "kind" | "parent" | "grid" | "row" | "column" | "columns" | "title" | "description" | "tabs" | "failure" | "drawable" | "text" | "picture"
>;

export interface ReportSetting extends TextMeasuring {
  /** What stands for a part only a page shows, in the report's language. */
  readonly notDrawn: string;
  /** What is written under a panel that left something out, by its place. */
  readonly notes: ReadonlyMap<number, string>;
  /** The lines of each chart that is itself a table, by its panel's place. */
  readonly tables: ReadonlyMap<number, ReportTable>;
}

export function reportBlock(dashboard: { readonly title: string; readonly panels: readonly ReportPanel[] }, width: number, setting: ReportSetting): Block {
  return new Report(dashboard.panels, setting).whole(dashboard.title, width);
}

/** A chart as it was drawn, or smaller in the same proportions. */
function drawing(x: number, width: number, svg: string, drawn: number, height: number): Piece {
  return { x, width, height, node: { svg, width: drawn, height }, lowered: (to) => drawing(x, width, svg, (drawn * to) / height, to) };
}

interface Held {
  readonly panel: ReportPanel;
  readonly at: number;
}

class Report {
  private readonly held = new Map<number | null, Held[]>();

  constructor(
    panels: readonly ReportPanel[],
    private readonly setting: ReportSetting,
  ) {
    panels.forEach((panel, at) => {
      const beside = this.held.get(panel.parent);
      if (beside) beside.push({ panel, at });
      else this.held.set(panel.parent, [{ panel, at }]);
    });
  }

  whole(title: string, width: number): Block {
    return stack(GRID_GAP, [this.heading(0, width, title, this.setting.size * 1.6), this.grid(this.held.get(null) ?? [], 0, width)]);
  }

  private heading(x: number, width: number, text: string, fontSize: number, style: TextStyle = {}): Block {
    return pieceBlock(paragraph(x, width, [{ text }], this.setting, { fontSize, bold: true, ...style }), true);
  }

  /** One grid, its rows kept whole, a column of cells widened and placed as on the dashboard. */
  private grid(cells: readonly Held[], x: number, width: number): Block {
    const rows = new Map<number, Held[]>();
    for (const cell of cells) {
      const row = rows.get(cell.panel.row);
      if (row) row.push(cell);
      else rows.set(cell.panel.row, [cell]);
    }
    const along = (columns: number) => Math.floor((columns * (width + GRID_GAP)) / COLUMNS);
    return stack(
      GRID_GAP,
      [...rows]
        .sort(([a], [b]) => a - b)
        .map(([, row]) => keep({ type: "columns", cells: row.map((cell) => this.panel(cell, x + along(cell.panel.column - 1), along(cell.panel.columns) - GRID_GAP)) })),
    );
  }

  private panel({ panel, at }: Held, x: number, width: number): Block {
    const { size } = this.setting;
    const container = panel.kind === "Dashboards.SectionPanel" || panel.kind === "Dashboards.TabsPanel";
    // What is not drawn says which panel it is, with or without a title.
    const boxed = panel.failure !== null || !panel.drawable;
    const title = panel.title ?? (boxed ? panel.path.slice(panel.path.lastIndexOf(".") + 1) : null);
    const blocks: Block[] = [];
    if (title) blocks.push(this.heading(x, width, title, size * (container ? 1.3 : 1.15)));
    if (panel.description) blocks.push(pieceBlock(paragraph(x, width, [{ text: panel.description }], this.setting, { color: MUTED }), true));
    blocks.push(...this.content(panel, at, x, width));
    return keep(stack(container ? GRID_GAP : INSIDE, blocks));
  }

  private content(panel: ReportPanel, at: number, x: number, width: number): Block[] {
    const { notDrawn, notes, tables } = this.setting;
    const text = notes.get(at);
    const note = text === undefined ? [] : [pieceBlock(paragraph(x, width, [{ text }], this.setting, { color: MUTED }))];
    if (panel.failure) return [pieceBlock(framed(x, width, [{ text: panel.failure.message }], this.setting, FAILED))];
    if (!panel.drawable) return [pieceBlock(framed(x, width, [{ text: notDrawn }], this.setting, MUTED))];
    const cells = tables.get(at);
    if (cells) return [this.table(cells, x, width), ...note];
    if (panel.picture) {
      const { svg, width: drawn, height } = panel.picture;
      return [pieceBlock(drawing(x, width, svg, drawn, height))];
    }
    if (panel.text !== null) return [stack(INSIDE, markdownBlocks(panel.text, x, width, this.setting))];
    const inside = this.held.get(at) ?? [];
    const gridOf = (grid: number) => this.grid(inside.filter((cell) => cell.panel.grid === grid), x, width);
    if (panel.kind === "Dashboards.TabsPanel") {
      return panel.tabs.map((name, index) => stack(INSIDE, [this.heading(x, width, name, this.setting.size * 1.15, { color: MUTED }), gridOf(index)]));
    }
    if (panel.kind === "Dashboards.RepeatPanel") {
      // A cell for each value drawn, on one grid.
      return [gridOf(0), ...note];
    }
    return inside.length > 0 ? [gridOf(0)] : [];
  }

  private table({ head, headings, aligns, lines }: ReportTable, x: number, width: number): Block {
    const side = (align: "start" | "middle" | "end"): Align => (align === "start" ? "left" : align === "end" ? "right" : "center");
    return tableBlock(
      {
        head: head.map((line) => line.map(({ text, span, align }) => ({ runs: [{ text }], span, align: side(align) }))),
        body: lines.map((line) => line.map(({ text }) => ({ runs: [{ text }] }))),
        aligns: aligns.map(side),
        headings,
      },
      x,
      width,
      this.setting,
    );
  }
}

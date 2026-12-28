/** What a kind of coordinates lays out: the room left for the panels, how many there are, and what is written around them. */

import type { GeographicOutlines } from "./geographic-outlines.js";
import type { ChartTheme, SceneNode } from "./scene-contract.js";
import { rounded, type Rectangle } from "./scene-geometry.js";
import type { PlotAxes } from "./plot-space.js";
import type { RuleLabel } from "./rule-labels.js";
import type { TextWidths } from "./text-widths.js";

export interface ChartFrame {
  /** Where the panels and their axes stand, the legend's part taken off. */
  readonly area: Rectangle;
  readonly columns: number;
  readonly rows: number;
  /** The heading of each column and row of panels; none where the plot is not repeated that way. */
  readonly columnHeadings: readonly string[];
  readonly rowHeadings: readonly string[];
  readonly axes: PlotAxes;
  /** What a map is fitted to, beside its axes. */
  readonly outlines: readonly GeographicOutlines[];
  /** The words of a tick, parallel to the ticks of its axis. */
  readonly labels: { readonly x: readonly string[]; readonly y: readonly string[] };
  readonly titles: { readonly x: string | undefined; readonly y: string | undefined };
  /** A bar or an area stands on zero, so a line is drawn there where the axis goes below it. */
  readonly touching: { readonly x: boolean; readonly y: boolean };
  /** Per panel, the labels of its rules that stand outside it, in the order of the marks and their rows. */
  readonly ruleLabels: readonly (readonly RuleLabel[])[];
  /** How many lanes of them a panel may have. */
  readonly lanes: number;
  readonly theme: ChartTheme;
  readonly texts: TextWidths;
}

/** Kept clear at the edges of the chart, so a dot or a line on one is whole. */
export const PADDING = 4;

export const chartArea = ({ width, height }: { readonly width: number; readonly height: number }): Rectangle => ({
  x: PADDING,
  y: PADDING,
  width: Math.max(0, width - 2 * PADDING),
  height: Math.max(0, height - 2 * PADDING),
});

export const lineHeight = (theme: ChartTheme): number => theme.fontSize * 1.25;
/** From the middle of a line of text down to its baseline. */
export const baselineDrop = (theme: ChartTheme): number => theme.fontSize * 0.35;

/** Between two panels, and around the plot. */
export const PANEL_GAP = 16;

export interface PanelGrid {
  readonly areas: readonly Rectangle[];
  readonly headings: readonly SceneNode[];
}

/** The headings' part of the frame: above the columns, and at the right of the rows. */
export function headingRoom(frame: ChartFrame): { readonly top: number; readonly right: number } {
  const line = lineHeight(frame.theme) + 4;
  return { top: frame.columnHeadings.length > 0 ? line : 0, right: frame.rowHeadings.length > 0 ? line : 0 };
}

/** What stands at the edges of each panel. */
export interface PanelEdges {
  readonly left: number;
  readonly right: number;
  readonly top: number;
  readonly bottom: number;
}

const NO_EDGES: PanelEdges = { left: 0, right: 0, top: 0, bottom: 0 };

/** Panels of one size over `room`, row by row, each inside its own edges, with their headings at the frame's edges. */
export function panelGrid(frame: ChartFrame, room: Rectangle, edges = NO_EDGES): PanelGrid {
  const { columns, rows, theme, texts } = frame;
  const across = (room.width - PANEL_GAP * (columns - 1)) / columns;
  const down = (room.height - PANEL_GAP * (rows - 1)) / rows;
  const width = Math.max(0, across - edges.left - edges.right);
  const height = Math.max(0, down - edges.top - edges.bottom);
  const areas: Rectangle[] = [];
  for (let row = 0; row < rows; row++) {
    for (let column = 0; column < columns; column++) {
      areas.push({ x: room.x + column * (Math.max(0, across) + PANEL_GAP) + edges.left, y: room.y + row * (Math.max(0, down) + PANEL_GAP) + edges.top, width, height });
    }
  }
  const written = { anchor: "middle", weight: 600, fill: theme.text } as const;
  const headings: SceneNode[] = [];
  frame.columnHeadings.forEach((heading, column) => {
    const text = texts.fit(heading, width, 600);
    if (text !== "") headings.push({ type: "text", text, x: rounded(areas[column]!.x + width / 2), y: rounded(frame.area.y + lineHeight(theme) / 2 + baselineDrop(theme)), ...written });
  });
  frame.rowHeadings.forEach((heading, row) => {
    const text = texts.fit(heading, height, 600);
    const middle = areas[row * columns]!.y + height / 2;
    const x = frame.area.x + frame.area.width - lineHeight(theme) / 2 - baselineDrop(theme);
    if (text !== "") headings.push({ type: "text", text, x: rounded(x), y: rounded(middle), rotate: 90, ...written });
  });
  return { areas, headings };
}

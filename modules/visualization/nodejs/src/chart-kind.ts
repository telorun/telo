/**
 * The seam of a whole chart. A kind of chart is one `ChartKind`: it reads its channels, asks for
 * the texts it needs measured, and draws once their widths are known. Everything a renderer asks
 * of a drawn chart afterwards is answered from what it returns, the same way for every kind.
 */

import type { ChartScope, RowReader } from "./chart-expressions.js";
import type { ChartLegend } from "./chart-legend.js";
import type { ChartInput } from "./chart-input.js";
import type { DrawnDatum } from "./scene-canvas.js";
import type { SceneNode } from "./scene-contract.js";
import type { Point, Rectangle } from "./scene-geometry.js";
import type { TextWidths } from "./text-widths.js";
import type { ValueWriter } from "./value-writer.js";

export interface ChartRequest {
  readonly input: ChartInput;
  readonly scope: ChartScope;
  /** The chart's own rows. */
  readonly reader: RowReader;
  readonly writer: ValueWriter;
  /** Asked before `draw`, and answered by then. */
  readonly texts: TextWidths;
}

export interface ChartTable {
  /** The overlay whose rows it holds; null for the chart's own. */
  readonly overlay: number | null;
  readonly columns: readonly { readonly title: string; readonly align: "start" | "end" }[];
  /** Every row, in the order given, hidden ones and those with no place in the picture too. */
  readonly rows: readonly (readonly { readonly value: unknown; readonly text: string }[])[];
}

/** One value of a table: its text as written, the value behind it, and the rows it is of. */
export interface ChartCell {
  readonly value: unknown;
  readonly text: string;
  readonly rows: readonly number[];
}

/** A chart that is itself a table, for a renderer with a table of its own. */
export interface ChartCells {
  /** The lines of headings, top down, each heading over as many columns as its `span`. */
  readonly head: readonly (readonly { readonly text: string; readonly span: number; readonly align: "start" | "middle" | "end" }[])[];
  /** How many columns at the start of a line head it. */
  readonly headings: number;
  readonly aligns: readonly ("start" | "end")[];
  /** Every line, whether or not the scene has room for it. */
  readonly lines: readonly (readonly ChartCell[])[];
}

export interface ChartPanel {
  readonly area: Rectangle;
  /** What the panel repeats the chart for; empty where it does not. */
  readonly heading: string;
  /** What the axes hold at a point of the panel, null outside it. */
  readonly valuesAt: (x: number, y: number) => { readonly x?: unknown; readonly y?: unknown } | null;
  /** The two ends of the line across the panel where an axis holds a value; undefined where it holds none. */
  readonly across: (channel: "x" | "y", value: unknown) => { readonly from: Point; readonly to: Point } | undefined;
}

export interface DrawnChart {
  readonly nodes: readonly SceneNode[];
  readonly data: readonly DrawnDatum[];
  readonly panels: readonly ChartPanel[];
  /** The name of a series as the legend writes it, by its key. */
  readonly seriesName: (key: string) => string;
  /** Layers a pointer reads along `x`, wherever it is above or below them. */
  readonly readAlong: ReadonlySet<number>;
  /** Layers meant only by a pointer over them, as beside a country is another place. */
  readonly exact?: ReadonlySet<number>;
}

export interface PreparedKind {
  readonly legend: ChartLegend;
  readonly tables: () => readonly ChartTable[];
  readonly draw: (height: number) => DrawnChart;
  /** How high what it holds is, once its texts are measured, whatever was offered. Omitted where it takes all it is given. */
  readonly naturalHeight?: () => number;
  /** Where the chart is a table. */
  readonly cells?: () => ChartCells;
}

export interface ChartKind {
  /** Whether rows of another source can be drawn over it. */
  readonly overlays?: boolean;
  prepare(request: ChartRequest): PreparedKind;
}

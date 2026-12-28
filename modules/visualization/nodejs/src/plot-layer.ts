/** What a kind of mark is to the plot: which channels stand on an axis, what it adds to the domains, and how it draws. */

import type { NumberFormat } from "@telorun/i18n";
import { NO_ROW, type Channel, type RowReader } from "./chart-expressions.js";
import type { ChartInput, ChartWords, ColumnValue, Declared } from "./chart-input.js";
import type { ColorScale } from "./color-scale.js";
import type { GeographicOutlines } from "./geographic-outlines.js";
import type { RuleLabel } from "./rule-labels.js";
import type { Axis, PanelSpace, PlotAxes } from "./plot-space.js";
import type { SceneCanvas } from "./scene-canvas.js";
import type { Rectangle } from "./scene-geometry.js";
import type { ChartTheme } from "./scene-contract.js";
import type { SizeScale } from "./size-scale.js";
import type { TextWidths } from "./text-widths.js";
import type { DrawnField } from "./value-field.js";

/** A channel with what its column says of it, where it is written as one. */
export interface LayerChannel extends Channel {
  readonly header: string | undefined;
  readonly ownFormat: NumberFormat | undefined;
}

/** One mark of the chart or of an overlay, its channels read over the rows it draws. */
export interface Layer {
  readonly index: number;
  /** Which overlay it belongs to; null for the chart's own. */
  readonly overlay: number | null;
  readonly mark: Declared;
  readonly reader: RowReader;
  readonly channels: ReadonlyMap<string, LayerChannel>;
  /** The rows drawn: `NO_ROW` alone for a mark that reads none. */
  readonly rows: readonly number[];
  /** The panel a row is in; undefined for one drawn in every panel. */
  panelOf(row: number): number | undefined;
  /** The key of the series a row is in, "" without a colour channel. */
  seriesOf(row: number): string;
  /** What a row is painted with: its colour channel's, else the layer's own. */
  colorOf(row: number): string;
  /** The colour of a layer whose marks no channel paints. */
  readonly color: string;
}

/** Everything of the plot a mark plans and draws with. */
export interface PlotPlan {
  readonly axes: PlotAxes;
  readonly colors: ColorScale;
  readonly sizes: SizeScale;
  readonly theme: ChartTheme;
  readonly words: ChartWords;
  readonly drawingOf: ChartInput["drawingOf"];
  readonly shapesOf: ChartInput["shapesOf"];
  /** The outlines the marks draw, for the map to be fitted to. */
  readonly outlines: GeographicOutlines[];
  readonly fields: LayerFields;
  readonly texts: TextWidths;
  /** The colour of each cell drawn so far, by its panel and place, for a text written on it. */
  readonly cells: Map<string, string>;
  /** Where labels of rules are written so far inside a panel, by the panel. */
  readonly labelled: Map<number, Rectangle[]>;
  /** Whether no other mark draws the rows of this one, so that what it writes is not said already. */
  alone(layer: Layer): boolean;
}

export interface FieldOptions {
  /** Channels said some other way. */
  readonly except?: readonly string[];
  /** The part of a whole one channel's value is, written beside it. */
  readonly share?: { readonly channel: string; readonly value: number };
}

/** Writes what a mark's datum is described by. */
export interface LayerFields {
  /** The values of one row, each under the heading of its channel, those of one expression once. */
  ofRow(layer: Layer, row: number, options?: FieldOptions): DrawnField[];
  /** One value as a channel is written, under a heading. */
  of(layer: Layer, channel: LayerChannel, value: unknown): string;
  heading(layer: Layer, channel: LayerChannel): string;
  label(layer: Layer, row: number): string;
}

export interface PlannedLayer {
  draw(space: PanelSpace, panel: number, canvas: SceneCanvas): void;
  /** The labels of its rules in a panel, for coordinates that write them outside it. */
  ruleLabels?(panel: number): readonly RuleLabel[];
  /** The axis its bars or areas are measured along, so that zero is a line to stand on. */
  readonly touches?: "x" | "y";
  /** What it measures is shares of a whole, so that axis is a percentage. */
  readonly shares?: boolean;
  /** The amounts behind a legend's entries, by series, already added up and written. */
  readonly legendValues?: ReadonlyMap<string, string>;
}

export interface MarkKind {
  /** The channels that stand on an axis, and which. */
  readonly positions: Readonly<Record<string, "x" | "y">>;
  /** The channels that do not: `color`, `size`, `text`, `angle`. */
  readonly others: readonly string[];
  /** Fills its strip where nothing else shares the axis, as the cells of a heatmap touch. */
  readonly tiles?: boolean;
  /** Written or drawn in the colour of words, not of data, unless a channel says otherwise. */
  readonly inked?: boolean;
  /** Read along its horizontal axis, so a pointer anywhere above or below means the nearest. */
  readonly continuous?: boolean;
  /** Meant only by a pointer over it, never by one near. */
  readonly exact?: boolean;
  /** Where its channels are written, unless each is a key of the mark. */
  channelsOf?(mark: Declared): Readonly<Record<string, ColumnValue>>;
  /** How many places it lays out for the rows it draws, over the panels they are in, where that is not one for each. */
  places?(layer: Layer, axes: PlotAxes): number;
  plan(layer: Layer, plot: PlotPlan): PlannedLayer;
}

export const cellKey = (panel: number, { x, y }: { readonly x: number; readonly y: number }): string => `${panel} ${x} ${y}`;

/** The coordinate of one row on an axis, or undefined where it has none. */
export function coordinateOf(layer: Layer, plot: PlotPlan, axis: "x" | "y", channel: string, row: number): number | undefined {
  const scale = plot.axes[axis];
  const read = layer.channels.get(channel);
  if (scale === undefined || read === undefined) return undefined;
  return scale.coordinate(channel, read.at(row), layer.overlay === null);
}

/** The rows of one panel. */
export const rowsIn = (layer: Layer, panel: number, rows: readonly number[] = layer.rows): readonly number[] =>
  rows.filter((row) => {
    const at = layer.panelOf(row);
    return at === undefined || at === panel;
  });

/** The axis a bar, a box or a candle stands along; the other one measures it. */
export function groupAxis({ x, y }: PlotAxes): "x" | "y" {
  if (x?.categorical) return "x";
  if (y?.categorical) return "y";
  return x?.kind !== "time" && y?.kind === "time" ? "y" : "x";
}

/** The coordinates of the rows that have one on both axes; those of the chart's own rows widen the domains. */
export function pointsOf(layer: Layer, plot: PlotPlan): ReadonlyMap<number, { readonly x: number; readonly y: number }> {
  const points = new Map<number, { x: number; y: number }>();
  for (const row of layer.rows) {
    const x = coordinateOf(layer, plot, "x", "x", row);
    const y = coordinateOf(layer, plot, "y", "y", row);
    if (x === undefined || y === undefined) continue;
    points.set(row, { x, y });
    if (layer.overlay === null) {
      widen(plot.axes.x, x);
      widen(plot.axes.y, y);
    }
  }
  return points;
}

export function widen(axis: Axis | undefined, coordinate: number): void {
  if (axis !== undefined && !axis.categorical) axis.includeValue(coordinate);
}

export const holds = (plot: PlotPlan, { x, y }: { readonly x: number; readonly y: number }): boolean =>
  plot.axes.x!.inside(x) && plot.axes.y!.inside(y);

/** What the datum of one row says of where it belongs. */
export const placeOf = (layer: Layer, panel: number, row: number) => ({
  layer: layer.index,
  overlay: layer.overlay,
  panel,
  series: layer.seriesOf(row),
  rows: row === NO_ROW ? [] : [row],
});

/**
 * The seam between marks and coordinates. A mark speaks in positions along the two axes; the space
 * of one panel turns them into shapes. A kind of coordinates is one `CoordinateSystem`.
 */

import type { ContinuousAxis, CategoryAxis, Span } from "./position-axis.js";
import type { SceneNode, ScenePaint } from "./scene-contract.js";
import type { HitArea, Point, Rectangle } from "./scene-geometry.js";
import type { PlacedLabel } from "./rule-labels.js";
import type { ChartFrame } from "./chart-frame.js";
import type { GeographicOutline } from "./geographic-outlines.js";

export type Axis = ContinuousAxis | CategoryAxis;

export interface PlotAxes {
  readonly x: Axis | undefined;
  readonly y: Axis | undefined;
}

/** One shape with what a pointer must be over to mean it. */
export interface PlacedShape {
  readonly node: SceneNode;
  readonly hit: HitArea;
  /** Where a tooltip and the keyboard's focus stand. */
  readonly anchor: Point;
}

/** The outline of a place on a map. */
export interface DrawnOutline {
  readonly d: string;
  /** Its border, where that is not all of its edge. */
  readonly border: string | undefined;
  readonly hit: HitArea;
  readonly anchor: Point;
}

export interface PanelSpace {
  /** The panel, in the scene's own pixels. */
  readonly area: Rectangle;
  /** The centre and radii, where the space is round. */
  readonly round: { readonly center: Point; readonly inner: number; readonly outer: number } | undefined;
  point(x: number, y: number): Point;
  /** The stretch between two spans: a rectangle, or a wedge. `value` says which side its anchor is on. */
  block(x: Span, y: Span, paint: ScenePaint, value: { readonly axis: "x" | "y"; readonly position: number }): PlacedShape;
  /** A line through positions, joined to its start where the space and the axis go round. */
  line(points: readonly Point[]): string;
  /** The area between two lines over the same stretch. */
  between(top: readonly Point[], bottom: readonly Point[]): string;
  /** A straight line across the panel at one position of an axis: its path and its two ends. */
  across(axis: "x" | "y", position: number): { readonly d: string; readonly from: Point; readonly to: Point; readonly hit: HitArea };
  /** The positions of a pixel along both axes, or null outside the panel. */
  positions(x: number, y: number): Point | null;
  /** Where labels of rules stand outside the panel: those that have a place, by their rule's key. */
  readonly labels?: ReadonlyMap<string, PlacedLabel>;
  /** Where the space is a map. */
  outline?(outline: GeographicOutline): DrawnOutline;
}

export interface ArrangedPlot {
  readonly panels: readonly PanelSpace[];
  /** Behind the marks: grid lines. */
  readonly behind: readonly SceneNode[];
  /** In front of them: axes and their words. */
  readonly front: readonly SceneNode[];
}

export interface CoordinateSystem {
  /** On a map, how far from zero the degrees of each axis reach; no instant and no category has a place there. */
  readonly degrees?: Readonly<Record<"x" | "y", number>>;
  /** Before anything is measured: about how many ticks each axis has room for. */
  tickCounts(panelWidth: number, panelHeight: number): { readonly x: number; readonly y: number };
  /** Shares the frame out among the panels, places the axes and draws them. */
  arrange(frame: ChartFrame): ArrangedPlot;
}

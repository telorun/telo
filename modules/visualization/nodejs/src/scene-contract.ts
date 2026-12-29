/**
 * The contract of `visualization_scene-1`: the closed set a chart is drawn from, and what a
 * function a library publishes as a `MarkExport` or `ChartExport` is called with and answers.
 *
 * Lengths are pixels, x to the right and y down. A renderer needs nothing beyond this file to
 * draw a scene, and an author of a drawing function nothing beyond it to write one.
 */

/** What a library writes as `abi:` on the browser entry its drawing functions are in. */
export const SCENE_ABI = "visualization_scene-1";

/** A colour is any CSS colour. A shape with neither `fill` nor `stroke` is not drawn. */
export interface ScenePaint {
  readonly fill?: string;
  readonly stroke?: string;
  /** 1 unless given. */
  readonly strokeWidth?: number;
  /** Lengths drawn and left out in turn. */
  readonly strokeDash?: readonly number[];
  /** From 0 to 1, over fill and stroke alike. */
  readonly opacity?: number;
}

/** What a node stands for: an index into the scene's `data`, or, in a drawing function's answer, into its `rows`. */
export interface SceneSubject {
  readonly datum?: number;
}

export interface ScenePath extends ScenePaint, SceneSubject {
  readonly type: "path";
  /** SVG path data. */
  readonly d: string;
}

export interface SceneRectangle extends ScenePaint, SceneSubject {
  readonly type: "rectangle";
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface SceneText extends SceneSubject {
  readonly type: "text";
  readonly text: string;
  /** Where `anchor` of the text stands, on its baseline. */
  readonly x: number;
  readonly y: number;
  /** Which part of the text stands at `x`: `start` unless given. */
  readonly anchor?: "start" | "middle" | "end";
  readonly fill?: string;
  /** The chart's own font size unless given. */
  readonly size?: number;
  /** 400 unless given. */
  readonly weight?: 400 | 600;
  /** Degrees clockwise around (`x`, `y`). */
  readonly rotate?: number;
  readonly opacity?: number;
}

/** What a group of a chart holds, for a renderer that styles or hides one. */
export type ScenePart =
  | "grid"
  | "axis-x"
  | "axis-y"
  | "marks"
  | "overlay"
  | "facet"
  | "legend"
  | "legend-entry";

export interface SceneGroup extends SceneSubject {
  readonly type: "group";
  readonly children: readonly SceneNode[];
  /** Moves every child, 0 unless given. */
  readonly x?: number;
  readonly y?: number;
  /** What lies outside it is not drawn; in the coordinates of the children. */
  readonly clip?: { readonly x: number; readonly y: number; readonly width: number; readonly height: number };
  /** The engine's own word, refused in what a drawing function answers. */
  readonly part?: ScenePart;
  /** The key of the series a legend entry stands for. The engine's own too. */
  readonly series?: string;
}

/** The whole set. A renderer draws children in order, the later over the earlier. */
export type SceneNode = ScenePath | SceneRectangle | SceneText | SceneGroup;

/** One row as a drawing function reads it: the value of each channel, by the name it was given under. */
export type DrawnRow = Readonly<Record<string, unknown>>;

/** Where a value stands along an axis, from the plot's left or top edge; the middle of its strip on a banded one. */
export interface DrawingScale {
  (value: unknown): number;
  /** The width of a category's strip; 0 on an axis without strips. */
  readonly bandwidth: number;
}

interface Drawing<Row, Props> {
  /** In the order they came. */
  readonly rows: readonly Row[];
  readonly props: Props;
  /** The area to draw in. Its top left corner is 0,0. */
  readonly width: number;
  readonly height: number;
  /** The colours and the font size of the chart's theme. */
  readonly theme: ChartTheme;
  /** A value as the chart itself writes it: in the viewer's language, with the format of that channel. */
  readonly write: (channel: string, value: unknown) => string;
}

/**
 * What a `MarkExport`'s function is called with. The channels `x`, `y`, `color` and `size` share
 * the plot's scales with every other mark; a row holding no value for `x` or `y` is left out, and
 * one outside the domain is given like any other. Any other channel is a plain value.
 */
export interface MarkDrawing<Row = DrawnRow, Props = Readonly<Record<string, unknown>>> extends Drawing<Row, Props> {
  readonly scales: {
    readonly x: DrawingScale;
    readonly y: DrawingScale;
    readonly color: (value: unknown) => string;
    /** The radius of a dot standing for the value. */
    readonly size: (value: unknown) => number;
  };
  /** The colour of the mark where no `color` channel says one. A shape painted with nothing is filled with it. */
  readonly color: string;
  /** In polar coordinates, the centre: `scales.x` is then an angle, in radians clockwise from the top, and `scales.y` a radius. */
  readonly center: { readonly x: number; readonly y: number } | null;
}

/** What a `ChartExport`'s function is called with. */
export interface ChartDrawing<Row = DrawnRow, Props = Readonly<Record<string, unknown>>> extends Drawing<Row, Props> {
  /** The colour of a category, the same one wherever it is asked for. */
  readonly color: (value: unknown) => string;
}

/**
 * A drawing function: pure, so the same call answers the same nodes, with no clock, no random
 * source, no page and no import its host would have to supply. A node says which of the `rows`
 * it draws with `datum`, which is what gives that row a tooltip, a place in the keyboard's order
 * and a press. A node naming none is decoration.
 */
export type DrawMark<Row = DrawnRow, Props = Readonly<Record<string, unknown>>> = (
  drawing: MarkDrawing<Row, Props>,
) => readonly SceneNode[];
export type DrawChart<Row = DrawnRow, Props = Readonly<Record<string, unknown>>> = (
  drawing: ChartDrawing<Row, Props>,
) => readonly SceneNode[];

/** What a chart is painted with. The scene holds these values, so a renderer never asks for a theme. */
export interface ChartTheme {
  /** Of every label; a heading is drawn heavier, never larger. */
  readonly fontSize: number;
  /** The colours of categories, in order, used again from the first when there are more. Any CSS colour. */
  readonly palette: readonly string[];
  /** The ends of a sequential scale, pale to strong. Each `#rrggbb`, since the engine mixes them. */
  readonly sequential: readonly [string, string];
  /** Below, at and above the midpoint of a diverging scale. Each `#rrggbb`. */
  readonly diverging: readonly [string, string, string];
  /** The body of a candle whose price rose, and of one whose price fell. */
  readonly rise: string;
  readonly fall: string;
  readonly text: string;
  readonly mutedText: string;
  readonly axis: string;
  readonly grid: string;
}

/**
 * Lays a chart out in two steps. `prepareChart` reads the rows and names every text it needs
 * measured; `layout` takes their widths, in the font the renderer draws with, and answers the
 * scene. It is pure: no clock, no random source, no measuring, nothing of the host's language.
 */

import { ChartScope, RowReader, asJson, type Channel } from "./chart-expressions.js";
import type { ChannelValue, ChartInput, Declared } from "./chart-input.js";
import type { ChartCells, ChartKind, ChartTable, DrawnChart } from "./chart-kind.js";
import { chartKind } from "./chart-kinds.js";
import type { ChartLegend } from "./chart-legend.js";
import type { SceneNode } from "./scene-contract.js";
import type { DrawnDatum } from "./scene-canvas.js";
import { covers, type Point, type Rectangle } from "./scene-geometry.js";
import { TextWidths, type TextRequest } from "./text-widths.js";
import type { DrawnField, ValueField } from "./value-field.js";
import { ValueWriter } from "./value-writer.js";
import { ZoneCalendar } from "./zone-calendar.js";

/** How near a pointer has to be to a datum it is not over. */
const NEAR = 24;

/** What a press or a brush writes, by the parameters it names. */
export type ChartSelection =
  | { readonly type: "point"; readonly parameter: string }
  | { readonly type: "interval"; readonly channel: "x" | "y"; readonly from: string; readonly to: string };

/** One thing a viewer can point at, press, or reach with the keyboard. Its words are written when first read. */
export interface SceneDatum {
  /** The overlay it is of; null for the chart's own rows. */
  readonly overlay: number | null;
  /** The rows of that entry it stands for; none for a mark that reads no row. */
  readonly rows: readonly number[];
  /** The key of its series, as the legend's entries name it; "" for none. */
  readonly series: string;
  /** Where its tooltip and the focus of the keyboard stand. */
  readonly x: number;
  readonly y: number;
  /** The lines of its tooltip, one of an axis without a heading untitled. */
  readonly fields: readonly ValueField[];
  /** What a screen reader says of it. */
  readonly name: string;
  /** What pressing it writes, by parameter: nothing for an overlay's, or where its rows do not agree. */
  readonly selection: Readonly<Record<string, unknown>>;
}

/** The keyboard's order: from one group to the next, and through the data of one along the axis. */
export interface ReadingGroup {
  /** The panel and the series, where there are any. */
  readonly name: string;
  readonly data: readonly number[];
}

export interface PointerReading {
  /** The datum meant: the one under the pointer, else the nearest one near enough. */
  readonly datum: number | null;
  /** What the axes hold there, as a parameter takes it: an end of a brushed range. */
  readonly values: { readonly x?: unknown; readonly y?: unknown };
}

export interface ChartScene {
  readonly width: number;
  readonly height: number;
  /** Drawn in order. A node's `datum` is an index into `data`. */
  readonly children: readonly SceneNode[];
  readonly data: readonly SceneDatum[];
  readonly legend: ChartLegend;
  readonly reading: readonly ReadingGroup[];
  readonly selections: readonly ChartSelection[];
  /** Where the plot is drawn, once per facet. */
  readonly panels: readonly Rectangle[];
  /** What a position of the pointer means, null outside every panel. */
  pointer(x: number, y: number): PointerReading | null;
  /** The line across each panel where an axis holds a value: one brushed to, or hovered on a chart beside. */
  across(channel: "x" | "y", value: unknown): readonly { readonly from: Point; readonly to: Point }[];
  /** The rows as tables: the chart's own, then each overlay's. */
  tables(): readonly ChartTable[];
  /** The cells of a `Table` or `PivotTable`, every line of them; null for any other chart. */
  cells(): ChartCells | null;
}

export interface PreparedChart {
  /** Each to be measured at the theme's font size, in the weight it names. */
  readonly texts: readonly TextRequest[];
  /**
   * How high the chart wants to be, for one width per text: as high as what it holds where that is
   * no plot, never more than the input's `height`.
   */
  naturalHeight(widths: readonly number[]): number;
  /** One width per text, in the same order. `height` is at most the input's, which it is where omitted. May be called again. */
  layout(widths: readonly number[], height?: number): ChartScene;
}

export function prepareChart(input: ChartInput): PreparedChart {
  const kind: ChartKind = chartKind(input.chart.kind);
  if (input.overlays.length > 0 && !kind.overlays) throw new RangeError(`${input.chart.kind} has no shared scales to draw an overlay over`);
  const scope = new ChartScope(input);
  const reader = new RowReader(input, scope);
  const writer = new ValueWriter(input.locale, new ZoneCalendar(input.timeZone, input.weekStart));
  const texts = new TextWidths();
  const prepared = kind.prepare({ input, scope, reader, writer, texts });

  const selections: ChartSelection[] = [];
  const pressed: { parameter: string; channel: Channel }[] = [];
  for (const declared of (input.chart.selections ?? []) as readonly Declared[]) {
    if (declared.kind === "Visualization.PointSelection") {
      const parameter = declared.parameter as string;
      selections.push({ type: "point", parameter });
      pressed.push({ parameter, channel: reader.read("value", declared.value as ChannelValue) });
    } else if (declared.kind === "Visualization.IntervalSelection") {
      selections.push({ type: "interval", channel: declared.channel as "x" | "y", from: declared.from as string, to: declared.to as string });
    } else throw new RangeError(`the chart engine has no selection ${declared.kind}`);
  }

  const selectionOf = ({ overlay, rows }: DrawnDatum): Readonly<Record<string, unknown>> => {
    const written: Record<string, unknown> = {};
    if (overlay !== null || rows.length === 0) return written;
    for (const { parameter, channel } of pressed) {
      const value = channel.at(rows[0]!);
      if (value !== null && rows.every((row) => channel.at(row) === value)) written[parameter] = asJson(value);
    }
    return written;
  };

  return {
    texts: texts.requests,
    naturalHeight(widths) {
      texts.answer(widths);
      const natural = prepared.naturalHeight?.() ?? input.height;
      // What rounding adds to a whole number is no pixel.
      return Math.min(input.height, Math.ceil(natural - 1e-6));
    },
    layout(widths, height = input.height) {
      if (height > input.height) throw new RangeError(`a chart offered ${input.height} pixels cannot be drawn ${height} high`);
      texts.answer(widths);
      return new LaidOutChart({ width: input.width, height }, prepared.draw(height), prepared.legend, prepared.tables, prepared.cells ?? (() => null), selections, selectionOf);
    },
  };
}

class Datum implements SceneDatum {
  #lines: readonly DrawnField[] | undefined;

  constructor(
    private readonly drawn: DrawnDatum,
    private readonly selectionOf: (drawn: DrawnDatum) => Readonly<Record<string, unknown>>,
  ) {}

  get overlay(): number | null {
    return this.drawn.overlay;
  }

  get rows(): readonly number[] {
    return this.drawn.rows;
  }

  get series(): string {
    return this.drawn.series;
  }

  get x(): number {
    return this.drawn.anchor.x;
  }

  get y(): number {
    return this.drawn.anchor.y;
  }

  private get lines(): readonly DrawnField[] {
    return (this.#lines ??= this.drawn.fields());
  }

  get fields(): readonly ValueField[] {
    return this.lines.map(({ title, text }) => ({ title, text }));
  }

  get name(): string {
    return this.lines.map(({ title, text, spoken = title }) => (spoken === "" ? text : `${spoken}: ${text}`)).join(", ");
  }

  get selection(): Readonly<Record<string, unknown>> {
    return this.selectionOf(this.drawn);
  }
}

class LaidOutChart implements ChartScene {
  readonly width: number;
  readonly height: number;
  readonly children: readonly SceneNode[];
  readonly data: readonly SceneDatum[];
  readonly reading: readonly ReadingGroup[];
  readonly panels: readonly Rectangle[];

  constructor(
    { width, height }: { readonly width: number; readonly height: number },
    private readonly drawn: DrawnChart,
    readonly legend: ChartLegend,
    readonly tables: () => readonly ChartTable[],
    readonly cells: () => ChartCells | null,
    readonly selections: readonly ChartSelection[],
    selectionOf: (drawn: DrawnDatum) => Readonly<Record<string, unknown>>,
  ) {
    this.width = width;
    this.height = height;
    this.children = drawn.nodes;
    this.data = drawn.data.map((datum) => new Datum(datum, selectionOf));
    this.reading = readingOf(drawn);
    this.panels = drawn.panels.map(({ area }) => area);
  }

  pointer(x: number, y: number): PointerReading | null {
    for (const [panel, { valuesAt }] of this.drawn.panels.entries()) {
      const values = valuesAt(x, y);
      if (values !== null) return { datum: this.meant(panel, x, y), values };
    }
    return null;
  }

  /** The last drawn of those under the pointer; else the nearest along the axis of a line, or the nearest at all. */
  private meant(panel: number, x: number, y: number): number | null {
    const { data, readAlong, exact } = this.drawn;
    for (let index = data.length - 1; index >= 0; index--) {
      const { panel: own, hit } = data[index]!;
      if (own === panel && hit !== undefined && covers(hit, x, y)) return index;
    }
    let nearest: number | null = null;
    let least: readonly [number, number] = [Number.POSITIVE_INFINITY, Number.POSITIVE_INFINITY];
    data.forEach(({ panel: own, layer, anchor }, index) => {
      if (own !== panel || exact?.has(layer)) return;
      const [across, down] = [Math.abs(anchor.x - x), Math.abs(anchor.y - y)];
      const along = readAlong.has(layer);
      if (!along && (readAlong.size > 0 || across ** 2 + down ** 2 > NEAR ** 2)) return;
      const distance = along ? ([across, down] as const) : ([Math.sqrt(across ** 2 + down ** 2), 0] as const);
      if (distance[0] < least[0] || (distance[0] === least[0] && distance[1] < least[1])) [nearest, least] = [index, distance];
    });
    return nearest;
  }

  across(channel: "x" | "y", value: unknown): readonly { readonly from: Point; readonly to: Point }[] {
    return this.drawn.panels.flatMap((panel) => panel.across(channel, value) ?? []);
  }
}

function readingOf({ data, panels, seriesName }: DrawnChart): readonly ReadingGroup[] {
  const groups = new Map<string, { name: string; data: number[] }>();
  data.forEach(({ panel, layer, series }, index) => {
    const key = `${panel} ${layer} ${series}`;
    let group = groups.get(key);
    if (!group) {
      const name = [panels[panel]!.heading, series === "" ? "" : seriesName(series)].filter((part) => part !== "").join(", ");
      groups.set(key, (group = { name, data: [] }));
    }
    group.data.push(index);
  });
  for (const group of groups.values()) group.data.sort((a, b) => data[a]!.along - data[b]!.along || a - b);
  return [...groups.values()];
}

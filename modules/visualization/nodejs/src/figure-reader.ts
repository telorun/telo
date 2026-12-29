/** Reads the channels of a chart without scales: each with its heading, its format and what its amounts may be. */

import type { NumberFormat } from "@telorun/i18n";
import { asJson, type Channel } from "./chart-expressions.js";
import { scaleMismatch, type ScaleName } from "./chart-failure.js";
import { chartArea, lineHeight } from "./chart-frame.js";
import type { ChannelValue, ColumnValue, Declared } from "./chart-input.js";
import type { ColorBand } from "./color-scale.js";
import type { ChartRequest, ChartTable, DrawnChart } from "./chart-kind.js";
import type { DrawnDatum } from "./scene-canvas.js";
import type { SceneNode } from "./scene-contract.js";
import type { Rectangle } from "./scene-geometry.js";
import type { ValueField } from "./value-field.js";
import type { Writer } from "./value-writer.js";

export interface FigureChannel extends Channel {
  readonly heading: string;
  readonly write: Writer;
}

/** The channels of a chart that has a name of its own in the viewer's language for each. */
type FigureChannelName = "value" | "category" | "level" | "source" | "target" | "comparedTo";

export class FigureReader {
  readonly line: number;

  constructor(readonly request: ChartRequest) {
    this.line = lineHeight(request.input.theme);
  }

  /** Where the chart is drawn, at the height offered or at another. */
  area(height = this.request.input.height): Rectangle {
    return chartArea({ width: this.request.input.width, height });
  }

  get rows(): readonly number[] {
    return this.request.input.rows.map((_, row) => row);
  }

  channel(name: FigureChannelName, value: ChannelValue, format?: NumberFormat): FigureChannel {
    const channel = this.request.reader.read(name, value);
    return this.written(channel, channel.title ?? this.request.input.words[name], format);
  }

  /** A column: headed as it says, or by the property it reads, and a computed one by nothing. */
  column(name: string, { value, header, format }: ColumnValue): FigureChannel {
    const channel = this.request.reader.read(name, value);
    return this.written(channel, header ?? channel.title ?? "", format);
  }

  private written(channel: Channel, heading: string, format: NumberFormat | undefined): FigureChannel {
    const { rows } = this;
    const write = this.request.writer.of(channel.temporal, format ?? channel.format, () => rows.map((row) => channel.at(row)));
    return { ...channel, heading, write };
  }

  readonly percent = (share: number): string => this.request.writer.number({ unit: "percent" })(share);

  /** The table alternative: each expression once, and none that is the same in every row. */
  tables(channels: readonly FigureChannel[]): () => readonly ChartTable[] {
    return () => {
      const seen = new Set<string>();
      const columns = channels.filter(({ fixed, key }) => !fixed && !seen.has(key) && seen.add(key));
      if (columns.length === 0) return [];
      return [
        {
          overlay: null,
          columns: columns.map(({ heading, type }) => ({ title: heading, align: type === "number" ? "end" : "start" })),
          rows: this.rows.map((row) => columns.map((channel) => ({ value: asJson(channel.at(row) ?? null), text: channel.write(channel.at(row)) }))),
        },
      ];
    };
  }
}

export const formatOf = (chart: Declared): NumberFormat | undefined => chart.format as NumberFormat | undefined;

export const missing = (value: unknown): value is null | undefined => value === null || value === undefined;

/** The amount of a row, or undefined for none; refuses what is no finite number, and with `positive` one below zero. */
export function amountAt(channel: Channel, row: number, scale: ScaleName, positive = true): number | undefined {
  const value = channel.at(row);
  if (missing(value)) return undefined;
  const amount = typeof value === "bigint" ? Number(value) : value;
  if (typeof amount !== "number" || !Number.isFinite(amount) || (positive && amount < 0)) throw scaleMismatch(channel.name, value, scale);
  return amount;
}

export const fieldOf = (channel: FigureChannel, value: unknown): ValueField => ({ title: channel.heading, text: channel.write(value) });

/** The bands of a figure, ascending. */
export const bandsOf = (chart: Declared): readonly ColorBand[] =>
  ((chart.thresholds ?? []) as readonly ColorBand[]).map((band) => ({ ...band, from: Number(band.from) })).sort((a, b) => a.from - b.from);

/** The last band starting at or below the amount; none below the first. */
export const bandAt = (bands: readonly ColorBand[], amount: number): ColorBand | undefined => bands.filter(({ from }) => amount >= from).at(-1);

/** A chart of one panel that has no axis to read a pointer against. */
export function drawnFigure(area: Rectangle, nodes: readonly SceneNode[], data: readonly DrawnDatum[], beside: readonly SceneNode[] = [], names: ReadonlyMap<string, string> = new Map()): DrawnChart {
  return {
    nodes: [...(nodes.length === 0 ? [] : [{ type: "group", part: "marks", children: nodes } as const]), ...beside],
    data,
    readAlong: new Set(),
    exact: new Set(data.map(({ layer }) => layer)),
    seriesName: (key) => names.get(key) ?? key,
    panels: [
      {
        area,
        heading: "",
        valuesAt: (x, y) => (x >= area.x && y >= area.y && x <= area.x + area.width && y <= area.y + area.height ? {} : null),
        across: () => undefined,
      },
    ],
  };
}

/** What every datum of a figure shares: one panel, no overlay. */
export const inFigure = { overlay: null, panel: 0, layer: 0, series: "" } as const;

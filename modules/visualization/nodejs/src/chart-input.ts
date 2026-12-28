/** What the layout engine is given: a chart as its node carries it, its rows, and where it is drawn. */

import type { NumberFormat } from "@telorun/i18n";
import type { Message } from "@telorun/message-format";
import type { GeographicOutlines } from "./geographic-outlines.js";
import type { ChartTheme, DrawChart, DrawMark } from "./scene-contract.js";

/** The place an expression names, where it is a plain path of members. */
export interface MemberChain {
  readonly root: string;
  readonly path: readonly string[];
}

/** A channel: an expression with the member chain it is, where it is one, a fixed value, or a text. */
export type ChannelValue =
  | { readonly expression: string; readonly chain?: MemberChain }
  | { readonly value: unknown }
  | string;

/** Words with a value of the row for each placeholder; `text` is the message in the language it was translated to, `lang`. */
export interface BoundLabel {
  readonly text: string | Message;
  readonly lang?: string;
  readonly values: Readonly<Record<string, ChannelValue>>;
}

export interface ColumnValue {
  readonly value: ChannelValue;
  readonly header?: string;
  readonly format?: NumberFormat;
}

/** A chart, a mark or a scale as declared, its texts already strings in the viewer's language. */
export interface Declared {
  readonly kind: string;
  readonly [key: string]: unknown;
}

export type InputRow = Readonly<Record<string, unknown>>;

/** Rows with what types them. */
export interface RowsInput {
  /** The JSON Schema of one row. */
  readonly row: object;
  readonly rows: readonly InputRow[];
  /** The compared period, one entry per row, null where a row has no counterpart. */
  readonly previous?: readonly (InputRow | null)[];
  /** The number format of each property that has one. */
  readonly formats?: Readonly<Record<string, NumberFormat>>;
}

export interface ScaleDomain {
  readonly min?: unknown;
  readonly max?: unknown;
}

export interface OverlayInput extends RowsInput {
  readonly marks: readonly Declared[];
}

export type WeekStart = "monday" | "saturday" | "sunday";

/** A text of the engine's with the values it names, in the viewer's language: a pattern, or a message with plurals. */
export type ChartPhrase = string | Message;

export interface ChartPhrases {
  /** `{$change}` and `{$before}`, both written numbers. */
  readonly increase: ChartPhrase;
  readonly decrease: ChartPhrase;
  /** `{$before}` */
  readonly unchanged: ChartPhrase;
  /** `{$count}`, of a table larger than its place. */
  readonly moreRows: ChartPhrase;
  readonly moreColumns: ChartPhrase;
}

/** The words the engine itself writes, in the viewer's language: a channel no title names, and the figures it derives. */
export interface ChartWords {
  readonly x: string;
  readonly y: string;
  readonly y2: string;
  readonly color: string;
  readonly size: string;
  readonly angle: string;
  readonly text: string;
  readonly open: string;
  readonly high: string;
  readonly low: string;
  readonly close: string;
  readonly highest: string;
  readonly upperQuartile: string;
  readonly median: string;
  readonly lowerQuartile: string;
  readonly lowest: string;
  readonly value: string;
  readonly category: string;
  readonly level: string;
  readonly source: string;
  readonly target: string;
  readonly key: string;
  readonly comparedTo: string;
  /** Heads the phrase a figure's change is written as. */
  readonly change: string;
  /** Heads the share of a funnel's step before that a step keeps. */
  readonly kept: string;
  readonly phrases: ChartPhrases;
}

export interface ChartInput extends RowsInput {
  readonly chart: Declared;
  readonly overlays: readonly OverlayInput[];
  /** What an axis covers where its scale writes no `domain`, by the property its channels read; a null end is the data's own. */
  readonly domains?: Readonly<Record<string, ScaleDomain>>;
  /** What an expression may read beside `row` and `previous`, each value with the schema typing it. */
  readonly roots?: Readonly<Record<string, { readonly value: unknown; readonly schema?: object }>>;
  /** A listed IANA time zone, read by every date of the chart. */
  readonly timeZone: string;
  readonly weekStart: WeekStart;
  /** The viewer's language. */
  readonly locale: string;
  /** What `clock.now` reads, in milliseconds since 1970 UTC. */
  readonly now: number;
  readonly width: number;
  readonly height: number;
  readonly theme: ChartTheme;
  readonly words: ChartWords;
  /** The keys of the series the viewer hid, as the legend's entries name them. */
  readonly hidden?: readonly string[];
  /** The function a custom mark or chart names: its `mark` or `chart`, in whatever form the renderer carries it. */
  readonly drawingOf?: (declared: Declared) => DrawMark | DrawChart;
  /** The outlines a shape mark names: its `shapes`, in whatever form the renderer carries them, read once by `readOutlines`. */
  readonly shapesOf?: (mark: Declared) => GeographicOutlines;
}

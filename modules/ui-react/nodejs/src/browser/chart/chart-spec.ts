import type { WeekStart } from "@telorun/visualization";
import { readsAny, type Binding } from "../delegated.js";
import type { Style } from "../bindings.js";
import type { WireText } from "../texts.js";
import type { DestinationWire } from "../destination.js";
import type { ChartParameters } from "./chart-parameters.js";
import type { JsonSchema } from "../validation.js";

/** A chart, a mark or a scale as a document carries it: each channel a binding, each text a wire text. */
export interface ChartPart {
  kind: string;
  [key: string]: unknown;
}

/** Rows with what types them, and the row each is compared with. */
export interface ChartRows {
  row: JsonSchema;
  /** The number format of each property that has one. */
  formats?: Readonly<Record<string, Readonly<Record<string, unknown>>>>;
  rows: Binding;
  previous?: Binding;
}

/** The `chart` node of a page document. */
export interface ChartNodeSpec extends ChartRows {
  title?: WireText;
  description?: WireText;
  chart: ChartPart;
  overlays: readonly (ChartRows & { marks: readonly ChartPart[] })[];
  /** What an axis covers whose scale writes no domain, by property. */
  domains?: Binding;
  parameters?: ChartParameters;
  /** Where pressing what stands for one of its rows leads. */
  to?: DestinationWire;
  timeZone?: Binding;
  weekStart: WeekStart;
  style?: Style;
  fill?: boolean;
}

/** What a chart evaluates once per row, each binding wherever it stands. */
export function rowBindings(node: ChartNodeSpec): readonly Binding[] {
  return bindingsIn([node.chart, node.overlays.map((overlay) => overlay.marks)]);
}

function bindingsIn(value: unknown): Binding[] {
  if (Array.isArray(value)) return value.flatMap(bindingsIn);
  if (value === null || typeof value !== "object") return [];
  if (typeof (value as { expression?: unknown }).expression === "string") return [value as Binding];
  // The settings of a published function are data.
  return Object.entries(value).flatMap(([key, member]) => (key === "props" ? [] : bindingsIn(member)));
}

/** Whether anything a chart draws reads the root. */
export function chartReads(node: ChartNodeSpec, root: string): boolean {
  const whole = [node, ...node.overlays].flatMap(({ rows, previous }) => (previous === undefined ? [rows] : [rows, previous]));
  return readsAny([...whole, ...[node.timeZone, node.domains].filter((each) => each !== undefined), ...rowBindings(node)]).has(root);
}

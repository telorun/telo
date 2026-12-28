import type { ChartInput, ChartPhrases, ChartWords, Declared, DrawChart, DrawMark, GeographicOutlines, InputRow } from "@telorun/visualization";
import { formatOwn, isWireText, parsedText, type Texts, type WireText } from "../texts.js";
import type { ChartPart } from "./chart-spec.js";

/** Below this width a legend at the side leaves the plot too little, so it goes beneath it. */
export const COMPACT_WIDTH = 480;

/** A published drawing function as a document names it. */
export interface DrawingRef {
  module: { digest: string; name: string };
  export: string;
  abi: string;
}

/** The outlines a document names: a served GeoJSON file, and the property naming an outline in it. */
export interface OutlinesRef {
  outlines: { digest: string; name: string };
  key: string;
}

export type FileRef = DrawingRef | OutlinesRef;

const isObject = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === "object" && !Array.isArray(value);
const isDrawing = (value: unknown): value is DrawingRef => isObject(value) && isObject(value.module) && typeof value.export === "string" && typeof value.abi === "string";
const isOutlines = (value: unknown): value is OutlinesRef => isObject(value) && isObject(value.outlines) && typeof value.key === "string";

export const fileKey = (ref: FileRef): string => ("module" in ref ? `${ref.module.digest}/${ref.module.name}#${ref.export}` : `${ref.outlines.digest}/${ref.outlines.name}#${ref.key}`);

/** The published functions and outlines a chart and its marks name, each once. */
export function filesOf(parts: readonly ChartPart[]): readonly FileRef[] {
  const found = new Map<string, FileRef>();
  const visit = (value: unknown): void => {
    if (isDrawing(value) || isOutlines(value)) found.set(fileKey(value), value);
    else if (Array.isArray(value)) value.forEach(visit);
    else if (isObject(value)) for (const [key, member] of Object.entries(value)) if (key !== "props") visit(member);
  };
  parts.forEach(visit);
  return [...found.values()];
}

/** What a part names, among those loaded. */
export function loadedFrom(loaded: ReadonlyMap<string, unknown>): Pick<ChartInput, "drawingOf" | "shapesOf"> {
  return {
    drawingOf: (part: Declared) => loaded.get(fileKey(Object.values(part).find(isDrawing)!)) as DrawMark | DrawChart,
    shapesOf: (mark: Declared) => loaded.get(fileKey(Object.values(mark).find(isOutlines)!)) as GeographicOutlines,
  };
}

/**
 * A part as the engine takes it. Its texts are the words as they are read, or, with values of a row
 * beside them, the message filled from those.
 */
export function readPart(part: unknown, text: (text: WireText) => string): unknown {
  if (Array.isArray(part)) return part.map((item) => readPart(item, text));
  if (!isObject(part) || isDrawing(part) || isOutlines(part)) return part;
  if (typeof part.expression === "string") return part;
  if (isWireText(part)) {
    const parsed = parsedText(part);
    return "values" in parsed && parsed.values ? { text: parsed.message, lang: parsed.lang, values: parsed.values } : text(part);
  }
  return Object.fromEntries(Object.entries(part).map(([key, member]) => [key, key === "props" ? member : readPart(member, text)]));
}

/** `chart` with a legend at its side moved beneath it where there is no room beside it. */
export function fitted(chart: Declared, width: number): Declared {
  return width < COMPACT_WIDTH && (chart.legend ?? "right") === "right" ? { ...chart, legend: "bottom" } : chart;
}

/** The renderer's own text for each word the engine writes itself. */
const WORDS: Readonly<Record<keyof Omit<ChartWords, "phrases">, string>> = {
  x: "chartX",
  y: "chartY",
  y2: "chartSecondY",
  color: "chartColor",
  size: "chartSize",
  angle: "chartAngle",
  text: "chartText",
  open: "chartOpen",
  high: "chartHigh",
  low: "chartLow",
  close: "chartClose",
  highest: "chartHighest",
  upperQuartile: "chartUpperQuartile",
  median: "chartMedian",
  lowerQuartile: "chartLowerQuartile",
  lowest: "chartLowest",
  value: "chartValue",
  category: "chartCategory",
  level: "chartLevel",
  source: "chartSource",
  target: "chartTarget",
  key: "chartKey",
  comparedTo: "chartComparedTo",
  change: "chartChange",
  kept: "chartKept",
};

/** Those holding values the engine fills in, handed over as messages. */
const PHRASES: Readonly<Record<keyof ChartPhrases, string>> = {
  increase: "chartIncrease",
  decrease: "chartDecrease",
  unchanged: "chartUnchanged",
  moreRows: "chartMoreRows",
  moreColumns: "chartMoreColumns",
};

/** The engine's own words in the viewer's language. */
export function chartWords(texts: Texts): ChartWords {
  const own = texts.sets[texts.own] ?? {};
  const each = <K extends string, T>(keys: Readonly<Record<K, string>>, read: (key: string) => T) => Object.fromEntries(Object.entries<string>(keys).map(([word, key]) => [word, read(key)])) as Record<K, T>;
  return { ...each(WORDS, (key) => formatOwn(texts, key)), phrases: each(PHRASES, (key) => own[key]!.message) };
}

/** An outcome's rows; undefined for what is no list of them. */
export function rowsOf(value: unknown): readonly InputRow[] | undefined {
  return Array.isArray(value) && value.every(isObject) ? (value as InputRow[]) : undefined;
}

/** The compared rows: null where a row has no counterpart. */
export function previousOf(value: unknown): readonly (InputRow | null)[] | undefined {
  return Array.isArray(value) && value.every((row) => row === null || isObject(row)) ? (value as (InputRow | null)[]) : undefined;
}

import { isTextRecord, toPlainJson } from "@telorun/sdk";
import { drawSvg, type Svg, type TextMeasure } from "@telorun/svg-chart";
import {
  chartTheme,
  chartWords,
  loadPublished,
  prepareChart,
  type ChartCells,
  type Declared,
  type DrawChart,
  type DrawMark,
  type GeographicOutlines,
  type InputRow,
  type LoadedDrawing,
  type OverlayInput,
  type Published,
} from "@telorun/visualization";
import type { TextWriter } from "./bound-text.js";
import { publishedSlot } from "./catalog-keys.js";
import type { PanelRows } from "./dashboard-reading.js";
import { isMapping } from "./document-text.js";
import { askApplication } from "./part-failure.js";

/** How charts are drawn, the same for every one of a dashboard. */
export interface PictureStyle {
  readonly fontSize?: number;
  readonly palette?: readonly string[];
  /** Measures the texts in the font the pictures name. Omitted, a sans-serif laid out by average widths. */
  readonly measure?: TextMeasure;
}

/** What a chart is drawn over and in which words. */
export interface PictureRequest {
  /** What a refusal names. */
  readonly owner: string;
  readonly panel: Readonly<Record<string, unknown>>;
  /** The panel's place in the declaration. */
  readonly pointer: string;
  readonly answer: PanelRows;
  readonly width: number;
  readonly height: number;
  readonly texts: TextWriter;
  readonly lang: string;
  /** In milliseconds since the epoch. */
  readonly now: number;
  readonly title: string | null;
  readonly description: string | null;
  readonly style: PictureStyle;
  /** What the slot at a pointer names, once the caller may use it. */
  held(pointer: string): Promise<unknown>;
  /** Given every line of a chart that is itself a table, for who has a table of its own. */
  onCells?(cells: ChartCells): void;
}

/** The picture of a chart panel over the rows it was answered. */
export async function drawPicture({ owner, panel, pointer, answer, width, height, texts, lang, now, title, description, style, held, onCells }: PictureRequest): Promise<Svg> {
  const reader = new DrawingReader(texts, held, owner);
  const overlays = (panel.overlays ?? []) as readonly { readonly marks: readonly unknown[] }[];
  const rowsOf = ({ row, formats, rows, previous }: Pick<PanelRows, "row" | "formats" | "rows" | "previous">) => ({
    row,
    formats: formats as OverlayInput["formats"],
    rows: toPlainJson(rows) as readonly InputRow[],
    ...(previous && { previous: toPlainJson(previous) as readonly (InputRow | null)[] }),
  });
  const prepared = prepareChart({
    chart: (await reader.read(panel.chart, `${pointer}/chart`)) as Declared,
    ...rowsOf(answer),
    ...(answer.domains && { domains: toPlainJson(answer.domains) as NonNullable<PanelRows["domains"]> }),
    overlays: await Promise.all(
      overlays.map(async ({ marks }, index) => ({ ...rowsOf(answer.overlays[index]!), marks: (await reader.read(marks, `${pointer}/overlays/${index}/marks`)) as readonly Declared[] })),
    ),
    roots: { ...answer.roots },
    timeZone: answer.timeZone,
    weekStart: answer.weekStart,
    locale: lang,
    now,
    width,
    height,
    theme: chartTheme({ fontSize: style.fontSize, palette: style.palette }),
    words: chartWords(lang),
    // The reader put each where its part names it.
    drawingOf: (part) => (part.mark ?? part.chart) as DrawMark | DrawChart,
    shapesOf: (mark) => mark.shapes as GeographicOutlines,
  });
  const drawing = {
    ...prepared,
    layout: (widths: readonly number[], height?: number) => {
      const scene = prepared.layout(widths, height);
      const cells = onCells && scene.cells();
      if (cells) onCells(cells);
      return scene;
    },
  };
  return drawSvg(drawing, { fontSize: style.fontSize ?? chartTheme({}).fontSize, measure: style.measure, title: title ?? undefined, description: description ?? undefined });
}

/** Reads a declared drawing into what the layout engine takes: its texts in one language, and what other modules publish in its place. */
class DrawingReader {
  constructor(
    private readonly texts: TextWriter,
    private readonly held: (pointer: string) => Promise<unknown>,
    private readonly owner: string,
  ) {}

  async read(part: unknown, pointer: string): Promise<unknown> {
    if (Array.isArray(part)) return Promise.all(part.map((item, index) => this.read(item, `${pointer}/${index}`)));
    if (isTextRecord(part)) return this.texts.write(part, {});
    if (!isMapping(part)) return part;
    if (isTextRecord(part.text) && "values" in part) {
      const { message, lang } = this.texts.translated(part.text);
      return { text: message, lang, values: part.values };
    }
    const slot = publishedSlot(part.kind);
    const members = Object.entries(part).map(async ([key, member]) => [key, key === "props" || key === slot ? member : await this.read(member, `${pointer}/${key}`)] as const);
    const read = Object.fromEntries(await Promise.all(members));
    if (slot === undefined) return read;
    const { value, defaults } = await this.loaded(`${pointer}/${slot}`);
    return { ...read, [slot]: value, ...(defaults && { props: { ...defaults, ...(read.props as object | undefined) } }) };
  }

  /** What another module publishes at a slot, once the caller may use it. */
  private async loaded(slot: string): Promise<LoadedDrawing> {
    const published = (await this.held(slot)) as Published;
    return askApplication(() => loadPublished(published, this.owner));
  }
}

import {
  canonicalTypeSchemaId,
  formatMessage,
  InvokeError,
  isTextRecord,
  readMessage,
  resolveInvocableDispatcher,
  RuntimeError,
  timestampMillis,
  toPlainJson,
  type DataValidator,
  type InvokeContext,
  type ResourceContext,
  type ResourceInstance,
  type TextRecord,
} from "@telorun/sdk";
import { ChartFailure, chartTheme, chartWords, membersRead, prepareChart, type Declared, type DrawChart, type DrawMark, type GeographicOutlines, type InputRow, type WeekStart } from "@telorun/visualization";
import { readDrawable } from "./declared-chart.js";
import { closedSchema, elementSchema } from "./row-schema.js";
import { drawSvg, type MeasuredTexts, type TextMeasure } from "./svg-drawing.js";
import { PaintRefused } from "./svg-markup.js";

type Inputs = Record<string, unknown>;

/** A place in `inputs`, or rows written out. */
type RowsPath = { readonly root: string; readonly path: readonly (string | number)[] } | { readonly value: readonly unknown[] };

interface RenderResource {
  readonly metadata: { readonly name: string };
  readonly inputType: { readonly $ref: string };
  readonly rows: RowsPath;
  readonly chart: unknown;
  readonly overlays?: readonly { readonly rows: RowsPath; readonly marks: readonly unknown[] }[] | null;
  readonly palette?: readonly string[] | null;
  readonly font?: { readonly size?: number | null; readonly metrics?: unknown } | null;
  readonly [setting: string]: unknown;
}

interface DrawnRows {
  readonly from: RowsPath;
  readonly row: object;
}

interface Settings {
  readonly title?: TextRecord;
  readonly description?: TextRecord;
  readonly width?: number | bigint;
  readonly height?: number | bigint;
  readonly locale?: string;
  readonly timeZone?: string;
  readonly weekStart?: WeekStart;
}

interface Drawn {
  readonly svg: string;
  readonly width: number;
  readonly height: number;
  readonly mediaType: "image/svg+xml";
}

const PER_CALL = ["title", "description", "width", "height", "locale", "timeZone", "weekStart"] as const;
/** The failures that have a code of their own. */
const CODES: ReadonlySet<string | undefined> = new Set(["ERR_VISUALIZATION_SCALE_MISMATCH", "ERR_VISUALIZATION_COORDINATES_MISMATCH", "ERR_VISUALIZATION_LIMIT_EXCEEDED"]);

/** What a chart is offered where no height is written. */
const OFFERED_HEIGHT = 360;

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null;

function rowsAt(from: RowsPath, inputs: Inputs): readonly InputRow[] {
  let at: unknown = "value" in from ? from.value : inputs;
  if ("path" in from) for (const step of from.path) at = isObject(at) && Object.hasOwn(at, step) ? at[step] : undefined;
  return toPlainJson(at ?? []) as readonly InputRow[];
}

/** What the chart reads of the inputs as `data`: the members, all of them where it reads the whole, and the schema typing them. */
interface DataRead {
  readonly members: ReadonlySet<string> | null;
  readonly schema: object;
}

function dataOf({ members, schema }: DataRead, inputs: Inputs): { readonly value: unknown; readonly schema: object } {
  const read = members === null ? inputs : Object.fromEntries([...members].flatMap((name) => (Object.hasOwn(inputs, name) ? [[name, inputs[name]]] : [])));
  return { value: toPlainJson(read), schema };
}

/** Draws one chart as SVG: what it draws is read once, its rows and settings on each call. */
class Render implements ResourceInstance<Inputs, Drawn> {
  private readonly owner: string;
  private chart!: Declared;
  private rows!: DrawnRows;
  private overlays: readonly (DrawnRows & { readonly marks: readonly Declared[] })[] = [];
  private data: DataRead | undefined;
  private settings!: DataValidator;
  private measure: ((request: Record<string, unknown>, invokeCtx?: InvokeContext) => Promise<unknown>) | undefined;

  constructor(
    private readonly resource: RenderResource,
    private readonly ctx: ResourceContext,
  ) {
    this.owner = `SvgChart.Render '${resource.metadata.name}'`;
  }

  async init(): Promise<void> {
    const { resource, ctx, owner } = this;
    const contract = ctx.lookupSchema(resource.inputType.$ref);
    if (!contract) throw new RuntimeError("ERR_REF_UNRESOLVED", `${owner}: 'inputType' does not name a data shape.`);
    const typed = (from: RowsPath): DrawnRows => ({ from, row: "path" in from ? elementSchema(ctx, contract, from.path) : {} });
    this.chart = await readDrawable(resource.chart, "/chart", ctx, owner);
    this.rows = typed(resource.rows);
    this.overlays = await Promise.all(
      (resource.overlays ?? []).map(async ({ rows, marks }, index) => ({ ...typed(rows), marks: await Promise.all(marks.map((mark, at) => readDrawable(mark, `/overlays/${index}/marks/${at}`, ctx, owner))) })),
    );
    const members = membersRead([this.chart, this.overlays.map(({ marks }) => marks)], "data");
    if (members === null || members.size > 0) this.data = { members, schema: closedSchema(ctx, contract, contract) };
    if (resource.font?.metrics != null) this.measure = resolveInvocableDispatcher(resource.font.metrics, ctx, () => `${owner}: 'font.metrics'`);
    // A setting computed per call is held to what the kind says of it.
    const { properties } = ctx.lookupSchema(canonicalTypeSchemaId("SvgChart", "Render")) as { properties: Record<string, object> };
    this.settings = ctx.createSchemaValidator({ type: "object", properties: Object.fromEntries(PER_CALL.filter((name) => name !== "title" && name !== "description").map((name) => [name, properties[name]])) });
  }

  async invoke(inputs: Inputs, invokeCtx?: InvokeContext): Promise<Drawn> {
    const { ctx, owner, resource } = this;
    const { title, description, width = 640, height, locale = this.language(), timeZone = "UTC", weekStart = "monday" } = this.settingsFor(inputs);
    const fontSize = resource.font?.size ?? 12;
    const measure: TextMeasure | undefined = this.measure && (async (request) => (await this.measure!({ ...request }, invokeCtx)) as MeasuredTexts);
    try {
      const prepared = prepareChart({
        chart: this.shown(this.chart, locale) as Declared,
        row: this.rows.row,
        rows: rowsAt(this.rows.from, inputs),
        overlays: this.overlays.map(({ from, row, marks }) => ({ row, rows: rowsAt(from, inputs), marks: this.shown(marks, locale) as readonly Declared[] })),
        ...(this.data && { roots: { data: dataOf(this.data, inputs) } }),
        timeZone,
        weekStart,
        locale,
        now: timestampMillis(ctx.now()),
        width: Number(width),
        height: height === undefined ? OFFERED_HEIGHT : Number(height),
        theme: chartTheme({ palette: resource.palette ?? undefined, fontSize }),
        words: chartWords(locale),
        // The reader has put each where the part names it.
        drawingOf: (part) => (part.mark ?? part.chart) as DrawMark | DrawChart,
        shapesOf: (mark) => mark.shapes as GeographicOutlines,
      });
      const drawn = await drawSvg(prepared, { fontSize, height: height === undefined ? undefined : Number(height), measure, title: title && this.said(title, locale), description: description && this.said(description, locale) });
      return { ...drawn, mediaType: "image/svg+xml" };
    } catch (error) {
      if (error instanceof ChartFailure) {
        const { code, message, data } = error;
        throw new InvokeError(CODES.has(code) ? code! : "ERR_CHART_DATA_INVALID", `${owner}: ${message}`, data, { cause: error });
      }
      if (error instanceof PaintRefused) throw new InvokeError("ERR_CHART_DATA_INVALID", `${owner}: ${error.message}`, undefined, { cause: error });
      throw error;
    }
  }

  private settingsFor(inputs: Inputs): Settings {
    const settings: Record<string, unknown> = {};
    for (const name of PER_CALL) {
      const value = this.resource[name] == null ? undefined : this.ctx.expandValue(this.resource[name], { inputs });
      if (value != null) settings[name] = value;
    }
    const { title, description, ...judged } = settings;
    try {
      this.settings.validate(judged);
    } catch (error) {
      throw new InvokeError("ERR_CHART_DATA_INVALID", `${this.owner}: ${error instanceof Error ? error.message : String(error)}`, undefined, { cause: error });
    }
    return settings;
  }

  private language(): string {
    const { fallback } = this.ctx.translations;
    return fallback === "und" ? "en" : fallback;
  }

  /** A text in `locale`, in the words the application's translations have for it. */
  private said(record: TextRecord, locale: string): string {
    const { message, lang } = this.translated(record, locale);
    return formatMessage(message, lang, {});
  }

  private translated(record: TextRecord, locale: string) {
    const { text, lang } = this.ctx.translations.translate(locale, record);
    const read = readMessage(text);
    if (!read.ok) throw new RuntimeError("ERR_INVALID_VALUE", `${this.owner}: ${JSON.stringify(text)} is no message: ${read.problems.map(({ message }) => message).join("; ")}.`);
    return { message: read.message, lang };
  }

  /** A part with its texts in `locale`: words as they are read, and words with values of a row beside the message filled from them. */
  private shown(part: unknown, locale: string): unknown {
    if (Array.isArray(part)) return part.map((item) => this.shown(item, locale));
    if (!isObject(part) || part instanceof Map) return part;
    if (isTextRecord(part)) return this.said(part, locale);
    if (isTextRecord(part.text) && "values" in part) {
      const { message, lang } = this.translated(part.text, locale);
      return { text: message, lang, values: part.values };
    }
    return Object.fromEntries(Object.entries(part).map(([key, member]) => [key, key === "props" ? member : this.shown(member, locale)]));
  }
}

export async function create(resource: RenderResource, ctx: ResourceContext): Promise<ResourceInstance> {
  return new Render(resource, ctx);
}

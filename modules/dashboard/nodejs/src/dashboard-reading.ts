import { setImmediate as nextTurn } from "node:timers/promises";
import { InvokeError, type CelCostBudget, type InvokeContext, type ResourceContext } from "@telorun/sdk";
import { representBySchema } from "@telorun/cel";
import { askDataset, computedQuestion, isDataset, type AskingHost, type Dataset, type DatasetAnswer, type DatasetQuestion, type WeekStart } from "@telorun/semantic-layer";
import { TextWriter } from "./bound-text.js";
import type { ChoiceRequest, Choices } from "./choice-values.js";
import { readChoices } from "./choice-values.js";
import { failingPanel, type FailingPanel } from "./caller-issues.js";
import { publishedSlot } from "./catalog-keys.js";
import type { Principal } from "./dashboard-actor.js";
import { queriesOf, type AppliedFilter, type DashboardOutline, type PanelKind, type PanelPlace } from "./dashboard-outline.js";
import { DASHBOARD_LIMITS, limitExceeded } from "./dashboard-limits.js";
import { notOnDashboard } from "./dashboard-refusals.js";
import { pointerOf } from "./json-pointer.js";
import { AnswerWriting, type PanelWriting } from "./panel-writing.js";
import { nullableParameterSchema, type PageControl, type ParameterSchema, type ParameterValue } from "./parameter-values.js";
import { datasetOfApplication } from "./part-failure.js";
import type { Calendar } from "./period-presets.js";
import { plainValue } from "./plain-value.js";
import { QuestionLine } from "./question-line.js";
import { closedObject, propertiesOf, rowShape, type JsonSchema, type RowShape } from "./row-shape.js";

/** The value of each repeat around a panel, by the repeat's path. */
export type RepeatValues = Readonly<Record<string, unknown>>;

/** The rows of one question, with what types and formats them. */
export interface AnsweredRows extends RowShape {
  readonly rows: readonly Record<string, unknown>[];
  /** With a comparison, the row of the compared period beside each of `rows`, or null. */
  readonly previous?: readonly (Record<string, unknown> | null)[];
}

/** What an expression evaluated where the rows are drawn reads, with the schema typing it. */
export interface DrawnRoot {
  readonly value: Readonly<Record<string, unknown>>;
  readonly schema: JsonSchema;
}

export interface PanelRows extends AnsweredRows {
  /** The zone the rows are cut in, and the day their weeks begin on. */
  readonly timeZone: string;
  readonly weekStart: WeekStart;
  /** The period asked for along each time asked for, null at an open end; absent where none is. */
  readonly domains?: DatasetAnswer["domains"];
  /** One for each overlay, in their order. */
  readonly overlays: readonly AnsweredRows[];
  /** `parameters` holds those the chart, its overlays and `to` read; `repeat`, in one, the nearest one's value. */
  readonly roots: { readonly parameters: DrawnRoot; readonly repeat?: DrawnRoot };
}

/** What one request's reads are made with. */
export interface ReadingSource {
  readonly name: string;
  readonly outline: DashboardOutline;
  readonly failing: readonly FailingPanel[];
  readonly parameters: Readonly<Record<string, ParameterSchema>>;
  /** What each control offers and starts at. */
  controls(calendar: Calendar): readonly PageControl[];
  readonly principal: Principal;
  readonly host: AskingHost & Pick<ResourceContext, "clock" | "now" | "translations">;
  /** Evaluates the expressions in the value at a pointer of the declaration, those of a saved document within the budget. */
  expandAt(pointer: string, bindings: Record<string, unknown>, budget: CelCostBudget): unknown;
  held(pointer: string, invokeCtx?: InvokeContext): Promise<unknown>;
  /** The model of the dataset a query, a repeat or a control at a pointer asks, where it can be reached. */
  modelAt(pointer: string): JsonSchema | undefined;
}

const DEFAULT_REPEATS = 20;

/** A text of a panel, by its place in it. */
export type PanelText = "title" | "description" | "text" | `tabs/${number}/title`;

/** A panel as it is drawn for the values of the repeats around it. */
export interface PanelInstance {
  readonly place: PanelPlace;
  readonly repeat: RepeatValues;
}

/** What a repeat draws its panel for. */
export interface RepeatedValues {
  readonly values: readonly unknown[];
  /** Whether there are more. */
  readonly truncated: boolean;
}

export const noRoomForPanels = () =>
  limitExceeded("panels", DASHBOARD_LIMITS.drawnPanels, `One answer draws at most ${DASHBOARD_LIMITS.drawnPanels} panels, which leaves no room for what this repeats. Narrow what is repeated before it.`);

/** One answer's reads of an open dashboard for one caller, all over the same parameter values and within one budget. */
export class DashboardReading {
  private readonly writings = new AnswerWriting();
  private readonly chartBytes = new Map<string, number>();

  constructor(
    private readonly source: ReadingSource,
    /** Every parameter's value: an integer is a bigint, and null is nothing. */
    readonly parameters: Readonly<Record<string, ParameterValue>>,
    private readonly calendar: Calendar,
  ) {}

  get timeZone(): string {
    return this.calendar.timeZone;
  }

  get weekStart(): WeekStart {
    return this.calendar.weekStart;
  }

  /**
   * The rows of a chart panel and its overlays. Several panels answered together
   * share a `line`, which each joins before this first awaits anything.
   */
  async rows(path: string, repeat: RepeatValues = {}, invokeCtx?: InvokeContext, line = new QuestionLine(this.source.host.clock, invokeCtx)): Promise<PanelRows> {
    const place = this.place(path, "Dashboards.ChartPanel");
    const values = this.repeatValues(place, repeat);
    const bound = this.repeatRoot(place, values);
    const answers = await line.ask(
      queriesOf(place.panel, place.pointer).map(({ at }) => (askingCtx) => {
        const filters = [
          ...this.source.outline.applied(`${at}/dataset`, this.parameters, place.panel.unfilteredBy),
          ...this.source.outline.repeatFilters(`${at}/dataset`, place.repeats, values),
        ];
        return this.answered(at, () => this.question(place, values, at), filters, askingCtx);
      }),
    );
    const [{ domains, ...own }, ...overlays] = answers as [(typeof answers)[number], ...typeof answers];
    return {
      timeZone: this.timeZone,
      weekStart: this.weekStart,
      ...own,
      ...(domains && { domains }),
      overlays: overlays.map(({ domains: _domains, ...overlay }) => overlay),
      roots: { parameters: this.parametersRoot(this.source.outline.drawingParameters(place)), ...(bound && { repeat: bound }) },
    };
  }

  /** The values a repeat draws its panel for, ascending, and whether some are left out: past its `limit`, or past what one answer draws. */
  async repeated(path: string, repeat: RepeatValues = {}, invokeCtx?: InvokeContext): Promise<RepeatedValues> {
    const place = this.place(path, "Dashboards.RepeatPanel");
    const values = this.repeatValues(place, repeat);
    const { outline } = this.source;
    const at = `${place.pointer}/dataset`;
    const dataset = await this.dataset(at, invokeCtx);
    const dimension = String(place.panel.dimension);
    const each = outline.panelsOfEach(place).length;
    const limit = Math.min(Number(place.panel.limit ?? DEFAULT_REPEATS), Math.floor(DASHBOARD_LIMITS.drawnPanels / each));
    const filters = [...outline.applied(at, this.parameters), ...outline.repeatFilters(at, place.repeats, values)];
    // One past the limit tells whether there are more; records without a value come last.
    const question = { dimensions: [dimension], limit: Math.min(limit + 1, dataset.settings().limits.rows) };
    const { rows } = await this.ask(dataset, question, filters, invokeCtx);
    const found = rows.map((row) => plainValue(row[dimension])).filter((value) => value !== null);
    if (limit === 0 && found.length > 0) throw noRoomForPanels();
    return { values: found.slice(0, limit), truncated: found.length > limit };
  }

  /** What the choice control of a parameter offers. */
  async choices(parameter: string, request: ChoiceRequest = {}, invokeCtx?: InvokeContext): Promise<Choices> {
    const { outline, name } = this.source;
    const control = outline.choiceOf(parameter);
    if (!control) throw notOnDashboard(name, `offers no choices for ${parameter}`);
    const { dimension } = control;
    const at = `${control.pointer}/dataset`;
    const dataset = await this.dataset(at, invokeCtx);
    const filters = outline.applied(at, this.parameters, [parameter]);
    return readChoices(
      { parameter, dimension, mostRows: dataset.settings().limits.rows, ask: async (question, own) => (await this.ask(dataset, question, [...filters, ...own], invokeCtx)).rows },
      request,
    );
  }

  /** The Markdown of a `TextPanel` in a language, its values written in. */
  note(path: string, lang: string, repeat: RepeatValues = {}): string {
    const place = this.place(path, "Dashboards.TextPanel");
    return this.writeText("text", lang, place, this.repeatValues(place, repeat));
  }

  /** A text of a panel in a language, over what is bound where it stands. It is evaluated and counted once in an answer. */
  writeText(part: PanelText, lang: string, place: PanelPlace, values: RepeatValues = {}): string {
    const { host } = this.source;
    const writing = this.writing(place, values);
    const written = writing.evaluated(`${part} in ${lang}`, (budget) => {
      const roots = { ...this.bindings(place, values), clock: { now: host.now() }, locale: { lang, timeZone: this.timeZone } };
      return new TextWriter(host.translations, lang).write(textOf(place, part), roots, budget);
    });
    writing.sent(part, () => Buffer.byteLength(written));
    return written;
  }

  /** Counts a text of a panel that is sent as it is declared, for a page to write. */
  sendText(part: PanelText, place: PanelPlace, values: RepeatValues = {}): void {
    this.writing(place, values).sent(part, () => jsonBytes(textOf(place, part)));
  }

  /** Counts the declaration of a panel's chart: its marks, its overlays' and where it leads. */
  sendChart(place: PanelPlace, values: RepeatValues = {}): void {
    const { chart, overlays, to } = place.panel;
    this.writing(place, values).sent("chart", () => {
      const known = this.chartBytes.get(place.pointer);
      const bytes = known ?? jsonBytes([chart, ((overlays ?? []) as readonly { marks: unknown }[]).map(({ marks }) => marks), to]);
      this.chartBytes.set(place.pointer, bytes);
      return bytes;
    });
  }

  /**
   * Writes the panels of an answer before any is drawn, so that which of them no
   * longer fits, or costs too much, is decided in reading order whatever order
   * their rows arrive in. What fails here fails again as its panel is drawn,
   * and is told there.
   */
  async writeEach(panels: Iterable<PanelInstance>, write: (panel: PanelInstance) => void): Promise<void> {
    for (const panel of panels) {
      await nextTurn();
      try {
        write(panel);
      } catch {}
    }
  }

  /** Evaluates the queries of a chart panel ahead of its rows, which tell what fails. */
  evaluateQueries({ place, repeat }: PanelInstance): void {
    for (const { at } of queriesOf(place.panel, place.pointer)) this.question(place, repeat, at);
  }

  private question(place: PanelPlace, values: RepeatValues, at: string): unknown {
    return this.writing(place, values).evaluated(at, (budget) => this.source.expandAt(at, this.bindings(place, values), budget));
  }

  private writing({ pointer, repeats }: PanelPlace, values: RepeatValues): PanelWriting {
    return this.writings.of(pointer, repeats.map(({ path }) => values[path]));
  }

  /** The controls of the dashboard, in order, as a page offers them: each with its parameters and what it starts at. */
  pageControls(): readonly PageControl[] {
    return this.source.controls(this.calendar);
  }

  /** What the queries and texts of a panel read, each value as an expression holds it. */
  bindings(place: Pick<PanelPlace, "repeats">, values: RepeatValues = {}): { parameters: Readonly<Record<string, ParameterValue>>; repeat?: unknown } {
    const bound = this.repeatRoot(place, values);
    return { parameters: this.parameters, ...(bound && { repeat: representBySchema(bound.value, bound.schema) }) };
  }

  private parametersRoot(names: readonly string[]): DrawnRoot {
    return {
      value: Object.fromEntries(names.map((name) => [name, plainValue(this.parameters[name])])),
      schema: closedObject(names, Object.fromEntries(names.map((name) => [name, nullableParameterSchema(this.source.parameters[name]!)]))),
    };
  }

  /** The value of the nearest repeat around a panel, by its dimension. */
  private repeatRoot({ repeats }: Pick<PanelPlace, "repeats">, values: RepeatValues): DrawnRoot | undefined {
    const nearest = repeats.at(-1);
    if (!nearest) return undefined;
    const { path, dimension, pointer } = nearest;
    return { value: { [dimension]: values[path] }, schema: closedObject([dimension], propertiesOf(this.source.modelAt(pointer))) };
  }

  private place(path: string, kind: PanelKind): PanelPlace {
    const { name, outline, failing } = this.source;
    const place = outline.panels.find((panel) => panel.path === path);
    if (!place) throw notOnDashboard(name, `has no panel ${path}`);
    const failed = failing.find(({ pointer }) => pointer === place.pointer);
    if (failed) throw failingPanel(name, failed);
    if (place.kind !== kind) throw notOnDashboard(name, `has no ${kind} at ${path}`);
    return place;
  }

  /** Reads the value of each repeat around a panel: without one, a total over all of them would pass for its own. */
  private repeatValues({ path, repeats }: PanelPlace, given: RepeatValues): RepeatValues {
    const known = repeats.map((repeat) => repeat.path);
    const missing = known.filter((repeat) => given[repeat] === undefined || given[repeat] === null);
    const unknown = Object.keys(given).filter((repeat) => !known.includes(repeat));
    if (missing.length === 0 && unknown.length === 0) {
      return Object.fromEntries(repeats.map(({ path: repeat, dimension, pointer }) => [repeat, repeatedValue(given[repeat], propertiesOf(this.source.modelAt(pointer))?.[dimension])]));
    }
    throw new InvokeError(
      "ERR_INPUT_INVALID",
      `The panel ${path} is read with a value for ${known.length > 0 ? `each repeat around it, ${known.join(" and ")}, and nothing else` : "no repeat, since none is around it"}.`,
      {
        issues: [
          ...missing.map((repeat) => ({ pointer: pointerOf(["repeat"]), keyword: "required", params: { missingProperty: repeat } })),
          ...unknown.map((repeat) => ({ pointer: pointerOf(["repeat", repeat]), keyword: "additionalProperties", params: { additionalProperty: repeat } })),
        ],
      },
    );
  }

  private async answered(at: string, evaluated: () => unknown, filters: readonly AppliedFilter[], invokeCtx?: InvokeContext): Promise<AnsweredRows & { domains?: DatasetAnswer["domains"] }> {
    const dataset = await this.dataset(`${at}/dataset`, invokeCtx);
    const { dataset: _dataset, ...written } = evaluated() as DatasetQuestion & { dataset: unknown };
    const question = computedQuestion(written);
    const { rows, previous, domains } = await this.ask(dataset, question, filters, invokeCtx);
    return {
      ...rowShape(question, dataset.settings(), this.source.modelAt(at)),
      rows,
      ...(previous && { previous }),
      ...(domains && { domains }),
    };
  }

  private async dataset(pointer: string, invokeCtx?: InvokeContext): Promise<Dataset> {
    const dataset = await this.source.held(pointer, invokeCtx);
    if (!isDataset(dataset)) throw new Error(`The dashboard ${this.source.name} names no dataset at '${pointer}'.`);
    return datasetOfApplication(dataset);
  }

  private ask(dataset: Dataset, question: DatasetQuestion, filters: readonly AppliedFilter[], invokeCtx?: InvokeContext): Promise<DatasetAnswer> {
    const caller = { principal: this.source.principal, filters: filters as NonNullable<DatasetQuestion["filters"]>, timeZone: this.timeZone, weekStart: this.weekStart };
    return askDataset(dataset, question, caller, this.source.host, invokeCtx);
  }
}

/** A text of a panel as it is declared. */
function textOf({ panel }: PanelPlace, part: PanelText): unknown {
  const [member, index] = part.split("/");
  return member === "tabs" ? (panel.tabs as readonly { title: unknown }[])[Number(index)]!.title : panel[member!];
}

/** How large a declaration is as it is sent, without what another module publishes, which stands in it live. */
const jsonBytes = (declared: unknown): number =>
  Buffer.byteLength(
    JSON.stringify(declared, function (this: { kind?: unknown }, key: string, member: unknown) {
      if (key !== "" && publishedSlot(this.kind) === key) return undefined;
      return typeof member === "bigint" ? String(member) : member;
    }),
  );

const WHOLE = /^-?\d+$/;

/** A value of a repeat as its dataset holds it: a whole number past what JSON numbers hold exactly arrives as text. */
function repeatedValue(given: unknown, schema: JsonSchema | undefined): unknown {
  const whole = typeof given === "string" && WHOLE.test(given) && [schema?.type].flat().includes("integer");
  return whole ? BigInt(given) : given;
}

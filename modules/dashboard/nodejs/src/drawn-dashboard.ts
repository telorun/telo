import { timestampMillis, type InvokeContext, type ResourceContext } from "@telorun/sdk";
import type { ChartCells } from "@telorun/visualization";
import { languageOf, TextWriter } from "./bound-text.js";
import { drawPicture, type PictureStyle } from "./chart-picture.js";
import type { PanelKind, PanelPlace } from "./dashboard-outline.js";
import type { DashboardReading, PanelInstance, PanelText, RepeatValues } from "./dashboard-reading.js";
import { DrawingBudget } from "./drawing-budget.js";
import { GRID_COLUMNS, gridRows } from "./grid-layout.js";
import type { OpenDashboard, ReadRequest } from "./open-dashboard.js";
import { partFailure } from "./part-failure.js";

/** Where a panel stands and what it shows, everything already read and written out. */
export interface DrawnPanel {
  readonly path: string;
  readonly kind: PanelKind;
  /** The value it is drawn for, of each repeat around it, by the repeat's path. */
  readonly repeat: RepeatValues;
  /** The place in the whole list, from 0, of the panel holding it; null on the dashboard's own grid. */
  readonly parent: number | null;
  /** Which of its holder's grids it stands in, from 0: its place in `tabs`, else 0. */
  readonly grid: number;
  /** Its row in that grid, and in the row the column it starts at, both from 1. */
  readonly row: number;
  readonly column: number;
  /** How many of the 12 columns it takes. */
  readonly columns: number;
  readonly title: string | null;
  readonly description: string | null;
  /** The titles of a `TabsPanel`'s tabs, each a grid of its own. */
  readonly tabs: readonly string[];
  /** Whether a `RepeatPanel` leaves out values, past its `limit` or past what one drawing holds. */
  readonly truncated: boolean;
  /** The Markdown of a `TextPanel`. */
  readonly text: string | null;
  /** The chart of a `ChartPanel`, and the rows under it. */
  readonly picture: { readonly svg: string; readonly width: number; readonly height: number } | null;
  readonly rows: readonly Record<string, unknown>[] | null;
  readonly previous: readonly (Record<string, unknown> | null)[] | null;
  /** False for what only a page can show, a `CompositePanel`. */
  readonly drawable: boolean;
  /** Why it shows nothing, as a viewer may read it. The panels beside it are drawn. `code` is null where a chart cannot be laid out and has none. */
  readonly failure: { readonly code: string | null; readonly message: string } | null;
}

export interface DrawnDashboard {
  readonly dashboard: string;
  readonly version: number | null;
  readonly title: string;
  readonly timeZone: string;
  /** In reading order, each after the one holding it. */
  readonly panels: readonly DrawnPanel[];
}

/** How a dashboard is drawn: its charts' style and sizes, in pixels, the language, and who takes the tables. */
export interface DrawingOptions extends PictureStyle {
  /** How wide the dashboard's grid is, and the room between its columns. */
  readonly width?: number;
  readonly gap?: number;
  /** The height each chart is offered; one that holds less is as high as what it holds. */
  readonly height?: number;
  /** The language texts, numbers and dates are written in. Omitted, the application's own. */
  readonly lang?: string;
  /** Given each chart that is itself a table, with its panel's place in `panels`. */
  readonly onTable?: (panel: number, cells: ChartCells) => void;
}

/** A page as wide as a desktop's, with a page's own room between panels and the height it offers a chart. */
const PAGE = { width: 1200, gap: 16, height: 260 } as const;

/** Reads and draws an open dashboard whole, folded sections and every tab included. */
export async function drawDashboard(open: OpenDashboard, request: ReadRequest, options: DrawingOptions, ctx: ResourceContext, invokeCtx?: InvokeContext): Promise<DrawnDashboard> {
  const reading = open.read(request);
  const budget = await DrawingBudget.of(open, reading, ctx, invokeCtx);
  try {
    return await new Drawing(open, reading, budget, options, ctx, invokeCtx).drawn();
  } finally {
    await budget.close();
  }
}

/** Where the next panel goes: the grid it stands in, how wide that is, and the values of the repeats around it. */
interface Room {
  readonly parent: number | null;
  readonly grid: number;
  readonly width: number;
  readonly repeat: RepeatValues;
}

type Mapping = Readonly<Record<string, unknown>>;
type Shown = Pick<DrawnPanel, "title" | "description" | "tabs" | "truncated" | "text" | "picture" | "rows" | "previous" | "drawable" | "failure">;
type Mutable<T> = { -readonly [Key in keyof T]: T[Key] };
/** What a panel shows that no member of a drawn one holds: the values a repeat draws for, and a table chart's lines. */
interface Beside {
  values: readonly unknown[];
  cells?: ChartCells;
}

class Drawing {
  private readonly panels: DrawnPanel[] = [];
  private readonly places: ReadonlyMap<string, PanelPlace>;
  private readonly texts: TextWriter;
  private readonly lang: string;
  private readonly now: number;
  private readonly gap: number;

  constructor(
    private readonly open: OpenDashboard,
    private readonly reading: DashboardReading,
    private readonly budget: DrawingBudget,
    private readonly options: DrawingOptions,
    private readonly ctx: ResourceContext,
    private readonly invokeCtx: InvokeContext | undefined,
  ) {
    this.lang = languageOf(options.lang, ctx.translations);
    this.texts = new TextWriter(ctx.translations, this.lang);
    this.now = timestampMillis(ctx.now());
    this.gap = options.gap ?? PAGE.gap;
    this.places = new Map(open.outline.panels.map((place) => [place.pointer, place]));
  }

  async drawn(): Promise<DrawnDashboard> {
    const { name, version, declaration } = this.open;
    await this.budget.write((panel) => this.write(panel));
    await this.grid(declaration.cells, "/cells", { parent: null, grid: 0, width: this.options.width ?? PAGE.width, repeat: {} });
    return { dashboard: name, version, title: this.texts.write(declaration.title, {}), timeZone: this.reading.timeZone, panels: this.panels };
  }

  /**
   * Panels are drawn one by one in reading order, handing the thread back
   * between two.
   */
  private async grid(cells: unknown, pointer: string, room: Room): Promise<void> {
    await this.cells(((cells ?? []) as Mapping[]).map((cell, index) => ({ columns: cell.columns, place: this.places.get(`${pointer}/${index}/panel`)!, repeat: room.repeat })), room);
  }

  private async cells(cells: readonly { readonly columns?: unknown; readonly place: PanelPlace; readonly repeat: RepeatValues }[], room: Omit<Room, "repeat">): Promise<void> {
    const placed = gridRows(cells);
    for (const [index, row] of placed.entries()) {
      const width = (columns: number) => Math.floor((columns * (room.width + this.gap)) / GRID_COLUMNS) - this.gap;
      for (const { column, columns, cell } of row) {
        await this.budget.turn();
        const shown = await this.shown(cell.place, width(columns), cell.repeat);
        await this.place(cell.place, shown, { row: index + 1, column, columns }, { ...room, width: width(columns), repeat: cell.repeat });
      }
    }
  }

  /** Adds a panel to the list, then what it holds. */
  private async place(place: PanelPlace, { values, cells, ...shown }: Shown & Beside, at: Pick<DrawnPanel, "row" | "column" | "columns">, room: Room): Promise<void> {
    const { path, kind, panel, pointer } = place;
    const own = this.panels.push({ path, kind, repeat: room.repeat, parent: room.parent, grid: room.grid, ...at, ...shown }) - 1;
    // A drawing can still fail after its lines were read; a failed panel hands over none.
    if (cells && shown.failure === null) this.options.onTable?.(own, cells);
    const inside = { ...room, parent: own };
    await this.grid(panel.cells, `${pointer}/cells`, { ...inside, grid: 0 });
    for (const [index, { cells }] of ((panel.tabs ?? []) as Mapping[]).entries()) {
      await this.grid(cells, `${pointer}/tabs/${index}/cells`, { ...inside, grid: index });
    }
    await this.cells(values.map((value) => ({ columns: panel.columns, place: this.places.get(`${pointer}/panel`)!, repeat: { ...room.repeat, [path]: value } })), { ...inside, grid: 0 });
  }

  /** Writes every text of a panel, and counts its chart. */
  private write({ place, repeat }: PanelInstance): { title: string | null; description: string | null; text: string | null; tabs: string[] } {
    const { panel } = place;
    const text = (declared: unknown, part: PanelText) => (declared == null ? null : this.reading.writeText(part, this.lang, place, repeat));
    if (place.kind === "Dashboards.ChartPanel") this.reading.sendChart(place, repeat);
    return {
      title: text(panel.title, "title"),
      description: text(panel.description, "description"),
      text: text(panel.text, "text"),
      tabs: ((panel.tabs ?? []) as Mapping[]).map(({ title }, index) => text(title, `tabs/${index}/title`)!),
    };
  }

  private failing(at: string) {
    return this.open.failing.find(({ pointer }) => pointer === at);
  }

  /** What one panel shows. A failure is its own: every panel beside it is drawn. */
  private async shown(place: PanelPlace, width: number, repeat: RepeatValues): Promise<Shown & Beside> {
    const { panel, kind, path, pointer } = place;
    const shown: Mutable<Shown> & Beside = {
      title: null, description: null, tabs: [], truncated: false, text: null, picture: null, rows: null, previous: null, drawable: true, failure: null, values: [],
    };
    const failing = this.failing(pointer);
    if (failing) return { ...shown, failure: { code: failing.code, message: failing.message } };
    try {
      Object.assign(shown, this.write({ place, repeat }));
      switch (kind) {
        case "Dashboards.ChartPanel": {
          const answer = await this.budget.rows(place, repeat);
          const owner = `The panel ${path} of the dashboard ${this.open.name}`;
          const picture = { owner, panel, pointer, answer, width, height: this.options.height ?? PAGE.height, texts: this.texts, lang: this.lang, now: this.now, title: shown.title, description: shown.description, style: this.options };
          const onCells = this.options.onTable && ((cells: ChartCells) => void (shown.cells = cells));
          shown.picture = await drawPicture({ ...picture, onCells, held: (at) => this.open.held(at, this.invokeCtx) });
          shown.rows = answer.rows;
          shown.previous = answer.previous ?? null;
          break;
        }
        case "Dashboards.CompositePanel":
          shown.drawable = false;
          break;
        case "Dashboards.RepeatPanel": {
          const { values, truncated } = this.budget.repeated(place, repeat);
          shown.values = values;
          shown.truncated = truncated;
          break;
        }
      }
    } catch (error) {
      const { code, message } = partFailure(error, { what: `The panel ${path} of the dashboard ${this.open.name}`, log: this.ctx.log });
      shown.failure = { code: code ?? null, message };
    }
    return shown;
  }
}

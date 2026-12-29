import { setImmediate as nextTurn } from "node:timers/promises";
import { isCancellationError, isSuspension, type InvokeContext, type ResourceContext } from "@telorun/sdk";
import { DASHBOARD_LIMITS } from "./dashboard-limits.js";
import type { PanelPlace } from "./dashboard-outline.js";
import { noRoomForPanels, type DashboardReading, type PanelInstance, type PanelRows, type RepeatedValues, type RepeatValues } from "./dashboard-reading.js";
import type { OpenDashboard } from "./open-dashboard.js";
import { QuestionLine } from "./question-line.js";

/**
 * What one answer drawing a dashboard whole may hold. A panel written outside
 * every repeat always has its place; repeats share what is left in reading
 * order, one value at a time, each begun only where all it writes still fits.
 * It is closed once drawn, which ends what is still read.
 */
export class DrawingBudget {
  private readonly planned = new Map<string, RepeatedValues | { readonly error: unknown }>();
  /** Every panel drawn, in reading order. */
  private readonly instances: PanelInstance[] = [];
  private readonly line: QuestionLine;
  /** Those with rows to ask for. */
  private readonly charts: PanelInstance[] = [];
  private answers: ReadonlyMap<string, Promise<PanelRows>> | undefined;
  private room: number;

  private constructor(
    private readonly open: OpenDashboard,
    private readonly reading: DashboardReading,
    ctx: Pick<ResourceContext, "clock">,
    private readonly invokeCtx: InvokeContext | undefined,
  ) {
    this.line = new QuestionLine(ctx.clock, invokeCtx);
    this.room = DASHBOARD_LIMITS.drawnPanels - open.outline.panels.filter(({ repeats }) => repeats.length === 0).length;
  }

  /** Reads what each repeat is drawn for, before anything is drawn. */
  static async of(open: OpenDashboard, reading: DashboardReading, ctx: Pick<ResourceContext, "clock">, invokeCtx?: InvokeContext): Promise<DrawingBudget> {
    const budget = new DrawingBudget(open, reading, ctx, invokeCtx);
    await budget.plan(open.outline.panels.filter(({ repeats }) => repeats.length === 0), {});
    return budget;
  }

  /** What a repeat draws its panel for here; it throws why it draws nothing. */
  repeated({ path }: PanelPlace, repeat: RepeatValues): RepeatedValues {
    const planned = this.planned.get(placeOf(path, repeat));
    if (!planned) throw new Error(`The repeat ${path} of the dashboard ${this.open.name} was not planned.`);
    if ("error" in planned) throw planned.error;
    return planned;
  }

  /** Has every panel written, in reading order, before any is drawn. */
  write(write: (panel: PanelInstance) => void): Promise<void> {
    return this.reading.writeEach(this.instances, (panel) => {
      write(panel);
      if (panel.place.kind !== "Dashboards.ChartPanel") return;
      this.charts.push(panel);
      this.reading.evaluateQueries(panel);
    });
  }

  /** The rows of a chart panel. The first asked for asks for those of every panel, in reading order. */
  rows({ path }: PanelPlace, repeat: RepeatValues): Promise<PanelRows> {
    this.answers ??= new Map(
      this.charts.map((panel) => {
        const answer = this.reading.rows(panel.place.path, panel.repeat, this.invokeCtx, this.line);
        // Told where its panel is drawn, which may be never.
        answer.catch(() => {});
        return [placeOf(panel.place.path, panel.repeat), answer];
      }),
    );
    const answer = this.answers.get(placeOf(path, repeat));
    if (!answer) throw new Error(`The panel ${path} of the dashboard ${this.open.name} was not written.`);
    return answer;
  }

  /** Between two panels, so that a large dashboard keeps no other request waiting for the whole of it. */
  async turn(): Promise<void> {
    await nextTurn();
  }

  /** Ends every question still asked. */
  close(): Promise<void> {
    return this.line.close();
  }

  private async plan(places: readonly PanelPlace[], repeat: RepeatValues): Promise<void> {
    for (const place of places) {
      this.instances.push({ place, repeat });
      if (place.kind === "Dashboards.RepeatPanel") this.planned.set(placeOf(place.path, repeat), await this.fitted(place, repeat));
    }
  }

  private async fitted(place: PanelPlace, repeat: RepeatValues): Promise<RepeatedValues | { readonly error: unknown }> {
    let found: RepeatedValues;
    try {
      found = await this.reading.repeated(place.path, repeat, this.invokeCtx);
    } catch (error) {
      if (isCancellationError(error) || isSuspension(error)) throw error;
      return { error };
    }
    const each = this.open.outline.panelsOfEach(place);
    const values: unknown[] = [];
    for (const value of found.values) {
      if (each.length > this.room) break;
      this.room -= each.length;
      values.push(value);
      await this.plan(each, { ...repeat, [place.path]: value });
    }
    if (values.length === 0 && found.values.length > 0) return { error: noRoomForPanels() };
    return { values, truncated: found.truncated || values.length < found.values.length };
  }
}

/** Tells a panel drawn for some values of the repeats around it from the same one drawn for others. */
const placeOf = (path: string, repeat: RepeatValues): string => JSON.stringify([path, ...Object.entries(repeat).map(([at, value]) => [at, typeof value, String(value)])]);

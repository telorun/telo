import { timestampMillis, type CelCostBudget, type InvokeContext, type ResourceContext } from "@telorun/sdk";
import type { PreparedElements } from "@telorun/ui";
import type { FailingPanel } from "./caller-issues.js";
import type { Principal } from "./dashboard-actor.js";
import { DashboardOutline, type PanelPlace } from "./dashboard-outline.js";
import { DashboardReading } from "./dashboard-reading.js";
import { askApplication } from "./part-failure.js";
import { pageChart, type PageChart } from "./page-panels.js";
import { parametersOf, type DashboardParameters, type ParameterSchema } from "./parameter-values.js";
import type { Calendar } from "./period-presets.js";
import type { JsonSchema } from "./row-shape.js";
import type { Actor } from "./store-contract.js";

/** What a request says of the parameters, and the viewer's time zone, which a dashboard with one of its own ignores. */
export interface ReadRequest {
  /** Texts as an address holds them, or values: absent for the default, empty or null for cleared. */
  readonly parameters?: Readonly<Record<string, unknown>> | null;
  readonly timeZone?: string | null;
}

/** Where a dashboard's declaration came from: a manifest, or a prepared document. */
export interface DashboardSource {
  readonly name: string;
  readonly version: number | null;
  readonly declared: boolean;
  readonly owner: Actor | null;
  readonly tags: readonly string[];
  readonly declaration: Readonly<Record<string, unknown>>;
  readonly failing: readonly FailingPanel[];
  /** What the slot at a pointer names, live, with no permission asked. */
  live(pointer: string): object;
  /** The element of the composite the slot at a pointer names, prepared once for every page. */
  element(pointer: string): Promise<PreparedElements>;
  /** Asks for the use of what the slot at a pointer names. */
  permitUse(pointer: string, invokeCtx?: InvokeContext): Promise<void>;
  /** Evaluates the expressions at a pointer. A saved document's spend `budget`; the application answers for its own. */
  expandAt(pointer: string, bindings: Record<string, unknown>, budget: CelCostBudget): unknown;
  /** The model of the dataset the query, repeat or control at a pointer asks, where it can be reached. */
  modelAt(pointer: string): JsonSchema | undefined;
  release(): Promise<void>;
}

/** A dashboard opened for one caller, until it is released. */
export class OpenDashboard {
  readonly name: string;
  /** Null for a declared dashboard and for a draft. */
  readonly version: number | null;
  readonly declared: boolean;
  /** The current owner and tags, whatever version is open. */
  readonly owner: Actor | null;
  readonly tags: readonly string[];
  /**
   * The dashboard whole, every declaration it holds in its place under the name
   * its own module gives its kind: a text is a record, an expression a page
   * evaluates `{ expression, … }`, `to` a destination's spec and `presets` theirs.
   * An expression of a query is still compiled.
   */
  readonly declaration: Readonly<Record<string, unknown>>;
  /** The panels that fit the catalog no longer, as this caller may read of it; an empty `TextPanel` of its name stands in for each. */
  readonly failing: readonly FailingPanel[];
  /** Its panels, and the parameters each read follows. */
  readonly outline: DashboardOutline;
  private readonly parameters: DashboardParameters;

  constructor(
    private readonly source: DashboardSource,
    private readonly principal: Principal,
    private readonly ctx: ResourceContext,
  ) {
    this.name = source.name;
    this.version = source.version;
    this.declared = source.declared;
    this.owner = source.owner;
    this.tags = source.tags;
    this.declaration = source.declaration;
    this.failing = source.failing;
    this.outline = new DashboardOutline(source.declaration, (pointer) => ctx.declarationHandle!(source.live(pointer)));
    this.parameters = parametersOf(source.declaration, ctx);
  }

  /** The declared parameters, each as its JSON Schema. */
  get parameterSchemas(): Readonly<Record<string, ParameterSchema>> {
    return this.parameters.schemas;
  }

  /**
   * Resolves the parameters of one request, the one place they are: every read
   * of the answer is over the same values, in the dashboard's zone or the viewer's.
   */
  read({ parameters, timeZone }: ReadRequest = {}): DashboardReading {
    const { declaration, source, ctx } = this;
    const calendar: Calendar = {
      timeZone: (declaration.timeZone as string | null | undefined) ?? timeZone ?? "UTC",
      weekStart: (declaration.weekStart as Calendar["weekStart"] | null | undefined) ?? "monday",
      now: Math.floor(timestampMillis(ctx.now())),
    };
    return new DashboardReading(
      {
        name: this.name,
        outline: this.outline,
        failing: this.failing,
        parameters: this.parameters.schemas,
        controls: (at) => this.parameters.controls(at),
        principal: this.principal,
        host: ctx,
        expandAt: (pointer, bindings, budget) => source.expandAt(pointer, bindings, budget),
        held: (pointer, invokeCtx) => this.held(pointer, invokeCtx),
        modelAt: (pointer) => source.modelAt(pointer),
      },
      this.parameters.resolve(parameters ?? {}, calendar),
      calendar,
    );
  }

  /**
   * What the slot at a pointer into the declaration names, live: a dataset, a
   * composite, a mark, a chart, shapes. In a saved dashboard the caller is asked
   * `dashboards.use` of its key first; what the application declares needs none.
   */
  async held(pointer: string, invokeCtx?: InvokeContext): Promise<unknown> {
    await this.source.permitUse(pointer, invokeCtx);
    return this.source.live(pointer);
  }

  /** A chart panel as a page holds it before its rows are read. No dataset is asked, nor the use of one: a caller without it is refused the rows. */
  pageChart(place: PanelPlace, invokeCtx?: InvokeContext): Promise<PageChart> {
    return pageChart(
      { name: this.name, live: (pointer) => this.source.live(pointer), held: (pointer, useCtx) => this.held(pointer, useCtx), modelAt: (pointer) => this.source.modelAt(pointer) },
      place,
      this.ctx,
      invokeCtx,
    );
  }

  /** The part of the interface a `CompositePanel` places, once the caller may use it. */
  async pageElement({ pointer }: PanelPlace, invokeCtx?: InvokeContext): Promise<Pick<PreparedElements, "deliver">> {
    await this.source.permitUse(`${pointer}/composite`, invokeCtx);
    const element = await askApplication(() => this.source.element(`${pointer}/composite`));
    return { deliver: (...given) => askApplication(() => element.deliver(...given)) };
  }

  release(): Promise<void> {
    return this.source.release();
  }
}

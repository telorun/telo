import { isMapping } from "./document-text.js";
import { membersRead } from "./expression-reads.js";

/** A repeat a panel stands in, which draws it once for each value of a dimension. */
export interface EnclosingRepeat {
  readonly path: string;
  readonly pointer: string;
  readonly dimension: string;
}

/** One panel where it stands. */
export interface PanelPlace {
  /** The names from the dashboard down, joined with `.`; a tab adds nothing. */
  readonly path: string;
  /** Its place in the declaration. */
  readonly pointer: string;
  readonly kind: PanelKind;
  readonly panel: Readonly<Record<string, unknown>>;
  /** The repeats around it, outermost first. A read of it names the value of each. */
  readonly repeats: readonly EnclosingRepeat[];
}

export type PanelKind =
  | "Dashboards.ChartPanel"
  | "Dashboards.TextPanel"
  | "Dashboards.CompositePanel"
  | "Dashboards.SectionPanel"
  | "Dashboards.TabsPanel"
  | "Dashboards.RepeatPanel";

/** Binds a parameter to a dimension of a dataset, told from others by its identity. */
interface DeclaredFilter {
  readonly pointer: string;
  readonly dataset: string;
  readonly dimension: string;
  readonly operator: string;
  readonly parameter: string;
}

/** A filter a read asks its dataset with. */
export interface AppliedFilter {
  readonly dimension: string;
  readonly operator: string;
  readonly value: unknown;
}

type Mapping = Readonly<Record<string, unknown>>;

const list = (value: unknown): readonly Mapping[] => (Array.isArray(value) ? (value as Mapping[]) : []);

/** The panels of a dashboard and what each read of one follows. */
export class DashboardOutline {
  readonly panels: readonly PanelPlace[];
  private readonly parameters: readonly string[];
  private readonly filters: readonly DeclaredFilter[];

  constructor(
    readonly declaration: Mapping,
    /** What tells the dataset a slot names from every other. */
    private readonly datasetAt: (pointer: string) => string,
  ) {
    this.panels = [...panelsIn(list(declaration.cells), "/cells", undefined, [])];
    this.parameters = Object.keys((declaration.parameters ?? {}) as object);
    this.filters = list(declaration.filters).map(({ dimension, operator, parameter }, index) => {
      const pointer = `/filters/${index}`;
      return { pointer, dataset: datasetAt(`${pointer}/dataset`), dimension, operator, parameter } as DeclaredFilter;
    });
  }

  /** The parameters whose filters, queries, chart and destination decide a chart panel's rows. */
  rowParameters({ panel, pointer }: PanelPlace): string[] {
    const queries = queriesOf(panel, pointer);
    const filters = queries.flatMap(({ at }) => this.reaching(`${at}/dataset`, panel.unfilteredBy));
    return this.inOrder([...filters.map(({ parameter }) => parameter), ...this.parametersRead(queries.map(({ query }) => query)), ...this.drawingParameters({ panel })]);
  }

  /** The parameters a chart panel's title, description, marks, scales and destination read themselves, which its rows answer beside the rows. */
  drawingParameters({ panel }: Pick<PanelPlace, "panel">): string[] {
    return this.inOrder(this.parametersRead([panel.title, panel.description, panel.chart, list(panel.overlays).map(({ marks }) => marks), panel.to]));
  }

  /** The panels drawn for each value of a repeat: a repeat within it is one, and what that repeats is its own. */
  panelsOfEach({ path }: PanelPlace): readonly PanelPlace[] {
    return this.panels.filter(({ repeats }) => repeats.at(-1)?.path === path);
  }

  /** The parameters filtering the values a repeat draws its panel for. */
  repeatedParameters({ pointer }: PanelPlace): string[] {
    return this.inOrder(this.reaching(`${pointer}/dataset`).map(({ parameter }) => parameter));
  }

  /** The other parameters filtering the values of a choice control. */
  choiceParameters(parameter: string): string[] {
    const control = this.choiceOf(parameter);
    return control === undefined ? [] : this.inOrder(this.reaching(`${control.pointer}/dataset`, [parameter]).map(({ parameter: other }) => other));
  }

  /** The control offering the values of a parameter, and where it stands. */
  choiceOf(parameter: string): { readonly pointer: string; readonly dimension: string } | undefined {
    const controls = list(this.declaration.controls);
    const index = controls.findIndex((control) => control.kind === "Dashboards.ChoiceControl" && control.parameter === parameter);
    return index < 0 ? undefined : { pointer: `/controls/${index}`, dimension: String(controls[index]!.dimension) };
  }

  /** The parameters the titles, descriptions and notes of the panels read, wherever they stand. */
  textParameters(): string[] {
    const texts = this.panels.flatMap(({ panel }) => [panel.title, panel.description, panel.text, list(panel.tabs).map(({ title }) => title)]);
    return this.inOrder(this.parametersRead(texts));
  }

  /** The parameters any expression in a value of the declaration reads. */
  parametersRead(value: unknown): string[] {
    return this.inOrder(membersRead(value, "parameters", this.parameters));
  }

  /** The filters on the dataset a slot names, but those of the parameters left out; none for a parameter holding nothing. */
  applied(datasetPointer: string, values: Mapping, leftOut?: unknown): AppliedFilter[] {
    return this.reaching(datasetPointer, leftOut)
      .filter(({ parameter }) => values[parameter] != null)
      .map(({ dimension, operator, parameter }) => ({ dimension, operator, value: values[parameter] }));
  }

  /** Each repeat on the dataset a slot names, narrowing it to its value. */
  repeatFilters(datasetPointer: string, repeats: readonly EnclosingRepeat[], values: Mapping): AppliedFilter[] {
    const dataset = this.datasetAt(datasetPointer);
    return repeats
      .filter(({ pointer }) => this.datasetAt(`${pointer}/dataset`) === dataset)
      .map(({ path, dimension }) => ({ dimension, operator: "eq", value: values[path] }));
  }

  private reaching(datasetPointer: string, leftOut?: unknown): DeclaredFilter[] {
    const dataset = this.datasetAt(datasetPointer);
    const without = new Set(Array.isArray(leftOut) ? (leftOut as string[]) : []);
    return this.filters.filter((filter) => filter.dataset === dataset && !without.has(filter.parameter));
  }

  /** As the dashboard declares them, each once. */
  private inOrder(names: Iterable<string>): string[] {
    const found = new Set(names);
    return this.parameters.filter((name) => found.has(name));
  }
}

/** A chart panel's own query and each of its overlays', with where each stands. */
export function queriesOf(panel: Mapping, pointer: string): { query: Mapping; at: string }[] {
  return [{ query: panel.query as Mapping, at: `${pointer}/query` }, ...list(panel.overlays).map(({ query }, index) => ({ query: query as Mapping, at: `${pointer}/overlays/${index}/query` }))];
}

function* panelsIn(cells: readonly Mapping[], at: string, within: string | undefined, repeats: readonly EnclosingRepeat[]): Generator<PanelPlace> {
  for (const [index, { panel }] of cells.entries()) yield* panelAt(panel as Mapping, `${at}/${index}/panel`, within, repeats);
}

function* panelAt(panel: Mapping, pointer: string, within: string | undefined, repeats: readonly EnclosingRepeat[]): Generator<PanelPlace> {
  const path = within === undefined ? String(panel.name) : `${within}.${String(panel.name)}`;
  yield { path, pointer, kind: panel.kind as PanelKind, panel, repeats };
  if (Array.isArray(panel.cells)) yield* panelsIn(list(panel.cells), `${pointer}/cells`, path, repeats);
  for (const [index, { cells }] of list(panel.tabs).entries()) yield* panelsIn(list(cells), `${pointer}/tabs/${index}/cells`, path, repeats);
  if (isMapping(panel.panel)) yield* panelAt(panel.panel, `${pointer}/panel`, path, [...repeats, { path, pointer, dimension: String(panel.dimension) }]);
}

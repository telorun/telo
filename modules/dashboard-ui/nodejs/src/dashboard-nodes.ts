import { gridRows, nullableParameterSchema, partFailure, type AnsweredRows, type DashboardReading, type DrawingBudget, type OpenDashboard, type PageRowShape, type PanelInstance, type PanelPlace, type PanelText, type RepeatValues } from "@telorun/dashboard";
import { durationMs, isTextRecord, type InvokeContext, type ResourceContext, type TextRecord } from "@telorun/sdk";
import { errorNode, linkedByName, readsRoot, rootsRead, separateLocations, type Binding, type ElementRequest } from "@telorun/ui";
import { pageText, queryStates, stackNode, textNode, writtenText, type NodeText, type SpecNode } from "./answer-nodes.js";
import { CHOICES_SHOWN, controlsForm, shapeOf, type ControlWords } from "./page-controls.js";
import { expression, pageExpressions, type WrittenRoots } from "./page-expressions.js";

type Mapping = Readonly<Record<string, unknown>>;
type BoundText = { text: TextRecord; values: Record<string, Binding> };

/** The texts of a panel, evaluated once however many nodes show them. */
interface PanelTexts {
  readonly title?: NodeText;
  readonly description?: NodeText;
  readonly tabs: readonly NodeText[];
}

/** What the nodes of one answer are written for. */
export interface NodeSource {
  readonly open: OpenDashboard;
  readonly reading: DashboardReading;
  /** The dashboard's own path under the mount, `/api/analytics/dashboards/north`. */
  readonly path: string;
  /** Tells what is read of the dashboard from every other read of a page. */
  readonly id: string;
  readonly request: ElementRequest & { readonly lang: string };
  /** Absent where no whole dashboard is drawn, and so no control. */
  readonly words?: ControlWords;
  readonly ctx: ResourceContext;
  readonly invokeCtx: InvokeContext | undefined;
  /** Present for a document stored nowhere, which no read could name: the nodes hold their rows, parameters and repeats. */
  readonly preview?: {
    /** What the whole of it may hold. */
    readonly budget: DrawingBudget;
    /** What stands for a part of the interface, which is drawn once the dashboard is opened. */
    readonly placeholder: string;
    /** What a repeat says of the values it leaves out, showing `count`. */
    leftOut(count: number): string;
  };
}

const list = (value: unknown): readonly Mapping[] => (Array.isArray(value) ? (value as Mapping[]) : []);

/** The nodes a page draws a dashboard with, each panel reading for itself. */
export class DashboardNodes {
  private readonly places: ReadonlyMap<string, PanelPlace>;

  constructor(private readonly source: NodeSource) {
    this.places = new Map(source.open.outline.panels.map((place) => [place.pointer, place]));
  }

  async dashboard(): Promise<SpecNode[]> {
    const { open, reading, preview } = this.source;
    const { cells, title } = open.declaration;
    if (preview) await preview.budget.write((panel) => this.write(panel));
    // What a repeat holds is an answer of its own.
    else await reading.writeEach(open.outline.panels.filter(({ repeats }) => repeats.length === 0).map((place) => ({ place, repeat: {} })), (panel) => this.write(panel));
    // A shown dashboard names its page; a draft previewed stands in the editor's page, which has a title of its own.
    return this.finished([textNode(title as TextRecord, preview ? "heading" : "title"), ...(await this.controls()), ...(await this.grid(cells, "/cells", {}))]);
  }

  private async controls(): Promise<SpecNode[]> {
    const { open, reading, id, words, preview, invokeCtx } = this.source;
    if (list(open.declaration.controls).length === 0) return [];
    const refused = new Map<string, SpecNode>();
    /** What a preview offers. Refused, the field takes any value and the reason stands beneath the form. */
    const choices = async (parameter: string): Promise<readonly unknown[]> => {
      try {
        return (await reading.choices(parameter, { limit: CHOICES_SHOWN }, invokeCtx)).choices.map(({ value }) => value);
      } catch (error) {
        refused.set(parameter, this.refusal(error, `The control of ${parameter}`));
        return [];
      }
    };
    const form = await controlsForm({
      open,
      reading,
      id: `${id}/controls`,
      words: words!,
      choicesUrl: (parameter, read) => this.url(`/controls/${encodeURIComponent(parameter)}/choices`, read, {}),
      ...(preview && { choices }),
    });
    return [form, ...reading.pageControls().flatMap(({ parameters }) => refused.get(parameters[0]!.name) ?? [])];
  }

  /** Why a part is not shown, in its place. */
  private refusal(error: unknown, part: string): SpecNode {
    const { open, ctx } = this.source;
    const { code, message } = partFailure(error, { what: `${part} of the dashboard ${open.name}`, log: ctx.log });
    return errorNode(code ?? "ERR_DASHBOARD_PART_FAILED", message);
  }

  /** The panel a repeat holds, once for each value, on one grid. */
  async repeated(place: PanelPlace, repeat: RepeatValues, values: readonly unknown[]): Promise<SpecNode[]> {
    const each = this.source.open.outline.panelsOfEach(place);
    const panels = values.flatMap((value) => each.map((inner) => ({ place: inner, repeat: { ...repeat, [place.path]: value } })));
    await this.source.reading.writeEach(panels, (panel) => this.write(panel));
    return this.finished(await this.onceEach(place, repeat, values));
  }

  private onceEach({ panel, pointer, path }: PanelPlace, repeat: RepeatValues, values: readonly unknown[]): Promise<SpecNode[]> {
    const inner = this.places.get(`${pointer}/panel`)!;
    return this.placed(values.map((value) => ({ cell: panel, place: inner, repeat: { ...repeat, [path]: value } })));
  }

  /** A repeat of a preview, its panels in the answer itself. */
  private async repeats(place: PanelPlace, repeat: RepeatValues): Promise<SpecNode[]> {
    const { budget, leftOut } = this.source.preview!;
    const { values, truncated } = budget.repeated(place, repeat);
    return [...(await this.onceEach(place, repeat, values)), ...repeatNotes(values.length, truncated, truncated ? leftOut(values.length) : "")];
  }

  /** What every node goes through before it leaves: a link to a page of the application names it, for the page's own document to give its address. */
  private finished(nodes: readonly SpecNode[]): SpecNode[] {
    const { ctx, request } = this.source;
    const { spec } = separateLocations(nodes);
    return translated(linkedByName(spec), (record) => ctx.translations.translate(request.lang, record)) as SpecNode[];
  }

  private grid(cells: unknown, pointer: string, repeat: RepeatValues): Promise<SpecNode[]> {
    return this.placed(list(cells).map((cell, index) => ({ cell, place: this.places.get(`${pointer}/${index}/panel`)!, repeat })));
  }

  /** Panels on one grid, each as wide as its cell says: a preview draws them one by one, handing the thread back between two. */
  private async placed(panels: readonly { readonly cell: Mapping; readonly place: PanelPlace; readonly repeat: RepeatValues }[]): Promise<SpecNode[]> {
    if (panels.length === 0) return [];
    const cells: unknown[] = [];
    for (const row of gridRows(panels.map((panel) => ({ columns: panel.cell.columns, panel })))) {
      const { preview } = this.source;
      const drawn = preview ? [] : await Promise.all(row.map(({ cell: { panel } }) => this.panel(panel)));
      for (const [index, { columns, cell }] of row.entries()) {
        await preview?.budget.turn();
        const content = preview ? await this.panel(cell.panel) : drawn[index];
        cells.push({ columns, compactColumns: Number(cell.panel.cell.compactColumns ?? 12), content });
      }
    }
    return [{ type: "grid", fill: false, cells }];
  }

  private async panel(panel: PanelInstance): Promise<SpecNode> {
    return stackNode(await this.titled(panel));
  }

  /** Writes every text of a panel, and counts what is sent of it. */
  private write({ place, repeat }: PanelInstance): PanelTexts {
    const { panel, kind } = place;
    const written = (declared: unknown, part: PanelText) => (declared == null ? undefined : this.written(declared, part, place, repeat));
    if (kind === "Dashboards.ChartPanel") this.source.reading.sendChart(place, repeat);
    if (kind === "Dashboards.TextPanel" && panel.text != null && !this.readApart(place)) this.source.reading.note(place.path, this.source.request.lang, repeat);
    return {
      title: written(panel.title, "title"),
      description: written(panel.description, "description"),
      tabs: list(panel.tabs).map(({ title }, index) => written(title, `tabs/${index}/title`)!),
    };
  }

  /** What a panel draws, its title first. One that cannot be drawn says why in its place, and those beside it are drawn. */
  private async titled({ place, repeat }: PanelInstance): Promise<SpecNode[]> {
    const { panel, pointer, kind, path } = place;
    // An empty panel stands in for it, with nothing to write.
    const failing = this.source.open.failing.find((failed) => failed.pointer === pointer);
    if (failing) return [errorNode(failing.code, failing.message)];
    const head: SpecNode[] = [];
    try {
      const texts = this.write({ place, repeat });
      for (const [text, style] of [["title", "subheading"], ["description", "muted"]] as const) {
        const written = texts[text];
        if (written !== undefined) head.push(this.shown(panel[text], written, style));
      }
      switch (kind) {
        // A chart writes its texts itself, in the row of its menu.
        case "Dashboards.ChartPanel":
          return [await this.chart(place, repeat, texts, head)];
        case "Dashboards.TextPanel":
          return [...head, this.note(place, repeat)];
        case "Dashboards.CompositePanel": {
          const element = await this.source.open.pageElement(place, this.source.invokeCtx);
          if (this.source.preview) return [...head, textNode(writtenText(this.source.preview.placeholder), "muted")];
          return [...head, ...(await element.deliver({ request: this.source.request }, this.source.invokeCtx))];
        }
        // A section's title folds its description too, so both are part of it.
        case "Dashboards.SectionPanel":
          return [await this.section(place, repeat, texts)];
        case "Dashboards.TabsPanel":
          return [...head, await this.tabs(place, repeat, texts)];
        case "Dashboards.RepeatPanel":
          return [...head, ...(this.source.preview ? await this.repeats(place, repeat) : [this.fragment(place, repeat, this.source.open.outline.repeatedParameters(place))])];
      }
    } catch (error) {
      return [...head, this.refusal(error, `The panel ${path}`)];
    }
  }

  /** The chart of a panel under the query reading its rows, `head` standing for its texts while there are none. */
  private async chart(place: PanelPlace, repeat: RepeatValues, { title, description }: PanelTexts, head: readonly SpecNode[]): Promise<SpecNode> {
    const { open, reading, id, invokeCtx, preview } = this.source;
    const { panel, path } = place;
    const drawn = await open.pageChart(place, invokeCtx);
    const bound = this.writtenIn(place, repeat);
    const drawing = open.outline.drawingParameters(place);
    const held = await preview?.budget.rows(place, repeat);
    /** A member of what the panel's rows are answered with: read by the page, or here already. */
    const member = (name: string, value: unknown) => (held ? { value } : expression(`data.${name}`));
    const rows = ({ row, formats, compared }: PageRowShape, at: string, own: AnsweredRows | undefined) => ({
      row,
      ...(Object.keys(formats).length > 0 && { formats }),
      rows: member(`${at}rows`, own?.rows),
      ...(compared && { previous: member(`${at}previous`, own?.previous ?? null) }),
    });
    const written = this.writtenParameters(drawn.chart.selections);
    const chart: SpecNode = {
      type: "chart",
      fill: false,
      ...(title !== undefined && { title }),
      ...(description !== undefined && { description }),
      chart: pageExpressions(drawn.chart, bound),
      ...(written.length > 0 && { parameters: Object.fromEntries(written.map((name) => [name, shapeOf(open.parameterSchemas[name]!)])) }),
      ...(panel.to != null && { to: pageExpressions(panel.to, bound) }),
      ...rows(drawn, "", held),
      ...(drawn.timed && { domains: member("domains", held?.domains ?? null) }),
      overlays: drawn.overlays.map((overlay, index) => ({ ...rows(overlay, `overlays[${index}].`, held?.overlays[index]), marks: pageExpressions(overlay.marks, bound) })),
      timeZone: member("timeZone", held?.timeZone),
      weekStart: reading.weekStart,
    };
    if (held) return chart;
    const schema = answerOf({
      timeZone: { type: "string" },
      parameters: this.parametersSchema(drawing),
      ...(drawn.timed && { domains: { type: "object" } }),
      rows: { type: "array" },
      ...(drawn.compared && { previous: { type: "array" } }),
      overlays: { type: "array" },
    });
    return this.query({
      id: `${id}/${String(panel.name)}`,
      schema,
      tail: `/panels/${encodeURIComponent(path)}/rows`,
      sent: open.outline.rowParameters(place),
      repeat,
      content: [chart],
      head,
      reloads: true,
    });
  }

  private note(place: PanelPlace, repeat: RepeatValues): SpecNode {
    const { open, reading, request } = this.source;
    if (this.readApart(place)) return this.fragment(place, repeat, open.outline.parametersRead(place.panel.text));
    return markdownNode(reading.note(place.path, request.lang, repeat));
  }

  /** Whether a note follows parameters, and so is an answer of its own. */
  private readApart({ panel }: PanelPlace): boolean {
    return !this.source.preview && this.source.open.outline.parametersRead(panel.text).length > 0;
  }

  /** Nodes that follow parameters, which the server alone resolves: read apart from the dashboard's own. */
  private fragment(place: PanelPlace, repeat: RepeatValues, sent: readonly string[]): SpecNode {
    const node: SpecNode = { type: "fragment", fill: false, url: this.url(`/panels/${encodeURIComponent(place.path)}/view`, sent, repeat) };
    // A fragment reads the parameters the query around it declares, and a page declares none of a dashboard's.
    // The stack keeps the room between a repeat's grid and its note.
    return sent.length === 0 ? node : this.underParameters([place.kind === "Dashboards.RepeatPanel" ? stackNode([node]) : node], [], sent);
  }

  private async section(place: PanelPlace, repeat: RepeatValues, { title: text, description: shown }: PanelTexts): Promise<SpecNode> {
    const { panel, pointer } = place;
    const { title, description, open, cells } = panel;
    const node: SpecNode = {
      type: "collapsible",
      fill: false,
      text,
      open: open !== false,
      children: [...(shown === undefined ? [] : [this.shown(description, shown, "muted")]), ...(await this.grid(cells, `${pointer}/cells`, repeat))],
    };
    return this.follows(title) ? this.underTexts(node) : node;
  }

  private async tabs({ panel, pointer }: PanelPlace, repeat: RepeatValues, texts: PanelTexts): Promise<SpecNode> {
    const titles = list(panel.tabs).map(({ title }) => title);
    const tabs: unknown[] = [];
    for (const [index, { cells }] of list(panel.tabs).entries()) {
      tabs.push({ key: `tab-${index + 1}`, text: texts.tabs[index], children: await this.grid(cells, `${pointer}/tabs/${index}/cells`, repeat) });
    }
    const node: SpecNode = { type: "tabs", fill: false, size: null, tabs };
    return titles.some((title) => this.follows(title)) ? this.underTexts(node) : node;
  }

  /** A text of the declaration as it was written for this answer. */
  private shown(declared: unknown, written: NodeText, style: string): SpecNode {
    const node = textNode(written, style);
    return this.follows(declared) ? this.underTexts(node) : node;
  }

  private follows(text: unknown): boolean {
    return !this.source.preview && this.source.open.outline.parametersRead(text).length > 0;
  }

  /** A text as a page shows it: written out where nothing is left for the page to read. */
  private written(text: unknown, part: PanelText, place: PanelPlace, repeat: RepeatValues): NodeText {
    const { reading, request } = this.source;
    if (isTextRecord(text)) {
      reading.sendText(part, place, repeat);
      return text;
    }
    const bound = text as BoundText;
    const roots = new Set(Object.values(bound.values).flatMap((value) => [...rootsRead(value)]));
    roots.delete("repeat");
    if (this.source.preview) roots.delete("parameters");
    if (roots.size === 0) return writtenText(reading.writeText(part, request.lang, place, repeat));
    reading.sendText(part, place, repeat);
    return { text: bound.text, values: pageExpressions(bound.values, this.writtenIn(place, repeat)) as Record<string, unknown> };
  }

  /** What is written into the expressions of a panel: the value of the nearest repeat, and in a preview the parameters. */
  private writtenIn(place: PanelPlace, repeat: RepeatValues): WrittenRoots {
    const { reading, preview } = this.source;
    const bound = reading.bindings(place, repeat);
    return { ...(bound.repeat !== undefined && { repeat: bound.repeat as Mapping }), ...(preview && { parameters: bound.parameters }) };
  }

  /** A text that reads parameters, under the one query every such text of the dashboard shares. */
  private underTexts(node: SpecNode): SpecNode {
    const read = this.source.open.outline.textParameters();
    return this.underParameters([node], read, read);
  }

  private underParameters(content: readonly SpecNode[], sent: readonly string[], declared: readonly string[]): SpecNode {
    const answered = this.source.open.outline.textParameters();
    return this.query({ id: `${this.source.id}/parameters`, schema: answerOf({ parameters: this.parametersSchema(answered) }), tail: "/parameters", sent, declared, repeat: {}, content });
  }

  private query({ id, schema, tail, sent, declared = sent, repeat, content, head, reloads = false }: {
    id: string;
    schema: unknown;
    tail: string;
    sent: readonly string[];
    declared?: readonly string[];
    repeat: RepeatValues;
    content: readonly SpecNode[];
    head?: readonly SpecNode[];
    reloads?: boolean;
  }): SpecNode {
    const { reloadEvery } = this.source.open.declaration;
    return {
      type: "query",
      fill: false,
      query: {
        id,
        form: null,
        schema,
        method: "GET",
        url: this.url(tail, sent, repeat),
        input: null,
        query: Object.fromEntries(declared.map((name) => [name, { type: "string" }])),
        reloadOn: [],
        ...(reloads && reloadEvery != null && { reloadEvery: durationMs(reloadEvery) }),
      },
      content,
      ...queryStates(head),
    };
  }

  /** The address of a read, each parameter as the page's address holds it, and the value of each repeat, a whole number JSON would round as text. */
  private url(tail: string, sent: readonly string[], repeat: RepeatValues) {
    const { open, path } = this.source;
    return {
      path: { value: `${path}${tail}` },
      pathParams: {},
      queryParams: {
        ...(open.version !== null && { version: { value: String(open.version) } }),
        ...Object.fromEntries(sent.map((name) => [`parameters.${name}`, expression(`query.${name}`)])),
        ...(Object.keys(repeat).length > 0 && { repeat: { value: JSON.stringify(Object.fromEntries(Object.entries(repeat).map(([at, value]) => [at, typeof value === "bigint" ? String(value) : value]))) } }),
      },
    };
  }

  private parametersSchema(names: readonly string[]) {
    const { parameterSchemas } = this.source.open;
    return { type: "object", ...(names.length > 0 && { required: names }), properties: Object.fromEntries(names.map((name) => [name, shapeOf(nullableParameterSchema(parameterSchemas[name]!))])) };
  }

  /** The parameters the selections of a chart write, each once. */
  private writtenParameters(selections: unknown): string[] {
    const names = list(selections).flatMap(({ parameter, from, to }) => [parameter, from, to]);
    return [...new Set(names.filter((name): name is string => typeof name === "string"))];
  }
}

export const markdownNode = (markdown: string): SpecNode => ({ type: "markdown", fill: false, value: { value: markdown }, size: null });

/** What a repeat shows beside its panels: that there are none, or that some are left out. */
export function repeatNotes(count: number, truncated: boolean, leftOut: string): SpecNode[] {
  if (count === 0) return [textNode(pageText("nothingFound"), "muted")];
  return truncated ? [textNode(writtenText(leftOut), "muted")] : [];
}

const answerOf = (properties: Record<string, unknown>) => ({ type: "object", required: Object.keys(properties), properties });

/** Every text of the nodes in the viewer's language; a fixed value and the settings of a function are data. */
function translated(value: unknown, translate: (record: TextRecord) => TextRecord): unknown {
  if (Array.isArray(value)) return value.map((item) => translated(item, translate));
  if (isTextRecord(value)) return translate(value);
  if (typeof value !== "object" || value === null || Object.getPrototypeOf(value) !== Object.prototype) return value;
  const members = Object.entries(value);
  if (members.length === 1 && members[0]![0] === "value") return value;
  return Object.fromEntries(members.map(([key, member]) => [key, key === "props" ? member : translated(member, translate)]));
}

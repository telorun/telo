import { isTime, type Palette, type PaletteDataset } from "./editor-palette.js";
import { cel, Expression, isMapping } from "./document-writer.js";

/** A panel to begin with. In its texts and names `<time>`, `<category>`, `<other>`, `<measure>` and `<second>` stand for what the dataset has. */
interface PanelTemplate {
  /** The text naming it. */
  readonly name: string;
  readonly columns: number;
  /** Drawn from the dataset's rows; absent for a panel asking nothing. */
  readonly panel: Readonly<Record<string, unknown>>;
}

const row = (name: string) => cel(`row.<${name}>`);
const plot = (marks: readonly unknown[], more: Record<string, unknown> = {}) => ({ kind: "Visualization.Plot", marks, ...more });
const chart = (name: string, columns: number, query: Record<string, unknown>, drawn: unknown): PanelTemplate => ({ name, columns, panel: { kind: "Dashboards.ChartPanel", query: { dataset: "<dataset>", ...query }, chart: drawn } });
const one = { dimensions: ["<category>"], measures: ["<measure>"] };
const two = { dimensions: ["<category>", "<other>"], measures: ["<measure>"] };
const over = { dimensions: ["<time>"], grains: { "<time>": "auto" }, measures: ["<measure>"] };
const series = { dimensions: ["<time>", "<category>"], grains: { "<time>": "auto" }, measures: ["<measure>"] };

export const CHART_TEMPLATES: readonly PanelTemplate[] = [
  chart("templateFigure", 3, { measures: ["<measure>"] }, { kind: "Visualization.Stat", value: row("measure") }),
  chart("templateFigureCompared", 3, { measures: ["<measure>"], comparison: { dimension: "<time>", offset: { unit: "year", count: 1 } } }, {
    kind: "Visualization.Stat",
    value: row("measure"),
    comparedTo: cel("previous != null ? previous.<measure> : null"),
  }),
  chart("templateGauge", 3, { measures: ["<measure>"] }, { kind: "Visualization.Gauge", value: row("measure"), max: 100 }),
  chart("templateBars", 6, one, plot([{ kind: "Visualization.BarMark", x: row("measure"), y: row("category") }])),
  chart("templateStackedBars", 6, series, plot([{ kind: "Visualization.BarMark", x: row("time"), y: row("measure"), color: row("category") }])),
  chart("templateBarsWithTarget", 6, over, plot([{ kind: "Visualization.BarMark", x: row("time"), y: row("measure") }, { kind: "Visualization.RuleMark", y: 100 }])),
  chart("templateLine", 6, over, plot([{ kind: "Visualization.LineMark", x: row("time"), y: row("measure") }])),
  chart("templateLines", 6, series, plot([{ kind: "Visualization.LineMark", x: row("time"), y: row("measure"), color: row("category") }])),
  chart("templateArea", 6, over, plot([{ kind: "Visualization.AreaMark", x: row("time"), y: row("measure") }])),
  chart("templateSmallMultiples", 12, series, plot([{ kind: "Visualization.LineMark", x: row("time"), y: row("measure") }], { facet: { column: row("category") } })),
  chart("templatePoints", 6, { dimensions: ["<category>"], measures: ["<measure>", "<second>"] }, plot([{ kind: "Visualization.PointMark", x: row("measure"), y: row("second") }])),
  chart("templateHeatmap", 6, two, plot([{ kind: "Visualization.RectangleMark", x: row("category"), y: row("other"), color: row("measure") }])),
  chart("templateLabels", 6, two, plot([{ kind: "Visualization.TextMark", x: row("category"), y: row("other"), text: row("measure") }])),
  chart("templateBoxPlot", 6, two, plot([{ kind: "Visualization.BoxPlotMark", x: row("category"), y: row("measure") }])),
  chart("templateCandlesticks", 6, over, plot([{ kind: "Visualization.CandlestickMark", x: row("time"), open: row("measure"), high: row("measure"), low: row("measure"), close: row("measure") }])),
  chart("templateDonut", 4, one, plot([{ kind: "Visualization.SectorMark", angle: row("measure"), color: row("category") }], { coordinates: { kind: "Visualization.PolarCoordinates", innerRadius: 0.6 } })),
  chart("templateTreemap", 6, one, { kind: "Visualization.Treemap", levels: [row("category")], value: row("measure") }),
  chart("templateSunburst", 6, two, { kind: "Visualization.Sunburst", levels: [row("category"), row("other")], value: row("measure") }),
  chart("templateFunnel", 6, one, { kind: "Visualization.Funnel", category: row("category"), value: row("measure") }),
  chart("templateSankey", 6, two, { kind: "Visualization.Sankey", source: row("category"), target: row("other"), value: row("measure") }),
  chart("templateNetwork", 6, two, { kind: "Visualization.Network", source: row("category"), target: row("other"), value: row("measure") }),
  chart("templateTable", 12, one, { kind: "Visualization.Table", columns: [{ value: row("category") }, { value: row("measure") }] }),
  chart("templatePivotTable", 12, two, { kind: "Visualization.PivotTable", rows: [{ value: row("category") }], columns: [{ value: row("other") }], values: [{ value: row("measure") }] }),
];

/** One for each set of outlines, mark and chart of other libraries the catalog offers, named by its key. */
export function catalogTemplates({ shapes, marks, charts }: Palette): readonly (PanelTemplate & { readonly key: string })[] {
  return [
    ...shapes.map(({ key }) => ({ key, ...chart("templateMap", 6, one, plot([{ kind: "Visualization.ShapeMark", shapes: key, key: row("category"), color: row("measure") }], { coordinates: { kind: "Visualization.GeographicCoordinates" } })) })),
    ...marks.map(({ key }) => ({ key, ...chart("templateMark", 6, one, plot([{ kind: "Visualization.CustomMark", mark: key, channels: { x: { value: row("category") }, y: { value: row("measure") } }, props: {} }])) })),
    ...charts.map(({ key }) => ({ key, ...chart("templateChart", 6, one, { kind: "Visualization.CustomChart", chart: key, channels: {}, props: {} }) })),
  ];
}

/** The panels that ask nothing, or hold others. */
export const PANEL_TEMPLATES: readonly PanelTemplate[] = [
  { name: "templateNote", columns: 4, panel: { kind: "Dashboards.TextPanel", text: "…" } },
  { name: "templateSection", columns: 12, panel: { kind: "Dashboards.SectionPanel", title: "…", cells: [] } },
  { name: "templateTabs", columns: 12, panel: { kind: "Dashboards.TabsPanel", tabs: [{ title: "1", cells: [] }, { title: "2", cells: [] }] } },
  {
    name: "templateRepeat",
    columns: 12,
    panel: {
      kind: "Dashboards.RepeatPanel",
      dataset: "<dataset>",
      dimension: "<category>",
      limit: 6,
      panel: { ...chart("", 12, over, plot([{ kind: "Visualization.LineMark", x: row("time"), y: row("measure") }])).panel, name: "chart", title: { text: "{$each}", values: { each: cel("repeat.<category>") } } },
    },
  },
];

/** What stands for each name of a template in a dataset; a name it has nothing for is absent. */
function namesIn({ key, dimensions: held, measures }: PaletteDataset): Readonly<Record<string, string | undefined>> {
  const dimensions = held.map(({ name }) => name);
  const groups = held.filter((each) => !isTime(each)).map(({ name }) => name);
  // What identifies a record makes a poor group, and a dataset names it first.
  const [category = dimensions[0], other = dimensions.find((name) => name !== (groups.at(-1) ?? dimensions[0]))] = [...groups].reverse();
  return { dataset: key, time: held.find(isTime)?.name, category, other, measure: measures[0]?.name, second: (measures[1] ?? measures[0])?.name };
}

const NAME = /<(\w+)>/g;

/** The panel a template begins with over a dataset; undefined where the dataset lacks what it draws. */
export function templatePanel(template: PanelTemplate, dataset: PaletteDataset | undefined): Record<string, unknown> | undefined {
  const names = dataset ? namesIn(dataset) : {};
  let lacking = false;
  const written = (text: string) =>
    text.replace(NAME, (_, name: string) => {
      const found = names[name];
      if (found === undefined) lacking = true;
      return found ?? "";
    });
  const filled = (value: unknown): unknown => {
    if (typeof value === "string") return written(value);
    if (value instanceof Expression) return new Expression(value.tag, written(value.source));
    if (Array.isArray(value)) return value.map(filled);
    return isMapping(value) ? Object.fromEntries(Object.entries(value).map(([key, member]) => [written(key), filled(member)])) : value;
  };
  const panel = filled(template.panel) as Record<string, unknown>;
  return lacking ? undefined : panel;
}

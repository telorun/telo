import type { InvokeContext, ResourceContext } from "@telorun/sdk";
import { isDataset, type DatasetQuestion } from "@telorun/semantic-layer";
import { ChartReader, type AssetFile, type ChartPart } from "@telorun/ui";
import { CATALOG_SECTIONS, publishedSlot, type CatalogSection } from "./catalog-keys.js";
import { queriesOf, type PanelPlace } from "./dashboard-outline.js";
import type { DeclaredDashboard } from "./declared-dashboards.js";
import { isMapping } from "./document-text.js";
import { rowShape, type JsonSchema, type RowShape } from "./row-shape.js";

/** One question of a chart panel as a page knows it before anything is asked. */
export interface PageRowShape extends RowShape {
  /** Whether each row stands beside one of a compared period. */
  readonly compared: boolean;
}

/** A chart panel as a page holds it before its rows are read. */
export interface PageChart extends PageRowShape {
  readonly chart: ChartPart;
  /** Whether a time is among its dimensions, so its rows answer `domains`. */
  readonly timed: boolean;
  readonly overlays: readonly (PageRowShape & { readonly marks: readonly ChartPart[] })[];
}

/** What a page's chart is read from. */
export interface PageChartSource {
  readonly name: string;
  live(pointer: string): object;
  held(pointer: string, invokeCtx?: InvokeContext): Promise<unknown>;
  modelAt(pointer: string): JsonSchema | undefined;
}

/** What a chart panel draws with, asking its datasets nothing; the use of the drawings it names is asked for. */
export async function pageChart(source: PageChartSource, { panel, pointer, path }: PanelPlace, ctx: ResourceContext, invokeCtx?: InvokeContext): Promise<PageChart> {
  const [own, ...others] = queriesOf(panel, pointer).map(({ query, at }) => rowsOf(source, query as DatasetQuestion, at));
  const drawn = async (part: unknown, at: string): Promise<ChartPart> => {
    for (const slot of publishedSlots(part, at)) await source.held(slot, invokeCtx);
    return (await ChartReader.read(part, at, ctx, `The panel ${path} of the dashboard ${source.name}`)).part;
  };
  const overlays = (panel.overlays ?? []) as readonly { readonly marks: readonly unknown[] }[];
  const { timed, ...rows } = own!;
  return {
    ...rows,
    timed,
    chart: await drawn(panel.chart, `${pointer}/chart`),
    overlays: await Promise.all(
      overlays.map(async ({ marks }, index) => {
        const { timed: _timed, ...overlay } = others[index]!;
        return { ...overlay, marks: await Promise.all(marks.map((mark, at) => drawn(mark, `${pointer}/overlays/${index}/marks/${at}`))) };
      }),
    ),
  };
}

function rowsOf(source: PageChartSource, query: DatasetQuestion & { comparison?: unknown }, at: string): PageRowShape & { timed: boolean } {
  const dataset = source.live(`${at}/dataset`);
  if (!isDataset(dataset)) throw new Error(`The dashboard ${source.name} names no dataset at '${at}/dataset'.`);
  const settings = dataset.settings();
  return {
    ...rowShape(query, settings, source.modelAt(at)),
    compared: query.comparison != null,
    timed: (query.dimensions ?? []).some((name) => ["date", "instant"].includes(settings.dimensions[name]?.type ?? "")),
  };
}

/** Where a drawing names what another module publishes. */
function* publishedSlots(part: unknown, at: string): Generator<string> {
  if (Array.isArray(part)) for (const [index, item] of part.entries()) yield* publishedSlots(item, `${at}/${index}`);
  if (!isMapping(part)) return;
  const slot = publishedSlot(part.kind);
  for (const [key, member] of Object.entries(part)) {
    if (key === slot) yield `${at}/${key}`;
    else if (key !== "props") yield* publishedSlots(member, `${at}/${key}`);
  }
}

/** A drawing holding what each map of a catalog publishes, which is read as any other. */
const HOLDERS: Partial<Record<CatalogSection, (entry: unknown) => unknown>> = {
  marks: (mark) => ({ kind: "Visualization.CustomMark", mark }),
  charts: (chart) => ({ kind: "Visualization.CustomChart", chart }),
  shapes: (shapes) => ({ kind: "Visualization.ShapeMark", shapes }),
};

/** Every file the drawings a catalog lists, and those its declared dashboards use, are drawn with. */
export async function drawingAssets(
  entries: (section: CatalogSection) => Readonly<Record<string, unknown>>,
  declared: readonly DeclaredDashboard[],
  ctx: ResourceContext,
  owner: string,
): Promise<AssetFile[]> {
  const parts = CATALOG_SECTIONS.flatMap((section) => Object.entries(entries(section)).flatMap(([key, entry]) => (HOLDERS[section] ? [{ part: HOLDERS[section](entry), at: `/${section}/${key}` }] : [])));
  for (const { part } of declared) {
    const { declaration } = await part.assembled();
    parts.push(...chartsIn(declaration, ""));
  }
  return (await Promise.all(parts.map(({ part, at }) => ChartReader.read(part, at, ctx, owner)))).flatMap(({ assets }) => assets);
}

/** Every chart and mark of a dashboard, wherever its panel stands. */
function* chartsIn(value: unknown, at: string): Generator<{ part: unknown; at: string }> {
  if (Array.isArray(value)) for (const [index, item] of value.entries()) yield* chartsIn(item, `${at}/${index}`);
  if (!isMapping(value)) return;
  if (typeof value.kind === "string" && value.kind.startsWith("Visualization.")) yield { part: value, at };
  else for (const [key, member] of Object.entries(value)) yield* chartsIn(member, `${at}/${key}`);
}

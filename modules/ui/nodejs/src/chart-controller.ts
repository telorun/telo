import type { ResourceContext, ResourceInstance, RuntimeResource } from "@telorun/sdk";
import { ChartReader } from "./chart-declaration.js";
import { mergeAssets, ResolvedOnce, type Resolved } from "./composite.js";
import type { WeekStart } from "./date-ranges.js";
import { destinationAt } from "./destination.js";
import { modelSchema } from "./model-schema.js";
import type { Binding } from "./row-binding.js";

type ChartResource = RuntimeResource & {
  title?: unknown;
  description?: unknown;
  model: unknown;
  rows: Binding;
  chart: unknown;
  overlays?: { model: unknown; rows: Binding; marks: unknown[] }[] | null;
  to?: unknown;
  timeZone?: Binding | null;
  weekStart?: WeekStart | null;
};

/** A chart of the rows a page reads, as the node a renderer lays out: what it draws is read once, its values as the page is shown. */
class Chart extends ResolvedOnce {
  constructor(
    private readonly resource: ChartResource,
    private readonly ctx: ResourceContext,
  ) {
    super();
  }

  protected async resolve(): Promise<Resolved> {
    const { resource, ctx } = this;
    const owner = `Ui.Chart '${resource.metadata.name}'`;
    const chart = await ChartReader.read(resource.chart, "/chart", ctx, owner);
    const overlays = await Promise.all(
      (resource.overlays ?? []).map(async ({ model, rows, marks }, index) => ({
        row: modelSchema(model, ctx, owner, `overlays.${index}.model`),
        rows,
        marks: await Promise.all(marks.map((mark, at) => ChartReader.read(mark, `/overlays/${index}/marks/${at}`, ctx, owner))),
      })),
    );
    return {
      node: {
        type: "chart",
        ...(resource.title == null ? {} : { title: resource.title }),
        ...(resource.description == null ? {} : { description: resource.description }),
        chart: chart.part,
        row: modelSchema(resource.model, ctx, owner),
        rows: resource.rows,
        overlays: overlays.map(({ row, rows, marks }) => ({ row, rows, marks: marks.map((mark) => mark.part) })),
        ...(resource.to == null ? {} : { to: await destinationAt(resource.to, ctx, () => `'to' of ${owner}`) }),
        ...(resource.timeZone == null ? {} : { timeZone: resource.timeZone }),
        weekStart: resource.weekStart ?? "monday",
        fill: false,
      },
      assets: mergeAssets(chart.assets, ...overlays.flatMap(({ marks }) => marks.map((mark) => mark.assets))),
    };
  }
}

export async function create(resource: ChartResource, ctx: ResourceContext): Promise<ResourceInstance> {
  return new Chart(resource, ctx);
}

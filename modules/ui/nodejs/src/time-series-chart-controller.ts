import type { ResourceInstance, RuntimeResource } from "@telorun/sdk";
import type { Provided } from "./composite.js";
import { filledProvided } from "./fill-marking.js";
import type { Binding } from "./row-binding.js";

type TimeSeriesChartResource = RuntimeResource & {
  series: Binding;
  label?: Binding | null;
  from?: Binding | null;
  to?: Binding | null;
  mode?: "line" | "area" | null;
  stacked?: boolean | null;
  format?: "number" | "percent" | "bytes" | "duration" | null;
  unit?: unknown;
  zoom?: { from: string; to: string } | null;
};

/** A chart of time series: its values are delegated, so it provides the node as written, every default filled. */
class TimeSeriesChart implements ResourceInstance {
  constructor(private readonly resource: TimeSeriesChartResource) {}

  async provide(): Promise<Provided> {
    const { series, label, from, to, mode, stacked, format, unit, zoom } = this.resource;
    return filledProvided({
      node: {
        type: "time-series-chart",
        series,
        label: label ?? null,
        from: from ?? null,
        to: to ?? null,
        mode: mode ?? "line",
        stacked: stacked ?? false,
        format: format ?? "number",
        unit: unit ?? null,
        zoom: zoom ? { from: zoom.from, to: zoom.to } : null,
        fill: false,
      },
      assets: [],
    });
  }
}

export async function create(resource: TimeSeriesChartResource): Promise<ResourceInstance> {
  return new TimeSeriesChart(resource);
}

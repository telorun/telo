/** Every kind of chart by the kind it is declared as. A new one is a file in `charts/` and a line here. */

import type { ChartKind } from "./chart-kind.js";
import { customChart } from "./charts/custom-chart.js";
import { funnelChart } from "./charts/funnel-chart.js";
import { gaugeChart } from "./charts/gauge-chart.js";
import { networkChart } from "./charts/network-chart.js";
import { pivotTableChart } from "./charts/pivot-table-chart.js";
import { sankeyChart } from "./charts/sankey-chart.js";
import { statChart } from "./charts/stat-chart.js";
import { sunburstChart } from "./charts/sunburst-chart.js";
import { tableChart } from "./charts/table-chart.js";
import { treemapChart } from "./charts/treemap-chart.js";
import { plotChart } from "./plot-chart.js";

const CHARTS: Readonly<Record<string, ChartKind>> = {
  "Visualization.Plot": plotChart,
  "Visualization.Treemap": treemapChart,
  "Visualization.Sunburst": sunburstChart,
  "Visualization.Sankey": sankeyChart,
  "Visualization.Network": networkChart,
  "Visualization.Funnel": funnelChart,
  "Visualization.Gauge": gaugeChart,
  "Visualization.Stat": statChart,
  "Visualization.Table": tableChart,
  "Visualization.PivotTable": pivotTableChart,
  "Visualization.CustomChart": customChart,
};

export function chartKind(kind: string): ChartKind {
  if (!Object.hasOwn(CHARTS, kind)) throw new RangeError(`the chart engine draws no chart ${kind}`);
  return CHARTS[kind]!;
}

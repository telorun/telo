import type { ResourceContext, ResourceInstance } from "@telorun/sdk";
import { declarationOf, type DeclaredPart } from "./chart-declaration.js";

type Declaration = Parameters<typeof declarationOf>[1];

/** The controller of a kind that only declares. Each kind has one, which knows what it is named even under a library's own name. */
const declares = (kind: string) => ({
  create: async (resource: Declaration, ctx: ResourceContext): Promise<ResourceInstance & DeclaredPart> => ({ declaration: () => declarationOf(kind, resource, ctx) }),
});

export const Plot = /* @__PURE__ */ declares("Plot");
export const Treemap = /* @__PURE__ */ declares("Treemap");
export const Sunburst = /* @__PURE__ */ declares("Sunburst");
export const Sankey = /* @__PURE__ */ declares("Sankey");
export const Network = /* @__PURE__ */ declares("Network");
export const Funnel = /* @__PURE__ */ declares("Funnel");
export const Gauge = /* @__PURE__ */ declares("Gauge");
export const Stat = /* @__PURE__ */ declares("Stat");
export const Table = /* @__PURE__ */ declares("Table");
export const PivotTable = /* @__PURE__ */ declares("PivotTable");
export const CustomChart = /* @__PURE__ */ declares("CustomChart");
export const BarMark = /* @__PURE__ */ declares("BarMark");
export const LineMark = /* @__PURE__ */ declares("LineMark");
export const AreaMark = /* @__PURE__ */ declares("AreaMark");
export const PointMark = /* @__PURE__ */ declares("PointMark");
export const RuleMark = /* @__PURE__ */ declares("RuleMark");
export const RectangleMark = /* @__PURE__ */ declares("RectangleMark");
export const SectorMark = /* @__PURE__ */ declares("SectorMark");
export const TextMark = /* @__PURE__ */ declares("TextMark");
export const ShapeMark = /* @__PURE__ */ declares("ShapeMark");
export const BoxPlotMark = /* @__PURE__ */ declares("BoxPlotMark");
export const CandlestickMark = /* @__PURE__ */ declares("CandlestickMark");
export const CustomMark = /* @__PURE__ */ declares("CustomMark");
export const LinearScale = /* @__PURE__ */ declares("LinearScale");
export const LogarithmicScale = /* @__PURE__ */ declares("LogarithmicScale");
export const TimeScale = /* @__PURE__ */ declares("TimeScale");
export const BandScale = /* @__PURE__ */ declares("BandScale");
export const PointScale = /* @__PURE__ */ declares("PointScale");
export const OrdinalScale = /* @__PURE__ */ declares("OrdinalScale");
export const SequentialScale = /* @__PURE__ */ declares("SequentialScale");
export const DivergingScale = /* @__PURE__ */ declares("DivergingScale");
export const ThresholdScale = /* @__PURE__ */ declares("ThresholdScale");
export const PolarCoordinates = /* @__PURE__ */ declares("PolarCoordinates");
export const GeographicCoordinates = /* @__PURE__ */ declares("GeographicCoordinates");
export const PointSelection = /* @__PURE__ */ declares("PointSelection");
export const IntervalSelection = /* @__PURE__ */ declares("IntervalSelection");

/** Every kind of mark by the kind it is declared as. A new one is a file in `marks/` and a line here. */

import { areaMark } from "./marks/area-mark.js";
import { barMark } from "./marks/bar-mark.js";
import { boxPlotMark } from "./marks/box-plot-mark.js";
import { candlestickMark } from "./marks/candlestick-mark.js";
import { customMark } from "./marks/custom-mark.js";
import { lineMark } from "./marks/line-mark.js";
import { pointMark } from "./marks/point-mark.js";
import { rectangleMark } from "./marks/rectangle-mark.js";
import { ruleMark } from "./marks/rule-mark.js";
import { sectorMark } from "./marks/sector-mark.js";
import { shapeMark } from "./marks/shape-mark.js";
import { textMark } from "./marks/text-mark.js";
import type { MarkKind } from "./plot-layer.js";

const MARKS: Readonly<Record<string, MarkKind>> = {
  "Visualization.BarMark": barMark,
  "Visualization.LineMark": lineMark,
  "Visualization.AreaMark": areaMark,
  "Visualization.PointMark": pointMark,
  "Visualization.RuleMark": ruleMark,
  "Visualization.RectangleMark": rectangleMark,
  "Visualization.SectorMark": sectorMark,
  "Visualization.TextMark": textMark,
  "Visualization.ShapeMark": shapeMark,
  "Visualization.BoxPlotMark": boxPlotMark,
  "Visualization.CandlestickMark": candlestickMark,
  "Visualization.CustomMark": customMark,
};

export function markKind(kind: string): MarkKind {
  if (!Object.hasOwn(MARKS, kind)) throw new RangeError(`the chart engine draws no mark ${kind}`);
  return MARKS[kind]!;
}

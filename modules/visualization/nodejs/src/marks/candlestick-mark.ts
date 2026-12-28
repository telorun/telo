import { BarSlots } from "../bar-slots.js";
import { coordinateOf, placeOf, rowsIn, widen, type Layer, type MarkKind, type PlannedLayer, type PlotPlan } from "../plot-layer.js";
import type { SceneNode } from "../scene-contract.js";
import { segmentPath } from "../scene-geometry.js";

const PRICES = ["open", "high", "low", "close"] as const;
/** The part of its strip a body fills. */
const BODY = 0.7;
const WIDTH = 1.5;

/** A wick from the lowest to the highest price and a body from the first to the last, hollow where it rose. */
export const candlestickMark: MarkKind = {
  positions: { x: "x", open: "y", high: "y", low: "y", close: "y" },
  others: [],
  plan(layer: Layer, plot: PlotPlan): PlannedLayer {
    const coordinates = new Map<number, number>();
    const prices = new Map<number, Record<(typeof PRICES)[number], number>>();
    const own = layer.overlay === null;
    for (const row of layer.rows) {
      const x = coordinateOf(layer, plot, "x", "x", row);
      const [open, high, low, close] = PRICES.map((name) => coordinateOf(layer, plot, "y", name, row));
      if (x === undefined || open === undefined || high === undefined || low === undefined || close === undefined) continue;
      coordinates.set(row, x);
      prices.set(row, { open, high, low, close });
      if (own) for (const price of [open, high, low, close]) widen(plot.axes.y, price);
    }
    const slots = new BarSlots(plot.axes.x!, coordinates, own);
    return {
      draw(space, panel, canvas) {
        const { x, y } = plot.axes;
        for (const row of rowsIn(layer, panel, [...coordinates.keys()])) {
          const at = coordinates.get(row)!;
          const span = x!.categorical && !x!.inside(at) ? undefined : slots.span(at);
          const { open, high, low, close } = prices.get(row)!;
          if (span === undefined || ![open, high, low, close].every((price) => y!.inside(price))) continue;
          const rose = close >= open;
          const color = rose ? plot.theme.rise : plot.theme.fall;
          const middle = (span.from + span.to) / 2;
          const half = ((span.to - span.from) * BODY) / 2;
          const [first, last] = [y!.position(open), y!.position(close)].sort((a, b) => a - b) as [number, number];
          const paint = rose ? { stroke: color, strokeWidth: WIDTH } : { fill: color, stroke: color, strokeWidth: WIDTH };
          const body = space.block({ from: middle - half, to: middle + half }, { from: first, to: last }, paint, { axis: "y", position: y!.position(close) });
          const wick = (from: number, to: number): SceneNode[] =>
            from === to ? [] : [{ type: "path", d: segmentPath(space.point(middle, y!.position(from)), space.point(middle, y!.position(to))), stroke: color, strokeWidth: WIDTH }];
          const ends = [space.point(middle - half, y!.position(high)), space.point(middle + half, y!.position(low))] as const;
          const datum = canvas.datum({
            ...placeOf(layer, panel, row),
            anchor: body.anchor,
            hit: space.round
              ? body.hit
              : { type: "rectangle", x: ends[0].x, y: Math.min(ends[0].y, ends[1].y), width: ends[1].x - ends[0].x, height: Math.abs(ends[1].y - ends[0].y) },
            along: span.from,
            fields: () => plot.fields.ofRow(layer, row),
          });
          canvas.draw({ type: "group", datum, children: [...wick(high, Math.max(open, close)), ...wick(Math.min(open, close), low), body.node] });
        }
      },
    };
  },
};

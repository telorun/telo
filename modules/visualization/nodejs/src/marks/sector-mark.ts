import { added, scaleMismatch } from "../chart-failure.js";
import { placeOf, rowsIn, type Layer, type MarkKind, type PlannedLayer, type PlotPlan } from "../plot-layer.js";
import { around, sectorPath } from "../scene-geometry.js";

const TURN = 2 * Math.PI;

/** Slices of a circle in the order of the rows, clockwise from the top, each as wide as its share. */
export const sectorMark: MarkKind = {
  positions: {},
  others: ["angle", "color"],
  plan(layer: Layer, plot: PlotPlan): PlannedLayer {
    const angle = layer.channels.get("angle")!;
    const amounts = new Map<number, number>();
    for (const row of layer.rows) {
      const value = angle.at(row);
      if (value === null || value === undefined) continue;
      const amount = typeof value === "bigint" ? Number(value) : value;
      if (typeof amount !== "number" || !Number.isFinite(amount) || amount < 0) throw scaleMismatch("angle", value, "angular");
      amounts.set(row, amount);
    }
    const totals = new Map<string, number>();
    for (const [row, amount] of amounts) totals.set(layer.seriesOf(row), added(totals.get(layer.seriesOf(row)) ?? 0, amount, "angle", "angular"));

    return {
      legendValues: new Map([...totals].map(([series, total]) => [series, plot.fields.of(layer, angle, total)])),
      draw(space, panel, canvas) {
        const rows = rowsIn(layer, panel, [...amounts.keys()]);
        const whole = rows.reduce((sum, row) => added(sum, amounts.get(row)!, "angle", "angular"), 0);
        const { x, y, width, height } = space.area;
        const { center, inner, outer } = space.round ?? {
          center: { x: x + width / 2, y: y + height / 2 },
          inner: 0,
          outer: Math.min(width, height) / 2,
        };
        let passed = 0;
        for (const row of rows) {
          const amount = amounts.get(row)!;
          if (amount === 0) continue;
          const from = (passed / whole) * TURN;
          passed += amount;
          const to = (passed / whole) * TURN;
          const share = amount / whole;
          const datum = canvas.datum({
            ...placeOf(layer, panel, row),
            anchor: around(center, (from + to) / 2, (inner + outer) / 2),
            hit: { type: "sector", center, inner, outer, from, to },
            along: from,
            fields: () => plot.fields.ofRow(layer, row, { share: { channel: "angle", value: share } }),
          });
          canvas.draw({ type: "path", d: sectorPath(center, inner, outer, from, to), fill: layer.colorOf(row), datum });
        }
      },
    };
  },
};

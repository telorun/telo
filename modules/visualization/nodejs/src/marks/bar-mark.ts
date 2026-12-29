import { BarSlots, lanesOf } from "../bar-slots.js";
import { coordinateOf, groupAxis, placeOf, rowsIn, type Layer, type MarkKind, type PlannedLayer, type PlotPlan } from "../plot-layer.js";
import type { ContinuousAxis } from "../position-axis.js";
import { stackMode, stackRows, type Stacked } from "../stacking.js";

/** Bars grow from the category or the time, and from `x` between two numbers. */
export const barMark: MarkKind = {
  positions: { x: "x", y: "y" },
  others: ["color"],
  plan(layer: Layer, plot: PlotPlan): PlannedLayer {
    const along = groupAxis(plot.axes);
    const measured = along === "x" ? "y" : "x";
    const [group, measure] = [plot.axes[along]!, plot.axes[measured]!];
    const own = layer.overlay === null;
    const coordinates = new Map<number, number>();
    const amounts = new Map<number, number>();
    for (const row of layer.rows) {
      const at = coordinateOf(layer, plot, along, along, row);
      const amount = coordinateOf(layer, plot, measured, measured, row);
      if (at === undefined || amount === undefined) continue;
      coordinates.set(row, at);
      amounts.set(row, amount);
    }
    const slots = new BarSlots(group, coordinates, own);
    const mode = measure.categorical ? "none" : stackMode(layer);
    const stacks = mode === "none" ? undefined : stackRows(layer, plot, measured, coordinates, amounts, mode);
    const lanes = mode === "none" ? lanesOf(layer, plot, coordinates) : undefined;
    if (own && !measure.categorical) {
      measure.standOn();
      for (const row of amounts.keys()) measure.include(stacks?.get(row)!.to ?? amounts.get(row)!);
    }
    const shares = mode === "normalize";

    return {
      touches: measured,
      shares,
      draw(space, panel, canvas) {
        const base = (measure as ContinuousAxis).baseline;
        for (const row of rowsIn(layer, panel, [...coordinates.keys()])) {
          const at = coordinates.get(row)!;
          const span = group.categorical && !group.inside(at) ? undefined : slots.span(at, lanes?.of.get(row), lanes?.count);
          if (span === undefined) continue;
          const { from, to, share }: Stacked = stacks?.get(row) ?? { from: base, to: amounts.get(row)!, share: undefined };
          let start: number;
          let end: number;
          if (measure.categorical) {
            [start, end] = [measure.position(0), measure.position(to)];
          } else {
            const [low, high] = measure.domain;
            // A stack starts at zero, which a logarithmic axis has only its lower end for.
            const held = (value: number): number => Math.max(low, Math.min(high, value));
            if (held(from) === held(to) && !measure.inside(to)) continue;
            [start, end] = [measure.position(held(from)), measure.position(held(to))];
          }
          const length = { from: Math.min(start, end), to: Math.max(start, end) };
          const placed = space.block(along === "x" ? span : length, along === "x" ? length : span, { fill: layer.colorOf(row) }, { axis: measured, position: end });
          const datum = canvas.datum({
            ...placeOf(layer, panel, row),
            anchor: placed.anchor,
            hit: placed.hit,
            along: span.from,
            fields: () => plot.fields.ofRow(layer, row, share === undefined ? {} : { share: { channel: measured, value: share } }),
          });
          if (length.to > length.from) canvas.draw({ ...placed.node, datum });
        }
      },
    };
  },
};

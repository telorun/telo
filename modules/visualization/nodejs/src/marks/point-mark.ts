import { holds, placeOf, pointsOf, rowsIn, type Layer, type MarkKind, type PlannedLayer, type PlotPlan } from "../plot-layer.js";
import { dotPath } from "../scene-geometry.js";
import { DOT_RADIUS } from "../size-scale.js";

export const pointMark: MarkKind = {
  positions: { x: "x", y: "y" },
  others: ["color", "size"],
  plan(layer: Layer, plot: PlotPlan): PlannedLayer {
    const points = pointsOf(layer, plot);
    const size = layer.channels.get("size");
    return {
      draw(space, panel, canvas) {
        const { x, y } = plot.axes;
        for (const row of rowsIn(layer, panel, [...points.keys()])) {
          const at = points.get(row)!;
          if (!holds(plot, at)) continue;
          const measured = size?.at(row);
          // Without the value its area stands for, a dot of any size would say something untrue.
          if (size !== undefined && (measured === null || measured === undefined)) continue;
          const radius = size === undefined ? DOT_RADIUS : plot.sizes.radius(measured);
          const along = x!.position(at.x);
          const anchor = space.point(along, y!.position(at.y));
          const datum = canvas.datum({
            ...placeOf(layer, panel, row),
            anchor,
            hit: { type: "dot", x: anchor.x, y: anchor.y, radius: Math.max(radius, DOT_RADIUS) },
            along,
            fields: () => plot.fields.ofRow(layer, row),
          });
          canvas.draw({ type: "path", d: dotPath(anchor.x, anchor.y, radius), fill: layer.colorOf(row), opacity: 0.8, datum });
        }
      },
    };
  },
};

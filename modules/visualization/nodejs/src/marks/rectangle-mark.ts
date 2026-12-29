import { BarSlots } from "../bar-slots.js";
import { cellKey, coordinateOf, placeOf, rowsIn, type Layer, type MarkKind, type PlannedLayer, type PlotPlan } from "../plot-layer.js";

/** A cell where a strip of one axis meets a strip of the other. */
export const rectangleMark: MarkKind = {
  positions: { x: "x", y: "y" },
  others: ["color"],
  tiles: true,
  plan(layer: Layer, plot: PlotPlan): PlannedLayer {
    const xs = new Map<number, number>();
    const ys = new Map<number, number>();
    const color = layer.channels.get("color");
    for (const row of layer.rows) {
      const x = coordinateOf(layer, plot, "x", "x", row);
      const y = coordinateOf(layer, plot, "y", "y", row);
      if (x === undefined || y === undefined) continue;
      xs.set(row, x);
      ys.set(row, y);
    }
    const own = layer.overlay === null;
    const across = new BarSlots(plot.axes.x!, xs, own);
    const down = new BarSlots(plot.axes.y!, ys, own);
    return {
      draw(space, panel, canvas) {
        const { x, y } = plot.axes;
        for (const row of rowsIn(layer, panel, [...xs.keys()])) {
          const at = { x: xs.get(row)!, y: ys.get(row)! };
          if ((x!.categorical && !x!.inside(at.x)) || (y!.categorical && !y!.inside(at.y))) continue;
          const value = color?.at(row);
          // A cell without a value is left empty, not drawn as if it had one.
          if (color !== undefined && (value === null || value === undefined)) continue;
          const [width, height] = [across.span(at.x), down.span(at.y)];
          if (width === undefined || height === undefined) continue;
          const placed = space.block(width, height, { fill: layer.colorOf(row) }, { axis: "x", position: (width.from + width.to) / 2 });
          const datum = canvas.datum({
            ...placeOf(layer, panel, row),
            anchor: space.point((width.from + width.to) / 2, (height.from + height.to) / 2),
            hit: placed.hit,
            along: width.from,
            fields: () => plot.fields.ofRow(layer, row),
          });
          plot.cells.set(cellKey(panel, at), layer.colorOf(row));
          canvas.draw({ ...placed.node, datum });
        }
      },
    };
  },
};

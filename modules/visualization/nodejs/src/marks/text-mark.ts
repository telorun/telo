import { inkOn } from "../color-scale.js";
import { cellKey, holds, placeOf, pointsOf, rowsIn, type Layer, type MarkKind, type PlannedLayer, type PlotPlan } from "../plot-layer.js";

const GAP = 6;

/** A value written where its row stands: in the middle of a cell, else clear of what is drawn there. */
export const textMark: MarkKind = {
  positions: { x: "x", y: "y" },
  others: ["text", "color"],
  inked: true,
  plan(layer: Layer, plot: PlotPlan): PlannedLayer {
    const points = pointsOf(layer, plot);
    const text = layer.channels.get("text")!;
    const alone = plot.alone(layer);
    return {
      draw(space, panel, canvas) {
        const { x, y } = plot.axes;
        const half = plot.theme.fontSize * 0.35;
        for (const row of rowsIn(layer, panel, [...points.keys()])) {
          const at = points.get(row)!;
          const written = plot.fields.of(layer, text, text.at(row));
          if (written === "" || !holds(plot, at)) continue;
          const along = (x!.categorical ? undefined : x!.standing?.middle(at.x)) ?? x!.position(at.x);
          const down = (y!.categorical ? undefined : y!.standing?.middle(at.y)) ?? y!.position(at.y);
          const anchor = space.point(along, down);
          const beside = y!.categorical && !x!.categorical;
          const inside = x!.categorical === y!.categorical && x!.categorical;
          const cell = plot.cells.get(cellKey(panel, at));
          const datum = alone
            ? canvas.datum({
                ...placeOf(layer, panel, row),
                anchor,
                hit: { type: "dot", x: anchor.x, y: anchor.y, radius: plot.theme.fontSize },
                along,
                fields: () => plot.fields.ofRow(layer, row),
              })
            : undefined;
          canvas.draw({
            type: "text",
            text: written,
            x: anchor.x + (beside ? GAP : 0),
            y: beside || inside ? anchor.y + half : anchor.y - GAP,
            anchor: beside ? "start" : "middle",
            fill: layer.channels.has("color") ? layer.colorOf(row) : ((cell === undefined ? undefined : inkOn(cell)) ?? layer.color),
            ...(datum === undefined ? {} : { datum }),
          });
        }
      },
    };
  },
};

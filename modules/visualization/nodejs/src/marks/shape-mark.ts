import { ChartFailure, COORDINATES_MISMATCH } from "../chart-failure.js";
import { missing } from "../figure-reader.js";
import { placeOf, rowsIn, type Layer, type MarkKind, type PlannedLayer, type PlotPlan } from "../plot-layer.js";

const BORDER = 0.5;

/** Every outline of a map, painted by the row whose key names it; one no row names is left pale. */
export const shapeMark: MarkKind = {
  positions: {},
  others: ["key", "color"],
  exact: true,
  plan(layer: Layer, plot: PlotPlan): PlannedLayer {
    const outlines = plot.shapesOf?.(layer.mark);
    if (outlines === undefined) throw new TypeError("a shape mark draws outlines its renderer supplies, and none were");
    if (layer.overlay === null) plot.outlines.push(outlines);
    const key = layer.channels.get("key")!;
    return {
      draw(space, panel, canvas) {
        if (space.outline === undefined) throw new ChartFailure("A shape mark is drawn in geographic coordinates, and the plot has others.", COORDINATES_MISMATCH, {});
        const { theme } = plot;
        const border = { stroke: theme.axis, strokeWidth: BORDER } as const;
        const borders: string[] = [];
        const rows = new Map<string, number[]>();
        for (const row of rowsIn(layer, panel)) {
          const at = key.at(row);
          if (missing(at)) continue;
          const id = String(at);
          if (!outlines.has(id)) continue;
          const held = rows.get(id);
          if (held === undefined) rows.set(id, [row]);
          else held.push(row);
        }
        for (const outline of outlines.values()) {
          const drawn = space.outline(outline);
          if (drawn.d === "") continue;
          const named = rows.get(outline.key) ?? [];
          if (named.length === 0 && layer.overlay !== null) continue;
          // Without a border of its own, a hair of its paint covers the seam between two parts.
          const paint = (fill: string) => ({ type: "path", d: drawn.d, fill, ...(drawn.border === undefined ? border : { stroke: fill, strokeWidth: BORDER }) }) as const;
          if (named.length === 0) canvas.draw(paint(theme.grid));
          for (const row of named) {
            const datum = canvas.datum({ ...placeOf(layer, panel, row), anchor: drawn.anchor, hit: drawn.hit, along: row, fields: () => plot.fields.ofRow(layer, row) });
            canvas.draw({ ...paint(layer.colorOf(row)), datum });
          }
          if (drawn.border !== undefined) borders.push(drawn.border);
        }
        if (borders.length > 0) canvas.draw({ type: "path", d: borders.join(""), ...border });
      },
    };
  },
};

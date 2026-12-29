import { holds, placeOf, pointsOf, rowsIn, type Layer, type MarkKind, type PlannedLayer, type PlotPlan } from "../plot-layer.js";
import type { SceneNode } from "../scene-contract.js";
import { dotPath, type Point } from "../scene-geometry.js";

const WIDTH = 2;

/** A line per series through its rows in the order of `x`; a row without a `y` leaves a gap. */
export const lineMark: MarkKind = {
  positions: { x: "x", y: "y" },
  others: ["color"],
  continuous: true,
  plan(layer: Layer, plot: PlotPlan): PlannedLayer {
    const points = pointsOf(layer, plot);
    return {
      draw(space, panel, canvas) {
        const { x, y } = plot.axes;
        const nodes: SceneNode[] = [];
        const dots: SceneNode[] = [];
        let outside = false;
        for (const rows of seriesIn(layer, plot, panel)) {
          const color = layer.colorOf(rows[0]!);
          let d = "";
          let run: Point[] = [];
          const end = (): void => {
            // One point between two gaps has no line to be seen by.
            if (run.length === 1) {
              const at = space.point(run[0]!.x, run[0]!.y);
              dots.push({ type: "path", d: dotPath(at.x, at.y, WIDTH), fill: color });
            } else if (run.length > 1) d += space.line(run);
            run = [];
          };
          for (const row of rows) {
            const at = points.get(row);
            if (at === undefined) {
              end();
              continue;
            }
            const inside = holds(plot, at);
            outside ||= !inside;
            // Around a circle a position past the edge would come back in.
            if (!inside && space.round) {
              end();
              continue;
            }
            const position = { x: x!.position(at.x), y: y!.position(at.y) };
            run.push(position);
            if (inside) {
              canvas.datum({
                ...placeOf(layer, panel, row),
                anchor: space.point(position.x, position.y),
                hit: undefined,
                along: position.x,
                fields: () => plot.fields.ofRow(layer, row),
              });
            }
          }
          end();
          if (d !== "") nodes.push({ type: "path", d, stroke: color, strokeWidth: WIDTH });
        }
        const drawn = nodes.concat(dots);
        if (drawn.length > 0 && outside && !space.round) canvas.draw({ type: "group", clip: space.area, children: drawn });
        else for (const node of drawn) canvas.draw(node);
      },
    };
  },
};

/** The rows of each series of a panel, in the order of the horizontal axis. A row without a place on it is left out. */
export function seriesIn(layer: Layer, plot: PlotPlan, panel: number): readonly (readonly number[])[] {
  const axis = plot.axes.x!;
  const channel = layer.channels.get("x")!;
  const series = new Map<string, { row: number; at: number }[]>();
  for (const row of rowsIn(layer, panel)) {
    const at = axis.coordinate("x", channel.at(row));
    if (at === undefined) continue;
    const key = layer.seriesOf(row);
    const held = series.get(key);
    if (held) held.push({ row, at });
    else series.set(key, [{ row, at }]);
  }
  return [...series.values()].map((rows) => rows.sort((a, b) => a.at - b.at || a.row - b.row).map(({ row }) => row));
}

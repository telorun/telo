import { asJson } from "../chart-expressions.js";
import { ChartFailure, scaleMismatch } from "../chart-failure.js";
import type { ColumnValue, Declared } from "../chart-input.js";
import { drawnBy, placeDrawing } from "../drawing-answer.js";
import { coordinateOf, placeOf, rowsIn, widen, type Layer, type MarkKind, type PlannedLayer, type PlotPlan } from "../plot-layer.js";
import type { DrawingScale, DrawMark, DrawnRow } from "../scene-contract.js";

const AXES = ["x", "y"] as const;

/** A layer drawn by a function a library ships: it is handed the rows and the scales, and what it answers is held to the scene's closed set. */
export const customMark: MarkKind = {
  positions: { x: "x", y: "y" },
  others: [],
  channelsOf: (mark: Declared) => mark.channels as Readonly<Record<string, ColumnValue>>,
  plan(layer: Layer, plot: PlotPlan): PlannedLayer {
    const drawing = plot.drawingOf?.(layer.mark) as DrawMark | undefined;
    if (typeof drawing !== "function") throw new TypeError("a custom mark is drawn by a function its renderer supplies, and none was");
    const standing = AXES.filter((name) => layer.channels.has(name));
    const drawn = layer.rows.filter((row) => {
      const at = standing.map((name) => coordinateOf(layer, plot, name, name, row));
      if (at.includes(undefined)) return false;
      if (layer.overlay === null) standing.forEach((name, index) => widen(plot.axes[name], at[index]!));
      return true;
    });

    const scaleOf = (name: "x" | "y"): DrawingScale => {
      const axis = plot.axes[name];
      const place = (value: unknown): number => {
        if (axis === undefined) throw new ChartFailure(`The drawing function reads the scale of \`${name}\`, and the chart has no such axis.`, undefined, { channel: name });
        const at = axis.coordinate(name, value);
        if (at === undefined) throw scaleMismatch(name, value, axis.kind);
        return axis.position(at);
      };
      return Object.assign(place, { bandwidth: axis?.bandwidth ?? 0 });
    };

    return {
      draw(space, panel, canvas) {
        const rows = rowsIn(layer, panel, drawn);
        const { area, round } = space;
        const values = rows.map((row): DrawnRow => Object.fromEntries([...layer.channels].map(([name, channel]) => [name, asJson(channel.at(row))])));
        const answer = drawnBy(drawing, {
          rows: values,
          scales: {
            x: scaleOf("x"),
            y: scaleOf("y"),
            color: (value) => (value === null || value === undefined ? layer.color : plot.colors.color(value)),
            size: (value) => plot.sizes.radius(value),
          },
          props: (layer.mark.props ?? {}) as Readonly<Record<string, unknown>>,
          width: area.width,
          height: area.height,
          theme: plot.theme,
          color: layer.color,
          center: round ? { x: round.center.x - area.x, y: round.center.y - area.y } : null,
          write: (name, value) => {
            const channel = layer.channels.get(name);
            if (channel === undefined) throw new ChartFailure(`The drawing function writes a value of \`${name}\`, and the mark has no such channel.`, undefined, { channel: name });
            return plot.fields.of(layer, channel, value);
          },
        }, `the custom mark at \`${layer.overlay === null ? `marks/${layer.index}` : `overlays/${layer.overlay}`}\``);
        placeDrawing(canvas, answer, rows.length, { color: layer.color, text: plot.theme.text }, area, (index, hit) => {
          const row = rows[index]!;
          const [x, y] = AXES.map((name) => (standing.includes(name) ? plot.axes[name]!.position(coordinateOf(layer, plot, name, name, row)!) : undefined));
          return {
            ...placeOf(layer, panel, row),
            anchor: x !== undefined && y !== undefined ? space.point(x, y) : { x: hit.x + hit.width / 2, y: hit.y + hit.height / 2 },
            along: x ?? hit.x - area.x,
            fields: () => plot.fields.ofRow(layer, row),
          };
        });
      },
    };
  },
};

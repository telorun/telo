import type { SceneText } from "../scene-contract.js";
import { ruleKey, type RuleLabel } from "../rule-labels.js";
import { coordinateOf, placeOf, rowsIn, widen, type Layer, type MarkKind, type PlannedLayer, type PlotPlan } from "../plot-layer.js";

const WIDTH = 1.5;
const GAP = 4;

/** A line across the panel at `x`, at `y`, or one at each. */
export const ruleMark: MarkKind = {
  positions: { x: "x", y: "y" },
  others: ["color"],
  inked: true,
  plan(layer: Layer, plot: PlotPlan): PlannedLayer {
    const drawn = new Map<number, { x: number | undefined; y: number | undefined }>();
    for (const row of layer.rows) {
      const x = coordinateOf(layer, plot, "x", "x", row);
      const y = coordinateOf(layer, plot, "y", "y", row);
      if (x === undefined && y === undefined) continue;
      drawn.set(row, { x, y });
      if (layer.overlay === null) {
        if (x !== undefined) widen(plot.axes.x, x);
        if (y !== undefined) widen(plot.axes.y, y);
      }
      plot.texts.ask(plot.fields.label(layer, row));
    }
    const placeOn = (row: number, name: "x" | "y"): number | undefined => {
      const at = drawn.get(row)![name];
      return at !== undefined && plot.axes[name]!.inside(at) ? at : undefined;
    };
    return {
      ruleLabels: (panel) =>
        rowsIn(layer, panel, [...drawn.keys()]).flatMap((row): RuleLabel[] => {
          const text = plot.fields.label(layer, row);
          const axis = placeOn(row, "x") !== undefined ? "x" : "y";
          const coordinate = placeOn(row, axis);
          return text === "" || coordinate === undefined ? [] : [{ key: ruleKey(layer.index, row), axis, coordinate, text }];
        }),
      draw(space, panel, canvas) {
        const { fontSize } = plot.theme;
        const line = fontSize * 1.25;
        const written = plot.labelled.get(panel) ?? [];
        plot.labelled.set(panel, written);
        /** Writes a label, unless it would cover one already written. */
        const write = (label: Omit<SceneText, "type">, width: number): void => {
          const left = label.x - (label.anchor === "end" ? width : label.anchor === "middle" ? width / 2 : 0);
          const box = { x: left, y: label.y - fontSize * 0.8, width, height: fontSize };
          if (written.some((other) => box.x < other.x + other.width && other.x < box.x + box.width && box.y < other.y + other.height && other.y < box.y + box.height)) return;
          written.push(box);
          canvas.draw({ type: "text", ...label });
        };
        /** Where the last label of each line of labels ends. */
        const taken: number[] = [];
        const placed = rowsIn(layer, panel, [...drawn.keys()])
          .flatMap((row) =>
            (["x", "y"] as const).flatMap((name) => {
              const at = placeOn(row, name);
              return at === undefined ? [] : [{ row, name, position: plot.axes[name]!.position(at) }];
            }),
          )
          .sort((a, b) => a.position - b.position);
        for (const { row, name, position } of placed) {
          const label = plot.fields.label(layer, row);
          const { d, from, to, hit } = space.across(name, position);
          const color = layer.colorOf(row);
          const datum = canvas.datum({
            ...placeOf(layer, panel, row),
            anchor: { x: (from.x + to.x) / 2, y: (from.y + to.y) / 2 },
            hit,
            along: position,
            fields: () => {
              const said = plot.fields.ofRow(layer, row, { except: [name === "x" ? "y" : "x"] });
              return label === "" ? said : [{ title: "", text: label }, ...said];
            },
          });
          const outside = space.labels?.get(ruleKey(layer.index, row));
          const own = outside?.axis === name ? outside : undefined;
          canvas.draw({ type: "path", d: own?.rule ?? d, stroke: color, strokeWidth: WIDTH, datum });
          if (own !== undefined) canvas.draw({ type: "text", text: own.text, x: own.x, y: own.y, anchor: own.anchor, fill: color });
          if (label === "" || space.labels !== undefined) continue;
          const { area } = space;
          const width = plot.texts.width(label);
          if (name === "y" || space.round) {
            // Over the end of the line, or under it where the panel has no room above.
            const above = to.y - GAP - plot.theme.fontSize >= area.y;
            write({ text: label, x: to.x, y: above ? to.y - GAP : to.y + GAP + plot.theme.fontSize * 0.8, anchor: space.round ? "middle" : "end", fill: color }, width);
            continue;
          }
          const right = to.x + GAP + width <= area.x + area.width;
          const [start, end] = right ? [to.x + GAP, to.x + GAP + width] : [to.x - GAP - width, to.x - GAP];
          let shelf = taken.findIndex((last) => last + GAP <= start);
          if (shelf === -1) shelf = taken.length;
          taken[shelf] = end;
          write({ text: label, x: right ? start : end, y: Math.min(area.y + area.height, area.y + plot.theme.fontSize + shelf * line), anchor: right ? "start" : "end", fill: color }, width);
        }
      },
    };
  },
};

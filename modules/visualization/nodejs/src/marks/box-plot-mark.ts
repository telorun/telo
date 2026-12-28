import { quantileSorted } from "d3-array";
import { BarSlots, lanesOf } from "../bar-slots.js";
import { coordinateOf, groupAxis, placeOf, widen, type Layer, type MarkKind, type PlannedLayer, type PlotPlan } from "../plot-layer.js";
import type { SceneNode } from "../scene-contract.js";
import { dotPath, segmentPath } from "../scene-geometry.js";

const OUTLIER_RADIUS = 2.5;

interface Box {
  readonly coordinate: number;
  readonly lane: number;
  readonly panel: number | undefined;
  readonly rows: readonly number[];
  /** Lowest and highest value within one and a half times the box's length of it, and the quartiles between. */
  readonly figures: readonly [low: number, lower: number, median: number, upper: number, high: number];
  readonly outliers: readonly number[];
}

/** The middle half of a group's values as a box, whiskers to the usual extremes and every value past them as a dot. */
export const boxPlotMark: MarkKind = {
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
      if (own) widen(measure, amount);
    }
    const slots = new BarSlots(group, coordinates, own);
    const lanes = lanesOf(layer, plot, coordinates, false);
    const members = new Map<string, number[]>();
    for (const [row, coordinate] of coordinates) {
      const key = `${layer.panelOf(row) ?? ""} ${coordinate} ${lanes.of.get(row)}`;
      const held = members.get(key);
      if (held) held.push(row);
      else members.set(key, [row]);
    }
    const boxes = [...members.values()].map((rows): Box => {
      const sorted = [...rows].sort((a, b) => amounts.get(a)! - amounts.get(b)!);
      const values = sorted.map((row) => amounts.get(row)!);
      const [lower, median, upper] = [0.25, 0.5, 0.75].map((share) => quantileSorted(values, share)!) as [number, number, number];
      const reach = 1.5 * (upper - lower);
      const kept = values.filter((value) => value >= lower - reach && value <= upper + reach);
      return {
        coordinate: coordinates.get(rows[0]!)!,
        lane: lanes.of.get(rows[0]!)!,
        panel: layer.panelOf(rows[0]!),
        rows,
        figures: [kept[0]!, lower, median, upper, kept.at(-1)!],
        outliers: sorted.filter((row) => amounts.get(row)! < lower - reach || amounts.get(row)! > upper + reach),
      };
    });
    const channel = layer.channels.get(measured)!;

    return {
      draw(space, panel, canvas) {
        const at = (across: number, amount: number) => {
          const value = measure.position(amount);
          return along === "x" ? space.point(across, value) : space.point(value, across);
        };
        for (const box of boxes) {
          if (box.panel !== undefined && box.panel !== panel) continue;
          const span = group.categorical && !group.inside(box.coordinate) ? undefined : slots.span(box.coordinate, box.lane, lanes.count);
          if (span === undefined || !box.figures.every((figure) => measure.inside(figure))) continue;
          const row = box.rows[0]!;
          const color = layer.colorOf(row);
          const [low, lower, median, upper, high] = box.figures;
          const middle = (span.from + span.to) / 2;
          const [start, end] = [measure.position(lower), measure.position(upper)].sort((a, b) => a - b) as [number, number];
          const length = { from: start, to: end };
          const placed = space.block(along === "x" ? span : length, along === "x" ? length : span, { fill: color, opacity: 0.35 }, { axis: measured, position: measure.position(median) });
          const stroke = { stroke: color, strokeWidth: 1.5 };
          const cap = (span.to - span.from) / 4;
          const lines: SceneNode[] = [
            [at(middle, low), at(middle, lower)] as const,
            [at(middle, upper), at(middle, high)] as const,
            [at(middle - cap, low), at(middle + cap, low)] as const,
            [at(middle - cap, high), at(middle + cap, high)] as const,
          ]
            // A whisker of no length is the edge of the box.
            .filter(([from, to]) => from.x !== to.x || from.y !== to.y)
            .map(([from, to]) => ({ type: "path", d: segmentPath(from, to), ...stroke }));
          const datum = canvas.datum({
            ...placeOf(layer, panel, row),
            rows: box.rows,
            anchor: at(middle, median),
            hit: placed.hit,
            along: span.from,
            fields: () => [
              ...plot.fields.ofRow(layer, row, { except: [measured] }),
              ...(["highest", "upperQuartile", "median", "lowerQuartile", "lowest"] as const).map((name, index) => ({
                title: plot.words[name],
                text: plot.fields.of(layer, channel, [high, upper, median, lower, low][index]),
              })),
            ],
          });
          canvas.draw({
            type: "group",
            datum,
            children: [...lines, placed.node, { type: "path", d: segmentPath(at(span.from, median), at(span.to, median)), stroke: color, strokeWidth: 2.5 }],
          });
          for (const outlier of box.outliers) {
            if (!measure.inside(amounts.get(outlier)!)) continue;
            const anchor = at(middle, amounts.get(outlier)!);
            const own = canvas.datum({
              ...placeOf(layer, panel, outlier),
              anchor,
              hit: { type: "dot", x: anchor.x, y: anchor.y, radius: 2 * OUTLIER_RADIUS },
              along: span.from,
              fields: () => plot.fields.ofRow(layer, outlier),
            });
            canvas.draw({ type: "path", d: dotPath(anchor.x, anchor.y, OUTLIER_RADIUS), stroke: color, strokeWidth: 1.5, datum: own });
          }
        }
      },
    };
  },
};

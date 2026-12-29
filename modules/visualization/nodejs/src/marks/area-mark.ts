import { added } from "../chart-failure.js";
import { coordinateOf, holds, placeOf, widen, type Layer, type MarkKind, type PlannedLayer, type PlotPlan } from "../plot-layer.js";
import type { SceneNode } from "../scene-contract.js";
import { dotPath, type Point } from "../scene-geometry.js";
import { shareEnd, stackMode } from "../stacking.js";
import { seriesIn } from "./line-mark.js";

/** One place along an area: both its edges, and the row it is drawn from where there is one. */
interface Edge {
  readonly x: number;
  readonly low: number;
  readonly high: number;
  readonly row: number | undefined;
  readonly share?: number;
}

const EDGE_WIDTH = 2;

/** The area between a line and zero, the area it is stacked on, or a second line. */
export const areaMark: MarkKind = {
  positions: { x: "x", y: "y", y2: "y" },
  others: ["color"],
  continuous: true,
  places(layer, { y }) {
    if (layer.channels.has("y2") || y === undefined || y.categorical || stackMode(layer) === "none") return layer.rows.length;
    const x = layer.channels.get("x")!;
    const panels = new Map<number | undefined, { readonly series: Set<string>; readonly along: Set<string> }>();
    for (const row of layer.rows) {
      const at = x.at(row);
      if (at === null || at === undefined) continue;
      let panel = panels.get(layer.panelOf(row));
      if (panel === undefined) panels.set(layer.panelOf(row), (panel = { series: new Set(), along: new Set() }));
      panel.series.add(layer.seriesOf(row));
      panel.along.add(String(at));
    }
    return [...panels.values()].reduce((sum, { series, along }) => sum + series.size * along.size, 0);
  },
  plan(layer: Layer, plot: PlotPlan): PlannedLayer {
    const own = layer.overlay === null;
    const axis = plot.axes.y!;
    const between = layer.channels.has("y2");
    const mode = between || axis.categorical ? "none" : stackMode(layer);
    const highs = new Map<number, number>();
    const lows = new Map<number, number>();
    for (const row of layer.rows) {
      const x = coordinateOf(layer, plot, "x", "x", row);
      const high = coordinateOf(layer, plot, "y", "y", row);
      const low = between ? coordinateOf(layer, plot, "y", "y2", row) : undefined;
      if (x === undefined || high === undefined || (between && low === undefined)) continue;
      highs.set(row, high);
      if (low !== undefined) lows.set(row, low);
      if (own) widen(plot.axes.x, x);
      if (own && mode === "none") {
        widen(axis, high);
        if (low !== undefined) widen(axis, low);
      }
    }
    if (own && !between && !axis.categorical) axis.standOn();

    /** A stack starts at zero, which a logarithmic axis has only its lower end for. */
    const placed = (end: number): boolean => axis.kind !== "logarithmic" || end > 0;
    const panels = new Map<number, readonly (readonly Edge[])[]>();
    const xOf = (row: number): number => coordinateOf(layer, plot, "x", "x", row)!;
    const edgesIn = (panel: number): readonly (readonly Edge[])[] => {
      let edges = panels.get(panel);
      if (edges === undefined) {
        const series = seriesIn(layer, plot, panel);
        if (mode !== "none") edges = stackedEdges(orderedSeries(layer, plot, series), highs, xOf, mode === "normalize");
        else {
          const base = axis.categorical ? 0 : axis.baseline;
          edges = series.flatMap((rows) => runs(rows, (row) => highs.has(row)).map((run) =>
            run.map((row) => ({ x: xOf(row), low: lows.get(row) ?? base, high: highs.get(row)!, row })),
          ));
        }
        panels.set(panel, edges);
      }
      return edges;
    };
    if (own && mode !== "none") {
      for (const panel of new Set(layer.rows.map((row) => layer.panelOf(row) ?? 0))) {
        for (const edge of edgesIn(panel).flat()) for (const end of [edge.low, edge.high]) if (placed(end)) widen(axis, end);
      }
    }

    return {
      ...(between ? {} : { touches: "y" as const }),
      shares: mode === "normalize",
      draw(space, panel, canvas) {
        const { x, y } = plot.axes;
        const nodes: SceneNode[] = [];
        let outside = false;
        // Around a circle an edge past the axis is held at it, since it would come back in.
        const at = (edge: Point): Point => {
          const coordinate = y!.categorical || placed(edge.y) ? edge : { x: edge.x, y: y!.domain[0] };
          const inside = holds(plot, coordinate);
          outside ||= !inside;
          const held = space.round && !y!.categorical ? Math.max(y!.domain[0], Math.min(y!.domain[1], coordinate.y)) : coordinate.y;
          return { x: x!.position(coordinate.x), y: y!.position(held) };
        };
        for (const edges of edgesIn(panel)) {
          const drawn = space.round ? edges.filter((edge) => x!.inside(edge.x)) : edges;
          const first = drawn.find((edge) => edge.row !== undefined);
          if (first === undefined) continue;
          const color = layer.colorOf(first.row!);
          const top = drawn.map((edge) => at({ x: edge.x, y: edge.high }));
          const bottom = drawn.map((edge) => at({ x: edge.x, y: edge.low }));
          if (drawn.length === 1) {
            // One place alone has no width to be seen by.
            const dot = space.point(top[0]!.x, top[0]!.y);
            nodes.push({ type: "path", d: space.line([bottom[0]!, top[0]!]), stroke: color, strokeWidth: EDGE_WIDTH });
            nodes.push({ type: "path", d: dotPath(dot.x, dot.y, EDGE_WIDTH), fill: color });
          } else nodes.push({ type: "path", d: space.between(top, bottom), fill: color, opacity: mode === "none" ? 0.3 : 0.85 });
          if (drawn.length > 1 && mode === "none" && !between) nodes.push({ type: "path", d: space.line(top), stroke: color, strokeWidth: EDGE_WIDTH });
          drawn.forEach((edge, index) => {
            const { row, share } = edge;
            if (row === undefined || !holds(plot, { x: edge.x, y: edge.high })) return;
            canvas.datum({
              ...placeOf(layer, panel, row),
              anchor: space.point(top[index]!.x, top[index]!.y),
              hit: undefined,
              along: top[index]!.x,
              fields: () => plot.fields.ofRow(layer, row, share === undefined ? {} : { share: { channel: "y", value: share } }),
            });
          });
        }
        if (nodes.length > 0 && outside && !space.round) canvas.draw({ type: "group", clip: space.area, children: nodes });
        else for (const node of nodes) canvas.draw(node);
      },
    };
  },
};

/** The stretches of rows that hold a value. */
function runs(rows: readonly number[], holdsValue: (row: number) => boolean): number[][] {
  const found: number[][] = [];
  let run: number[] = [];
  for (const row of rows) {
    if (holdsValue(row)) run.push(row);
    else if (run.length > 0) {
      found.push(run);
      run = [];
    }
  }
  if (run.length > 0) found.push(run);
  return found;
}

function orderedSeries(layer: Layer, plot: PlotPlan, series: readonly (readonly number[])[]): readonly (readonly number[])[] {
  const color = layer.channels.get("color");
  if (color === undefined) return series;
  return [...series].sort((a, b) => plot.colors.order(color.at(a[0]!)) - plot.colors.order(color.at(b[0]!)));
}

/** Every series over every place any of them has, a missing or empty one as nothing, so the ones above stay whole. */
function stackedEdges(
  series: readonly (readonly number[])[],
  amounts: ReadonlyMap<number, number>,
  xOf: (row: number) => number,
  shares: boolean,
): readonly (readonly Edge[])[] {
  const wholes = new Map<number, number>();
  for (const row of series.flat()) {
    const x = xOf(row);
    wholes.set(x, added(wholes.get(x) ?? 0, Math.abs(amounts.get(row) ?? 0), "y", "linear"));
  }
  const places = [...wholes.keys()].sort((a, b) => a - b);
  const reached = new Map(places.map((x) => [x, { up: 0, down: 0 }]));
  return series.map((rows) => {
    const here = new Map<number, { amount: number; row: number | undefined }>();
    for (const row of rows) {
      const x = xOf(row);
      const amount = amounts.get(row);
      const held = here.get(x);
      here.set(x, { amount: (held?.amount ?? 0) + (amount ?? 0), row: amount === undefined ? held?.row : row });
    }
    return places.map((x) => {
      const { amount = 0, row } = here.get(x) ?? {};
      const whole = wholes.get(x)!;
      const part = shares ? (whole === 0 ? 0 : amount / whole) : amount;
      const ends = reached.get(x)!;
      const side = part < 0 ? "down" : "up";
      const from = ends[side];
      ends[side] = shares ? shareEnd(from + part) : from + part;
      return { x, low: from, high: ends[side], row, ...(shares ? { share: part } : {}) };
    });
  });
}

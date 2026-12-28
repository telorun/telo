/** Around a centre: `x` goes round clockwise from the top, `y` outwards. */

import { baselineDrop, headingRoom, lineHeight, panelGrid, type ChartFrame } from "./chart-frame.js";
import type { Declared } from "./chart-input.js";
import type { ArrangedPlot, CoordinateSystem, PanelSpace, PlacedShape } from "./plot-space.js";
import { CategoryAxis, type ContinuousAxis, type Span } from "./position-axis.js";
import type { SceneNode, ScenePaint } from "./scene-contract.js";
import { around, dotPath, linePath, polarOf, rounded, sectorPath, segmentPath, type HitArea, type Point, type Rectangle } from "./scene-geometry.js";

const TURN = 2 * Math.PI;
const GAP = 6;
const REACH = 4;
const TICK = 4;
/** The most of a panel's width the names around it take at each side. */
const WIDEST_NAME = 0.25;

class PolarPanel implements PanelSpace {
  constructor(
    readonly area: Rectangle,
    readonly round: { readonly center: Point; readonly inner: number; readonly outer: number },
    /** A line over categories goes round to where it began. */
    private readonly closed: boolean,
  ) {}

  point(x: number, y: number): Point {
    return around(this.round.center, x, y);
  }

  block(x: Span, y: Span, paint: ScenePaint, value: { readonly axis: "x" | "y"; readonly position: number }): PlacedShape {
    const { center } = this.round;
    const from = ((x.from % TURN) + TURN) % TURN;
    const hit: HitArea = { type: "sector", center, inner: y.from, outer: y.to, from, to: from + x.to - x.from };
    const anchor = value.axis === "x" ? this.point(value.position, (y.from + y.to) / 2) : this.point((x.from + x.to) / 2, value.position);
    return { node: { type: "path", d: sectorPath(center, y.from, y.to, x.from, x.to), ...paint }, hit, anchor };
  }

  line(points: readonly Point[]): string {
    return linePath(points.map(({ x, y }) => this.point(x, y)), this.closed && points.length > 2);
  }

  between(top: readonly Point[], bottom: readonly Point[]): string {
    const inner = [...bottom].reverse();
    if (!this.closed) return linePath([...top, ...inner].map(({ x, y }) => this.point(x, y)), true);
    // The other way round, so what is inside the inner line is left out.
    return this.line(top) + (inner.some(({ y }) => y > 0) ? this.line(inner) : "");
  }

  across(axis: "x" | "y", position: number): { d: string; from: Point; to: Point; hit: HitArea } {
    const { center, inner, outer } = this.round;
    if (axis === "y") {
      const top = this.point(0, position);
      return { d: dotPath(center.x, center.y, position), from: top, to: top, hit: { type: "sector", center, inner: position - REACH, outer: position + REACH, from: 0, to: TURN } };
    }
    const [from, to] = [this.point(position, inner), this.point(position, outer)];
    const width = REACH / outer;
    return { d: segmentPath(from, to), from, to, hit: { type: "sector", center, inner, outer, from: position - width, to: position + width } };
  }

  positions(x: number, y: number): Point | null {
    const { angle, radius } = polarOf(this.round.center, x, y);
    return radius <= this.round.outer ? { x: angle, y: radius } : null;
  }
}

export function polarCoordinates(declared: Declared): CoordinateSystem {
  const hole = Number(declared.innerRadius ?? 0);
  return {
    tickCounts: (width, height) => ({ x: 8, y: Math.max(2, Math.min(5, Math.round(Math.min(width, height) / 80))) }),

    arrange(frame: ChartFrame): ArrangedPlot {
      const { area, axes, labels, theme, texts } = frame;
      const headings = headingRoom(frame);
      const grid = panelGrid(frame, {
        x: area.x,
        y: area.y + headings.top,
        width: Math.max(0, area.width - headings.right),
        height: Math.max(0, area.height - headings.top),
      });
      const [first] = grid.areas as [Rectangle];
      const longest = Math.min(texts.widest(labels.x), WIDEST_NAME * first.width);
      const [beside, above] = axes.x === undefined || longest === 0 ? [0, 0] : [longest + GAP, lineHeight(theme) + GAP];
      // Amounts are read off beside the circle: on it, what is drawn would cover them.
      const amounts = Math.min(texts.widest(labels.y), WIDEST_NAME * first.width);
      const scale = amounts === 0 ? 0 : amounts + TICK + 2 * GAP;
      const outer = Math.max(0, Math.min((first.width - scale) / 2 - beside, first.height / 2 - above));
      const inner = outer * hole;
      if (axes.x instanceof CategoryAxis) axes.x.circular = true;
      for (const axis of [axes.x, axes.y]) if (axis && !axis.categorical) (axis as ContinuousAxis).widestBar = Number.POSITIVE_INFINITY;
      axes.x?.place(0, TURN);
      axes.y?.place(inner, outer);

      const behind: SceneNode[] = [];
      const front: SceneNode[] = grid.headings.map((heading): SceneNode => ({ type: "group", part: "facet", children: [heading] }));
      const thin = (d: string, stroke: string): SceneNode => ({ type: "path", d, stroke, strokeWidth: 1 });
      const angles = (axes.x?.ticks ?? []).map((tick) => axes.x!.position(tick));
      const radii = (axes.y?.ticks ?? []).map((tick) => axes.y!.position(tick));
      const panels = grid.areas.map((panel) => {
        const center = { x: panel.x + scale + (panel.width - scale) / 2, y: panel.y + panel.height / 2 };
        const lines = [
          ...radii.filter((radius) => radius > 0).map((radius) => thin(dotPath(center.x, center.y, radius), theme.grid)),
          ...angles.map((angle) => thin(segmentPath(around(center, angle, inner), around(center, angle, outer)), theme.grid)),
        ];
        if (lines.length > 0) behind.push({ type: "group", part: "grid", children: lines });
        const names: SceneNode[] = [];
        angles.forEach((angle, index) => {
          // The end of a whole turn is its start.
          if (!axes.x!.categorical && angle >= TURN - 1e-9) return;
          const text = texts.fit(labels.x[index]!, longest);
          const at = around(center, angle, outer + GAP);
          const side = Math.sin(angle);
          const up = Math.cos(angle);
          if (text === "") return;
          names.push({
            type: "text",
            text,
            x: rounded(at.x),
            y: rounded(at.y + baselineDrop(theme) * (1 - up) + (up < 0 ? -up * theme.fontSize * 0.35 : 0)),
            anchor: Math.abs(side) < 0.1 ? "middle" : side > 0 ? "start" : "end",
            fill: theme.mutedText,
          });
        });
        if (names.length > 0) front.push({ type: "group", part: "axis-x", children: names });
        if (scale > 0) {
          const edge = center.x - outer - beside - GAP;
          const figures: SceneNode[] = [thin(segmentPath({ x: edge, y: center.y - inner }, { x: edge, y: center.y - outer }), theme.axis)];
          let written = Number.POSITIVE_INFINITY;
          radii.forEach((radius, index) => {
            const y = center.y - radius;
            figures.push(thin(segmentPath({ x: edge, y }, { x: edge - TICK, y }), theme.axis));
            const text = written - y < lineHeight(theme) ? "" : texts.fit(labels.y[index]!, amounts);
            if (text === "") return;
            written = y;
            figures.push({ type: "text", text, x: rounded(edge - TICK - GAP / 2), y: rounded(y + baselineDrop(theme)), anchor: "end", fill: theme.mutedText });
          });
          front.push({ type: "group", part: "axis-y", children: figures });
        }
        return new PolarPanel(panel, { center, inner, outer }, axes.x?.categorical === true);
      });
      return { panels, behind, front };
    },
  };
}

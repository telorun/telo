/** A horizontal and a vertical axis: gutters as wide as the words beside them, panels sharing what is left. */

import { baselineDrop, headingRoom, lineHeight, PANEL_GAP, panelGrid, type ChartFrame } from "./chart-frame.js";
import type { ArrangedPlot, CoordinateSystem, PanelSpace, PlacedShape } from "./plot-space.js";
import { LABEL_GAP, lanesOf, stackOf, type PlacedLabel } from "./rule-labels.js";
import type { Span } from "./position-axis.js";
import type { SceneNode, ScenePaint } from "./scene-contract.js";
import { linePath, rectangle, rounded, segmentPath, type HitArea, type Point, type Rectangle } from "./scene-geometry.js";

const TICK = 5;
const GAP = 4;
/** A gutter never takes more than this part of the frame, however long the words. */
const WIDEST_GUTTER = 0.4;
/** The part of a panel the labels beside it may take. */
const WIDEST_LABELS = 0.25;
/** Words leaning by an eighth of a turn. */
const LEAN = Math.SQRT1_2;
/** How near a pointer has to come to a line to mean it. */
const REACH = 4;

class CartesianPanel implements PanelSpace {
  readonly round = undefined;

  constructor(
    readonly area: Rectangle,
    readonly labels: ReadonlyMap<string, PlacedLabel>,
  ) {}

  point(x: number, y: number): Point {
    return { x: this.area.x + x, y: this.area.y + y };
  }

  block(x: Span, y: Span, paint: ScenePaint, value: { readonly axis: "x" | "y"; readonly position: number }): PlacedShape {
    const box = { x: this.area.x + x.from, y: this.area.y + y.from, width: x.to - x.from, height: y.to - y.from };
    const anchor = value.axis === "x" ? this.point(value.position, (y.from + y.to) / 2) : this.point((x.from + x.to) / 2, value.position);
    return { node: { ...rectangle(box), ...paint }, hit: { type: "rectangle", ...box }, anchor };
  }

  line(points: readonly Point[]): string {
    return linePath(points.map(({ x, y }) => this.point(x, y)));
  }

  between(top: readonly Point[], bottom: readonly Point[]): string {
    return linePath([...top, ...[...bottom].reverse()].map(({ x, y }) => this.point(x, y)), true);
  }

  across(axis: "x" | "y", position: number): { d: string; from: Point; to: Point; hit: HitArea } {
    const { width, height } = this.area;
    const [from, to] = axis === "x" ? [this.point(position, height), this.point(position, 0)] : [this.point(0, position), this.point(width, position)];
    const hit: HitArea =
      axis === "x"
        ? { type: "rectangle", x: from.x - REACH, y: to.y, width: 2 * REACH, height }
        : { type: "rectangle", x: from.x, y: from.y - REACH, width, height: 2 * REACH };
    return { d: segmentPath(from, to), from, to, hit };
  }

  positions(x: number, y: number): Point | null {
    const at = { x: x - this.area.x, y: y - this.area.y };
    return at.x >= 0 && at.y >= 0 && at.x <= this.area.width && at.y <= this.area.height ? at : null;
  }
}

/** Every how manieth label can be written with none touching the next. */
function stride(positions: readonly number[], sizes: readonly number[], gap: number): number {
  for (let every = 1; every < positions.length; every++) {
    let fits = true;
    for (let at = every; at < positions.length && fits; at += every) {
      const room = Math.abs(positions[at]! - positions[at - every]!);
      fits = (sizes[at]! + sizes[at - every]!) / 2 + gap <= room;
    }
    if (fits) return every;
  }
  return Math.max(1, positions.length);
}

export const cartesianCoordinates: CoordinateSystem = {
  tickCounts: (width, height) => ({
    x: Math.max(2, Math.min(12, Math.round(width / 80))),
    y: Math.max(2, Math.min(10, Math.round(height / 45))),
  }),

  arrange(frame: ChartFrame): ArrangedPlot {
    const { area, axes, labels, titles, theme, texts } = frame;
    const line = lineHeight(theme);
    const headings = headingRoom(frame);
    const [right, top] = [axes.y?.declared?.opposite === true, axes.x?.declared?.opposite === true];

    const longest = Math.min(texts.widest(labels.y), WIDEST_GUTTER * area.width);
    const beside = axes.y === undefined ? 0 : (longest > 0 ? TICK + GAP + longest : 0) + (titles.y === undefined ? 0 : line + GAP);
    // The end of the axis is kept clear of the frame, unless labels stand there.
    const end = theme.fontSize / 2;
    const labelled = (axis: "x" | "y") => frame.ruleLabels.map((labels) => labels.filter((label) => label.axis === axis));
    const [above, aside] = [labelled("x"), labelled("y")];
    const roomFor = (clear: number) => ({ x: area.x + (right ? clear : beside), width: Math.max(0, area.width - beside - headings.right - clear) });
    const widest = texts.widest(aside.flat().map(({ text }) => text));
    const most = WIDEST_LABELS * panelGrid(frame, { ...roomFor(0), y: 0, height: 0 }).areas[0]!.width;
    const gutter = widest === 0 ? 0 : Math.min(widest, most) + LABEL_GAP;
    const room = roomFor(Math.max(0, end - gutter));
    const sides = { left: right ? gutter : 0, right: right ? 0 : gutter };

    const { columns } = frame;
    axes.x?.place(0, panelGrid(frame, { ...room, y: 0, height: 0 }, { ...sides, top: 0, bottom: 0 }).areas[0]!.width);
    // Words over the plot may reach over the ones beside it.
    const limit = (axes.x?.length ?? 0) + sides.right;
    const inLanes = above.map((labels) => {
      const shown = labels.map(({ text }) => texts.fit(text, limit)).map((text, index) => ({ text, width: Math.min(limit, texts.width(labels[index]!.text)) }));
      return lanesOf(labels.map(({ coordinate }, index) => ({ position: axes.x!.position(coordinate), width: shown[index]!.width })), limit, frame.lanes).map((lane, index) => lane && { ...lane, text: shown[index]!.text });
    });
    const band = line * inLanes.flat().reduce((most, label) => (label === undefined ? most : Math.max(most, label.lane + 1)), 0);
    // Half a line above the highest tick, whose label stands across it.
    const clear = { top: top ? 0 : Math.max(0, line / 2 - band), bottom: top ? Math.max(0, line / 2 - band) : axes.x === undefined ? line / 2 : 0 };
    const across = (axes.x?.ticks ?? []).map((tick) => axes.x!.position(tick));
    const step = across.length > 1 ? Math.abs(across[1]! - across[0]!) : (axes.x?.length ?? 0);
    const leaning = axes.x?.categorical === true && texts.widest(labels.x) + GAP > step;
    const deepest = Math.min(texts.widest(labels.x), (WIDEST_GUTTER * area.height) / LEAN);
    const words = labels.x.every((label) => label === "") ? 0 : TICK + GAP + (leaning ? (deepest + line) * LEAN : line);
    const below = axes.x === undefined ? 0 : words + (titles.x === undefined ? 0 : line + GAP);
    const grid = panelGrid(frame, {
      ...room,
      y: area.y + headings.top + (top ? below : 0) + clear.top,
      height: Math.max(0, area.height - headings.top - below - clear.top - clear.bottom),
    }, { ...sides, top: top ? 0 : band, bottom: top ? band : 0 });
    const [first] = grid.areas as [Rectangle];
    if (axes.y?.categorical) axes.y.place(0, first.height);
    else axes.y?.place(first.height, 0);

    const behind: SceneNode[] = [];
    const front: SceneNode[] = [...grid.headings.map((heading): SceneNode => ({ type: "group", part: "facet", children: [heading] }))];
    const thin = (d: string, stroke: string): SceneNode => ({ type: "path", d, stroke, strokeWidth: 1 });

    const down = (axes.y?.ticks ?? []).map((tick) => axes.y!.position(tick));
    const everyX = leaning ? stride(across, across.map(() => line), 0) : stride(across, labels.x.map((label) => texts.width(label)), axes.x?.categorical ? GAP : 2 * GAP);
    const everyY = stride(down, down.map(() => line), 0);
    const keptX = across.map((_, index) => index).filter((index) => index % everyX === 0);
    const keptY = down.map((_, index) => index).filter((index) => index % everyY === 0);

    grid.areas.forEach((panel, index) => {
      const lines: SceneNode[] = [];
      const { x, y, width, height } = panel;
      if (axes.y && !axes.y.categorical) for (const at of keptY) lines.push(thin(segmentPath({ x, y: y + down[at]! }, { x: x + width, y: y + down[at]! }), theme.grid));
      // Amounts along the bottom are read down to; instants and names are not.
      if (axes.x && !axes.x.categorical && axes.x.kind !== "time") {
        for (const at of keptX) lines.push(thin(segmentPath({ x: x + across[at]!, y }, { x: x + across[at]!, y: y + height }), theme.grid));
      }
      if (lines.length > 0) behind.push({ type: "group", part: "grid", children: lines });

      const outerX = top ? index < columns : index >= grid.areas.length - columns;
      const outerY = index % columns === (right ? columns - 1 : 0);
      if (axes.x) {
        const edge = top ? y : y + height;
        const away = top ? -1 : 1;
        const nodes: SceneNode[] = [thin(segmentPath({ x, y: edge }, { x: x + width, y: edge }), theme.axis)];
        if (frame.touching.y && axes.y && !axes.y.categorical && axes.y.domain[0] < 0 && axes.y.domain[1] > 0) {
          const zero = y + axes.y.position(0);
          nodes.push(thin(segmentPath({ x, y: zero }, { x: x + width, y: zero }), theme.axis));
        }
        let written = Number.NEGATIVE_INFINITY;
        for (const at of outerX ? keptX : []) {
          const centre = x + across[at]!;
          if (!axes.x.categorical) nodes.push(thin(segmentPath({ x: centre, y: edge }, { x: centre, y: edge + away * TICK }), theme.axis));
          const start = edge + away * (TICK + GAP);
          if (leaning) {
            const text = texts.fit(labels.x[at]!, Math.min(deepest, top ? deepest : (centre - area.x) / LEAN));
            // Read upwards into the axis: the end of the word is at its tick.
            if (text !== "") nodes.push({ type: "text", text, x: rounded(centre + baselineDrop(theme) * LEAN), y: rounded(top ? start : start + baselineDrop(theme) * LEAN + theme.fontSize * 0.25), anchor: top ? "start" : "end", rotate: -45, fill: theme.mutedText });
            continue;
          }
          const half = texts.width(labels.x[at]!) / 2;
          // A label at an edge is moved in: never cut off, never over the next panel's.
          const least = index % columns === 0 ? area.x : x - PANEL_GAP / 2 + GAP / 2;
          const most = index % columns === columns - 1 ? area.x + area.width - headings.right : x + width + PANEL_GAP / 2 - GAP / 2;
          const middle = Math.max(least + half, Math.min(most - half, centre));
          if (middle - half < written + GAP) continue;
          written = middle + half;
          nodes.push({ type: "text", text: labels.x[at]!, x: rounded(middle), y: rounded(top ? start : start + line / 2 + baselineDrop(theme)), anchor: "middle", fill: theme.mutedText });
        }
        front.push({ type: "group", part: "axis-x", children: nodes });
      }
      if (axes.y) {
        const edge = right ? x + width : x;
        const away = right ? 1 : -1;
        const nodes: SceneNode[] = [thin(segmentPath({ x: edge, y }, { x: edge, y: y + height }), theme.axis)];
        if (frame.touching.x && axes.x && !axes.x.categorical && axes.x.domain[0] < 0 && axes.x.domain[1] > 0) {
          const zero = x + axes.x.position(0);
          nodes.push(thin(segmentPath({ x: zero, y }, { x: zero, y: y + height }), theme.axis));
        }
        for (const at of outerY ? keptY : []) {
          const centre = y + down[at]!;
          if (!axes.y.categorical) nodes.push(thin(segmentPath({ x: edge, y: centre }, { x: edge + away * TICK, y: centre }), theme.axis));
          const text = texts.fit(labels.y[at]!, longest);
          if (text !== "") nodes.push({ type: "text", text, x: rounded(edge + away * (TICK + GAP)), y: rounded(centre + baselineDrop(theme)), anchor: right ? "start" : "end", fill: theme.mutedText });
        }
        front.push({ type: "group", part: "axis-y", children: nodes });
      }
    });

    const last = grid.areas.at(-1)!;
    const whole = { x: first.x, y: first.y, width: last.x + last.width - first.x, height: last.y + last.height - first.y };
    const heading = { anchor: "middle", weight: 600, fill: theme.text } as const;
    if (titles.x !== undefined && axes.x) {
      const y = top ? area.y + headings.top + line / 2 : area.y + area.height - line / 2;
      const text = texts.fit(titles.x, whole.width, 600);
      if (text !== "") front.push({ type: "group", part: "axis-x", children: [{ type: "text", text, x: rounded(whole.x + whole.width / 2), y: rounded(y + baselineDrop(theme)), ...heading }] });
    }
    if (titles.y !== undefined && axes.y) {
      const x = right ? area.x + area.width - headings.right - line / 2 : area.x + line / 2;
      const text = texts.fit(titles.y, whole.height, 600);
      if (text !== "") front.push({ type: "group", part: "axis-y", children: [{ type: "text", text, x: rounded(x + baselineDrop(theme)), y: rounded(whole.y + whole.height / 2), rotate: -90, ...heading }] });
    }
    const labelsOf = (panel: Rectangle, index: number): ReadonlyMap<string, PlacedLabel> => {
      const placed = new Map<string, PlacedLabel>();
      const [upper, lower] = [panel.y, panel.y + panel.height];
      inLanes[index]!.forEach((label, at) => {
        if (label === undefined || label.text === "") return;
        const { key, coordinate } = above[index]![at]!;
        const { lane, start, text } = label;
        const x = panel.x + axes.x!.position(coordinate);
        // The near edge of its lane, where its rule ends.
        const near = top ? lower + lane * line : upper - lane * line;
        const rule = top ? segmentPath({ x, y: near }, { x, y: upper }) : segmentPath({ x, y: lower }, { x, y: near });
        placed.set(key, { axis: "x", text, x: rounded(panel.x + start), y: rounded(near + (top ? line / 2 : -line / 2) + baselineDrop(theme)), anchor: "start", rule });
      });
      const positions = aside[index]!.map(({ coordinate }) => axes.y!.position(coordinate));
      stackOf(positions, panel.height, line).forEach((middle, at) => {
        const { key, text: whole } = aside[index]![at]!;
        const text = texts.fit(whole, gutter - LABEL_GAP);
        if (middle === undefined || text === "") return;
        const y = panel.y + positions[at]!;
        placed.set(key, {
          axis: "y",
          text,
          x: rounded(right ? panel.x - LABEL_GAP : panel.x + panel.width + LABEL_GAP),
          y: rounded(panel.y + middle + baselineDrop(theme)),
          anchor: right ? "end" : "start",
          rule: segmentPath({ x: panel.x, y }, { x: panel.x + panel.width, y }),
        });
      });
      return placed;
    };
    return { panels: grid.areas.map((panel, index) => new CartesianPanel(panel, labelsOf(panel, index))), behind, front };
  },
};

import type { ChartKind, PreparedKind } from "../chart-kind.js";
import { added } from "../chart-failure.js";
import { baselineDrop } from "../chart-frame.js";
import { holdTo } from "../chart-limits.js";
import { drawnFigure, FigureReader, inFigure } from "../figure-reader.js";
import { layoutForces } from "../force-layout.js";
import { readLinks } from "../row-links.js";
import { SceneCanvas, type DrawnDatum } from "../scene-canvas.js";
import { boxAround, dotPath, outlineHit, segmentPath, type Point, type Rectangle } from "../scene-geometry.js";

const SMALLEST = 4;
const LARGEST = 12;
const THICKEST = 6;
const GAP = 3;
/** How near a pointer has to come to a link to mean it. */
const REACH = 4;
/** Past this many names a picture holds no more of them. */
const MOST_NAMES = 200;
/** The most one direction is stretched over the other to fill the chart. */
const STRETCH = 1.5;

const overlap = (a: Rectangle, b: Rectangle): boolean => a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;

/** A dot per thing, larger the more its links amount to, and a line per link, thicker the stronger it is. */
export const networkChart: ChartKind = {
  prepare(request): PreparedKind {
    const { input, texts } = request;
    const { theme } = input;
    const reader = new FigureReader(request);
    const { things, links, channels, value, fieldsOf } = readLinks(reader, input.chart, "proportional", false);
    holdTo("things", things.length, "network");
    const drawn = links.filter(({ source, target, amount }) => source !== target && amount > 0);
    const totals = new Array<number>(things.length).fill(0);
    for (const { source, target, amount } of links) {
      totals[source] = added(totals[source]!, amount, "value", "proportional");
      if (target !== source) totals[target] = added(totals[target]!, amount, "value", "proportional");
    }
    const strongest = drawn.reduce((most, { amount }) => Math.max(most, amount), 0);
    const largest = totals.reduce((most, total) => Math.max(most, total), 0);
    const places = layoutForces(things.length, drawn.map(({ source, target, amount }) => ({ source, target, strength: amount / strongest })));
    const named = things.map((_, thing) => thing).sort((a, b) => totals[b]! - totals[a]! || a - b).slice(0, MOST_NAMES);
    for (const thing of named) texts.ask(things[thing]!.name);

    return {
      legend: { title: null, entries: [], ramp: null },
      tables: reader.tables(channels),
      draw(height) {
        const data: DrawnDatum[] = [];
        const canvas = new SceneCanvas(data);
        const { line } = reader;
        const area = reader.area(height);
        const radii = totals.map((total) => (largest === 0 ? SMALLEST : SMALLEST + (LARGEST - SMALLEST) * Math.sqrt(total / largest)));

        // Room for a name beside a dot at the edge.
        const margin = { x: Math.min(area.width / 5, LARGEST + GAP + texts.widest(named.map((thing) => things[thing]!.name)) / 2), y: LARGEST };
        const spread = boxAround([Array.from(places.x, (x, at) => ({ x, y: places.y[at]! }))]);
        const across = spread.width > 0 ? Math.max(0, area.width - 2 * margin.x) / spread.width : Number.POSITIVE_INFINITY;
        const down = spread.height > 0 ? Math.max(0, area.height - 2 * margin.y) / spread.height : Number.POSITIVE_INFINITY;
        const least = Math.min(across, down);
        const scale = Number.isFinite(least) ? { x: Math.min(across, least * STRETCH), y: Math.min(down, least * STRETCH) } : { x: 0, y: 0 };
        const at = things.map((_, thing): Point => ({
          x: area.x + area.width / 2 + (places.x[thing]! - spread.x - spread.width / 2) * scale.x,
          y: area.y + area.height / 2 + (places.y[thing]! - spread.y - spread.height / 2) * scale.y,
        }));

        drawn.forEach((link, index) => {
          const [from, to] = [at[link.source]!, at[link.target]!];
          const length = Math.sqrt((to.x - from.x) ** 2 + (to.y - from.y) ** 2) || 1;
          const aside = { x: (-(to.y - from.y) / length) * REACH, y: ((to.x - from.x) / length) * REACH };
          const datum = canvas.datum({
            ...inFigure,
            layer: 1,
            rows: link.rows,
            anchor: { x: (from.x + to.x) / 2, y: (from.y + to.y) / 2 },
            hit: outlineHit([[from, to].map(({ x, y }) => ({ x: x + aside.x, y: y + aside.y })).concat([to, from].map(({ x, y }) => ({ x: x - aside.x, y: y - aside.y })))]),
            along: index,
            fields: () => fieldsOf(link),
          });
          const strokeWidth = value === undefined ? 1.5 : Math.round((1 + ((THICKEST - 1) * link.amount) / strongest) * 100) / 100;
          canvas.draw({ type: "path", d: segmentPath(from, to), stroke: theme.axis, strokeWidth, opacity: 0.5, datum });
        });
        things.forEach(({ rows, named: field }, thing) => {
          const { x, y } = at[thing]!;
          const datum = canvas.datum({
            ...inFigure,
            rows,
            anchor: { x, y },
            hit: { type: "dot", x, y, radius: radii[thing]! },
            along: thing,
            fields: () => [field, ...(value === undefined || totals[thing] === 0 ? [] : [{ title: value.heading, text: value.write(totals[thing]) }])],
          });
          canvas.draw({ type: "path", d: dotPath(x, y, radii[thing]!), fill: theme.palette[0]!, datum });
        });

        // Names where they cover no dot and no other name, those of the largest first.
        const taken = at.map(({ x, y }, thing): Rectangle => ({ x: x - radii[thing]!, y: y - radii[thing]!, width: 2 * radii[thing]!, height: 2 * radii[thing]! }));
        for (const thing of named) {
          const { name } = things[thing]!;
          const width = texts.width(name);
          const { x, y } = at[thing]!;
          const away = radii[thing]! + GAP;
          const sides = [
            { anchor: "start", x: x + away, left: x + away, top: y - line / 2 },
            { anchor: "end", x: x - away, left: x - away - width, top: y - line / 2 },
            { anchor: "middle", x, left: x - width / 2, top: y + away },
            { anchor: "middle", x, left: x - width / 2, top: y - away - line },
          ] as const;
          const side = sides.find(({ left, top }) => {
            const box = { x: left, y: top, width, height: line };
            return left >= area.x && left + width <= area.x + area.width && top >= area.y && top + line <= area.y + area.height && !taken.some((other) => overlap(box, other));
          });
          if (side === undefined || name === "") continue;
          taken.push({ x: side.left, y: side.top, width, height: line });
          canvas.draw({ type: "text", text: name, x: side.x, y: side.top + line / 2 + baselineDrop(theme), anchor: side.anchor, fill: theme.text });
        }
        return drawnFigure(area, canvas.nodes, data);
      },
    };
  },
};

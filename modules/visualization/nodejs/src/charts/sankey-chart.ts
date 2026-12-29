import type { ChartKind, PreparedKind } from "../chart-kind.js";
import { added } from "../chart-failure.js";
import { baselineDrop } from "../chart-frame.js";
import { drawnFigure, FigureReader, inFigure } from "../figure-reader.js";
import { layoutFlow } from "../flow-layout.js";
import { readLinks } from "../row-links.js";
import { SceneCanvas, type DrawnDatum } from "../scene-canvas.js";
import { outlineHit, point, rectangle, type Point } from "../scene-geometry.js";

const WIDTH = 12;
const GAP = 6;
/** How far a band going back swings out at both ends. */
const SWING = 24;
/** Points a band is followed at to tell whether a pointer is over it. */
const STEPS = 12;

/** Things in columns, the first on the left, and between them a band per link as wide as its amount. */
export const sankeyChart: ChartKind = {
  prepare(request): PreparedKind {
    const { input, texts } = request;
    const { theme } = input;
    const reader = new FigureReader(request);
    const { things, links, channels, value, fieldsOf } = readLinks(reader, input.chart, "proportional", true);
    const drawn = links.filter(({ amount }) => amount > 0);
    const [into, out] = [new Array<number>(things.length).fill(0), new Array<number>(things.length).fill(0)];
    for (const { source, target, amount } of drawn) {
      out[source] = added(out[source]!, amount, "value", "proportional");
      into[target] = added(into[target]!, amount, "value", "proportional");
    }
    const totals = things.map((_, thing) => Math.max(into[thing]!, out[thing]!));
    const labels = things.map(({ name }, thing) => `${name}  ${value!.write(totals[thing])}`);
    for (const [thing, { name }] of things.entries()) if (totals[thing]! > 0) for (const text of [name, labels[thing]!]) texts.ask(text);

    return {
      legend: { title: null, entries: [], ramp: null },
      tables: reader.tables(channels),
      draw(height) {
        const data: DrawnDatum[] = [];
        const canvas = new SceneCanvas(data);
        const { line } = reader;
        const area = reader.area(height);
        const flow = layoutFlow(things.length, drawn, area.height, line);
        const step = flow.columns < 2 ? 0 : (area.width - WIDTH) / (flow.columns - 1);
        const left = (thing: number): number => area.x + flow.places[thing]!.column * step;
        const colorOf = (thing: number): string => theme.palette[thing % theme.palette.length]!;

        drawn.forEach((link, index) => {
          const { from, to, width } = flow.bands[index]!;
          const [start, end] = [left(link.source) + WIDTH, left(link.target)];
          const bend = end > start ? (end - start) / 2 : SWING;
          const [top, foot] = [area.y + from, area.y + to];
          const edge = (at: number): Point => {
            const back = 1 - at;
            const [a, b, c, d] = [back * back * back, 3 * back * back * at, 3 * back * at * at, at * at * at];
            return { x: a * start + b * (start + bend) + c * (end - bend) + d * end, y: (a + b) * top + (c + d) * foot };
          };
          const upper = Array.from({ length: STEPS + 1 }, (_, at) => edge(at / STEPS));
          const lower = upper.map(({ x, y }) => ({ x, y: y + width }));
          const middle = upper[STEPS / 2]!;
          const datum = canvas.datum({
            ...inFigure,
            layer: 1,
            rows: link.rows,
            anchor: { x: middle.x, y: middle.y + width / 2 },
            hit: outlineHit([[...upper, ...lower.reverse()]]),
            along: index,
            fields: () => fieldsOf(link),
          });
          const curve = (x: number, y: number, bent: number, toX: number, toY: number): string => `C${point(x + bent, y)} ${point(toX - bent, toY)} ${point(toX, toY)}`;
          canvas.draw({
            type: "path",
            d: `M${point(start, top)}${curve(start, top, bend, end, foot)}L${point(end, foot + width)}${curve(end, foot + width, -bend, start, top + width)}Z`,
            fill: colorOf(link.source),
            opacity: 0.35,
            datum,
          });
        });
        things.forEach(({ rows, named }, thing) => {
          if (totals[thing] === 0) return;
          const { y, height } = flow.places[thing]!;
          const box = { x: left(thing), y: area.y + y, width: WIDTH, height };
          const datum = canvas.datum({
            ...inFigure,
            rows,
            anchor: { x: box.x + WIDTH / 2, y: box.y + height / 2 },
            hit: { type: "rectangle", ...box },
            along: thing,
            fields: () => [named, { title: value!.heading, text: value!.write(totals[thing]) }],
          });
          canvas.draw({ ...rectangle(box), fill: colorOf(thing), datum });
        });

        // The words of the last column stand before it, so they share the space between with those of the one before.
        const last = flow.columns - 1;
        const between = step - WIDTH - 2 * GAP;
        const written = new Map<number, number>();
        const down = things.map((_, thing) => thing).filter((thing) => totals[thing]! > 0).sort((a, b) => flow.places[a]!.y - flow.places[b]!.y || a - b);
        for (const thing of down) {
          const { column, y, height } = flow.places[thing]!;
          const middle = area.y + y + height / 2;
          if (middle < (written.get(column) ?? Number.NEGATIVE_INFINITY) + line) continue;
          const before = column === last && last > 0;
          const room = last === 0 ? area.width - WIDTH - GAP : column >= last - 1 ? (between - GAP) / 2 : between;
          // Half a number is another number, so without the room for all of it there is the name alone.
          const text = texts.width(labels[thing]!) <= room ? labels[thing]! : texts.fit(things[thing]!.name, room);
          if (text === "") continue;
          written.set(column, middle);
          canvas.draw({ type: "text", text, x: before ? left(thing) - GAP : left(thing) + WIDTH + GAP, y: middle + baselineDrop(theme), anchor: before ? "end" : "start", fill: theme.text });
        }
        return drawnFigure(area, canvas.nodes, data);
      },
    };
  },
};

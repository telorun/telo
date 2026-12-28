import type { ChartKind, PreparedKind } from "../chart-kind.js";
import type { ChannelValue } from "../chart-input.js";
import { baselineDrop, PADDING } from "../chart-frame.js";
import { SWATCH, SWATCH_GAP } from "../chart-legend.js";
import { amountAt, bandAt, bandsOf, drawnFigure, FigureReader, formatOf, inFigure, missing } from "../figure-reader.js";
import { SceneCanvas, type DrawnDatum } from "../scene-canvas.js";
import { linePath } from "../scene-geometry.js";

/** The most times larger than a label the figure is. */
const LARGEST = 5;
/** The height of the figure where nothing limits it, in sizes of the font. */
const FIGURE = 3.75;
/** A line of text, and where it is written in it, in sizes of its own font. */
const LINE = 1.25;
const BASELINE = 0.975;
const ARROW = 8;
const GAP = 6;

/** A share with two digits that say something: 12 %, 1.2 %, 0.012 %. */
function digitsOf(share: number): number {
  let decimals = 0;
  for (let at = share * 100; at > 0 && at < 10 && decimals < 6; at *= 10) decimals++;
  return decimals;
}

/** One figure as large as its place allows. Beneath it, a line each: the band it is in, and how it stands to another one. */
export const statChart: ChartKind = {
  prepare(request): PreparedKind {
    const { input, texts, writer } = request;
    const { chart, theme, words } = input;
    const reader = new FigureReader(request);
    const own = formatOf(chart);
    const value = reader.channel("value", chart.value as ChannelValue, own);
    const read = chart.comparedTo === undefined ? undefined : reader.channel("comparedTo", chart.comparedTo as ChannelValue, own ?? value.format);
    // Mostly the same property of another row, which would head both alike.
    const compared = read?.heading === value.heading ? { ...read, heading: words.comparedTo } : read;
    const at = input.rows.length === 0 ? undefined : value.at(0);
    const figure = missing(at) ? "–" : value.write(at);
    const bands = bandsOf(chart);
    const amount = missing(at) || bands.length === 0 ? undefined : amountAt(value, 0, "threshold", false);
    const band = amount === undefined ? undefined : bandAt(bands, amount);
    const change = (() => {
      if (compared === undefined || missing(at)) return undefined;
      const before = amountAt(compared, 0, "linear", false);
      if (before === undefined) return undefined;
      const now = amountAt(value, 0, "linear", false)!;
      const grown = now - before;
      // A share of nothing is no number: the difference itself is words.
      const size = Math.abs(before === 0 ? grown : grown / before);
      const written = before === 0 ? value.write(size) : writer.number({ unit: "percent", decimals: digitsOf(size) })(size);
      const [phrase, color] = grown > 0 ? [words.phrases.increase, theme.rise] : grown < 0 ? [words.phrases.decrease, theme.fall] : [words.phrases.unchanged, theme.mutedText];
      const text = writer.phrase(phrase, { change: size, before }, { change: written, before: compared.write(compared.at(0)) });
      return { grown, color, text };
    })();
    texts.ask(figure, 600);
    if (band !== undefined) texts.ask(band.label);
    if (change !== undefined) texts.ask(change.text);

    /** What the lines under the figure take, each with the gap above it. */
    const below = [band, change].filter((shown) => shown !== undefined).length * (reader.line + GAP);

    return {
      legend: { title: null, entries: [], ramp: null },
      naturalHeight: () => 2 * PADDING + FIGURE * theme.fontSize + below,
      tables: reader.tables(compared === undefined ? [value] : [value, compared]),
      draw(height) {
        const data: DrawnDatum[] = [];
        const canvas = new SceneCanvas(data);
        const { line } = reader;
        const area = reader.area(height);
        const width = texts.width(figure, 600);
        // As high as there is room for. One made smaller to fit its width keeps the line, so figures side by side share it.
        const natural = FIGURE * theme.fontSize;
        const room = area.height - below;
        // The part of a pixel a natural height is rounded up by is no room.
        const highest = Math.max(theme.fontSize, Math.min(theme.fontSize * LARGEST, (Math.abs(room - natural) < 1 ? natural : room) / LINE));
        const size = Math.max(theme.fontSize, Math.min(highest, width === 0 ? theme.fontSize : (area.width * theme.fontSize) / width));
        const under = area.y + LINE * highest;
        const node = { type: "text", text: texts.fit(figure, (area.width * theme.fontSize) / size, 600), x: area.x, y: area.y + BASELINE * highest, size: Math.round(size * 100) / 100, weight: 600 } as const;
        if (missing(at)) canvas.draw({ ...node, fill: theme.mutedText });
        else {
          const datum = canvas.datum({
            ...inFigure,
            rows: [0],
            anchor: { x: area.x + (width * size) / theme.fontSize / 2, y: area.y + (LINE * highest) / 2 },
            hit: { type: "rectangle", ...area },
            along: 0,
            fields: () => [{ title: value.heading, text: band === undefined ? figure : `${figure} (${band.label})` }, ...(change === undefined ? [] : [{ title: words.change, text: change.text }])],
          });
          canvas.draw({ ...node, fill: theme.text, datum });
        }
        let middle = under + GAP + line / 2;
        const say = (text: string, x: number, fill: string): void => {
          const fitted = texts.fit(text, area.x + area.width - x);
          if (fitted !== "") canvas.draw({ type: "text", text: fitted, x, y: middle + baselineDrop(theme), fill });
        };
        if (band !== undefined) {
          canvas.draw({ type: "rectangle", x: area.x, y: middle - SWATCH / 2, width: SWATCH, height: SWATCH, fill: band.color });
          say(band.label, area.x + SWATCH + SWATCH_GAP, theme.text);
          middle += line + GAP;
        }
        if (change !== undefined) {
          const half = ARROW / 2;
          const up = change.grown > 0 ? -1 : 1;
          if (change.grown !== 0) {
            canvas.draw({ type: "path", d: linePath([{ x: area.x, y: middle - up * half }, { x: area.x + ARROW, y: middle - up * half }, { x: area.x + half, y: middle + up * half }], true), fill: change.color });
          }
          say(change.text, area.x + (change.grown === 0 ? 0 : ARROW + GAP), change.color);
        }
        return drawnFigure(area, canvas.nodes, data);
      },
    };
  },
};

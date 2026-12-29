import type { ChartKind, PreparedKind } from "../chart-kind.js";
import type { ChannelValue } from "../chart-input.js";
import { baselineDrop, PADDING } from "../chart-frame.js";
import { askLegend, placeLegend, type ChartLegend } from "../chart-legend.js";
import { amountAt, bandAt, bandsOf, drawnFigure, FigureReader, formatOf, inFigure } from "../figure-reader.js";
import { SceneCanvas, type DrawnDatum } from "../scene-canvas.js";
import { around, sectorPath } from "../scene-geometry.js";

/** Half a turn, from the left over the top to the right. */
const START = -Math.PI / 2;
const SWEEP = Math.PI;
const THICKNESS = 0.24;
/** The bands stand around the value as a narrow ring of their own. */
const BANDS = 0.06;
const GAP = 2;
const LARGEST = 4;

/** An arc filled as far as the value has come from the lower bound to the upper, the bands around it. */
export const gaugeChart: ChartKind = {
  prepare(request): PreparedKind {
    const { input, texts, writer } = request;
    const { chart, theme } = input;
    const reader = new FigureReader(request);
    const value = reader.channel("value", chart.value as ChannelValue, formatOf(chart));
    const amount = input.rows.length === 0 ? undefined : amountAt(value, 0, "angular", false);
    const [min, max] = [Number(chart.min ?? 0), Number(chart.max)];
    const share = (at: number): number => (max > min ? Math.max(0, Math.min(1, (at - min) / (max - min))) : at >= max ? 1 : 0);
    const bands = bandsOf(chart);
    const band = amount === undefined ? undefined : bandAt(bands, amount);
    const written = amount === undefined ? "" : value.write(value.at(0));
    const figure = amount === undefined ? "–" : written;
    const bound = writer.number(formatOf(chart) ?? value.format);
    const ends = [bound(min), bound(max)] as const;
    const legend: ChartLegend = { title: null, entries: bands.map(({ color, label }) => ({ series: null, label, color, hidden: false })), ramp: null };
    texts.ask(figure, 600);
    for (const text of [...ends, band?.label ?? ""]) texts.ask(text);
    askLegend(legend, texts);
    /** As high as the arc is over a width, its bounds under it. */
    const highest = (width: number): number => width / 2 + reader.line;

    return {
      legend,
      tables: reader.tables([value]),
      naturalHeight() {
        const area = reader.area();
        const { rest } = placeLegend(legend, undefined, "bottom", area, theme, texts, area.height);
        return 2 * PADDING + highest(area.width) + (area.height - rest.height);
      },
      draw(height) {
        const data: DrawnDatum[] = [];
        const canvas = new SceneCanvas(data);
        const { line } = reader;
        const area = reader.area(height);
        const { nodes: beside, rest } = placeLegend(legend, undefined, "bottom", area, theme, texts, area.height - highest(area.width));
        const outer = Math.max(0, Math.min(rest.width / 2, rest.height - line));
        if (outer === 0) return drawnFigure(rest, [], data, beside);
        const center = { x: rest.x + rest.width / 2, y: rest.y + (rest.height - line - outer) / 2 + outer };
        const edge = bands.length === 0 ? outer : outer * (1 - BANDS) - GAP;
        const inner = edge - outer * THICKNESS;
        const arc = (from: number, to: number, low: number, high: number, fill: string) =>
          ({ type: "path", d: sectorPath(center, low, high, START + SWEEP * from, START + SWEEP * to), fill }) as const;

        bands.forEach(({ from, color }, index) => {
          const [start, end] = [share(from), index + 1 < bands.length ? share(bands[index + 1]!.from) : 1];
          if (end > start) canvas.draw(arc(start, end, edge + GAP, outer, color));
        });
        canvas.draw(arc(0, 1, inner, edge, theme.grid));
        if (amount !== undefined) {
          const datum = canvas.datum({
            ...inFigure,
            rows: [0],
            anchor: around(center, START + SWEEP * share(amount), (inner + edge) / 2),
            hit: { type: "sector", center, inner: 0, outer, from: START + 2 * Math.PI, to: START + 2 * Math.PI + SWEEP },
            along: 0,
            fields: () => [{ title: value.heading, text: band === undefined ? written : `${written} (${band.label})` }],
          });
          if (share(amount) > 0) canvas.draw({ ...arc(0, share(amount), inner, edge, band?.color ?? theme.palette[0]!), datum });
          else canvas.draw({ type: "group", datum, children: [] });
        }

        const named = band === undefined ? 0 : line;
        const width = texts.width(figure, 600);
        const size = Math.max(theme.fontSize, Math.min(theme.fontSize * LARGEST, inner * 0.5, width === 0 ? inner : (inner * 1.4 * theme.fontSize) / width));
        canvas.draw({ type: "text", text: figure, x: center.x, y: center.y - named, anchor: "middle", size: Math.round(size * 100) / 100, weight: 600, fill: amount === undefined ? theme.mutedText : theme.text });
        const label = band === undefined ? "" : texts.fit(band.label, 2 * inner);
        if (label !== "") canvas.draw({ type: "text", text: label, x: center.x, y: center.y, anchor: "middle", fill: theme.text });
        const middle = (inner + edge) / 2;
        ends.forEach((text, side) => {
          // Under its end of the arc, never past the edge of the chart.
          const half = texts.width(text) / 2;
          const x = side === 0 ? Math.max(rest.x + half, center.x - middle) : Math.min(rest.x + rest.width - half, center.x + middle);
          canvas.draw({ type: "text", text, x, y: center.y + line / 2 + baselineDrop(theme), anchor: "middle", fill: theme.mutedText });
        });
        return drawnFigure(rest, canvas.nodes, data, beside);
      },
    };
  },
};

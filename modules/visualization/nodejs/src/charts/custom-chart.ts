import { asJson } from "../chart-expressions.js";
import { ChartFailure } from "../chart-failure.js";
import type { ColumnValue } from "../chart-input.js";
import type { ChartKind, PreparedKind } from "../chart-kind.js";
import { drawnBy, placeDrawing } from "../drawing-answer.js";
import { drawnFigure, FigureReader, inFigure, missing } from "../figure-reader.js";
import { SceneCanvas, type DrawnDatum } from "../scene-canvas.js";
import type { DrawChart, DrawnRow } from "../scene-contract.js";

/** A chart drawn whole by a function a library ships, its answer held to the scene's closed set. */
export const customChart: ChartKind = {
  prepare(request): PreparedKind {
    const { input } = request;
    const { chart, theme, drawingOf } = input;
    const drawing = drawingOf?.(chart) as DrawChart | undefined;
    if (typeof drawing !== "function") throw new TypeError("a custom chart is drawn by a function its renderer supplies, and none was");
    const reader = new FigureReader(request);
    const channels = new Map(Object.entries(chart.channels as Readonly<Record<string, ColumnValue>>).map(([name, column]) => [name, reader.column(name, column)]));
    return {
      legend: { title: null, entries: [], ramp: null },
      tables: reader.tables([...channels.values()]),
      draw(height) {
        const data: DrawnDatum[] = [];
        const canvas = new SceneCanvas(data);
        const { rows } = reader;
        const area = reader.area(height);
        const colors = new Map<string, string>();
        const answer = drawnBy(drawing, {
          rows: rows.map((row): DrawnRow => Object.fromEntries([...channels].map(([name, channel]) => [name, asJson(channel.at(row))]))),
          props: (chart.props ?? {}) as Readonly<Record<string, unknown>>,
          width: area.width,
          height: area.height,
          theme,
          color: (value) => {
            if (missing(value)) return theme.mutedText;
            const key = String(value);
            if (!colors.has(key)) colors.set(key, theme.palette[colors.size % theme.palette.length]!);
            return colors.get(key)!;
          },
          write: (name, value) => {
            const channel = channels.get(name);
            if (channel === undefined) throw new ChartFailure(`The drawing function writes a value of \`${name}\`, and the chart has no such channel.`, undefined, { channel: name });
            return channel.write(value);
          },
        }, "the custom chart");
        placeDrawing(canvas, answer, rows.length, { color: theme.palette[0]!, text: theme.text }, area, (index, hit) => ({
          ...inFigure,
          rows: [index],
          anchor: { x: hit.x + hit.width / 2, y: hit.y + hit.height / 2 },
          along: index,
          fields: () => [...channels.values()].map((channel) => ({ title: channel.heading, text: channel.write(channel.at(index)) })).filter(({ text }) => text !== ""),
        }));
        return drawnFigure(area, canvas.nodes, data);
      },
    };
  },
};

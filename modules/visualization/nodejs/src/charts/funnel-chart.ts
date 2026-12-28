import type { ChartKind, PreparedKind } from "../chart-kind.js";
import type { ChannelValue } from "../chart-input.js";
import { baselineDrop, PADDING } from "../chart-frame.js";
import { inkOn } from "../color-scale.js";
import { amountAt, drawnFigure, fieldOf, FigureReader, formatOf, inFigure } from "../figure-reader.js";
import { SceneCanvas, type DrawnDatum } from "../scene-canvas.js";
import { linePath, rectangle, rounded } from "../scene-geometry.js";

const GAP = 8;
/** The part of a step's height its bar takes; the rest leads down to the next one. */
const BAR = 0.6;
const WIDEST_NAME = 0.4;
/** From one step to the next where nothing limits it, in sizes of the font: its bar holds a figure, and what is between two their share. */
const STEP = 3.25;

/** A bar per row in the order they come, as wide as its amount, and between two the share the second keeps. */
export const funnelChart: ChartKind = {
  prepare(request): PreparedKind {
    const { input, texts } = request;
    const { chart, theme, words } = input;
    const reader = new FigureReader(request);
    const category = reader.channel("category", chart.category as ChannelValue);
    const value = reader.channel("value", chart.value as ChannelValue, formatOf(chart));
    const steps: { readonly row: number; readonly name: string; readonly amount: number; readonly written: string; readonly kept: string | undefined }[] = [];
    for (const row of reader.rows) {
      const amount = amountAt(value, row, "proportional");
      if (amount === undefined) continue;
      const before = steps.at(-1)?.amount;
      steps.push({
        row,
        name: category.write(category.at(row)),
        amount,
        written: value.write(value.at(row)),
        kept: before === undefined || before === 0 ? undefined : reader.percent(amount / before),
      });
    }
    const together = ({ written, kept }: (typeof steps)[number]): string => (kept === undefined ? written : `${written} (${kept})`);
    for (const step of steps) for (const text of [step.name, step.written, step.kept ?? "", together(step)]) texts.ask(text);

    return {
      legend: { title: null, entries: [], ramp: null },
      tables: reader.tables([category, value]),
      naturalHeight: () => 2 * PADDING + STEP * theme.fontSize * (Math.max(1, steps.length) - 1 + BAR),
      draw(height) {
        const data: DrawnDatum[] = [];
        const canvas = new SceneCanvas(data);
        const { line } = reader;
        const area = reader.area(height);
        const longest = Math.min(texts.widest(steps.map(({ name }) => name)), WIDEST_NAME * area.width);
        const left = area.x + (longest === 0 ? 0 : longest + GAP);
        const room = Math.max(0, area.x + area.width - left);
        const middle = left + room / 2;
        const most = steps.reduce((all, { amount }) => Math.max(all, amount), 0);
        const each = area.height / Math.max(1, steps.length - 1 + BAR);
        const [bar, between] = [each * BAR, each * (1 - BAR)];
        const width = (amount: number): number => (most === 0 ? 0 : (amount / most) * room);
        const color = theme.palette[0]!;
        const apart = between >= line;
        steps.forEach((step, along) => {
          const y = area.y + along * each;
          const box = { x: middle - width(step.amount) / 2, y, width: width(step.amount), height: bar };
          const next = steps[along + 1];
          if (next !== undefined) {
            const [top, foot] = [y + bar, y + each];
            const half = width(next.amount) / 2;
            canvas.draw({ type: "path", d: linePath([{ x: box.x, y: top }, { x: box.x + box.width, y: top }, { x: middle + half, y: foot }, { x: middle - half, y: foot }], true), fill: color, opacity: 0.25 });
          }
          const datum = canvas.datum({
            ...inFigure,
            rows: [step.row],
            anchor: { x: middle, y: y + bar / 2 },
            hit: { type: "rectangle", x: area.x, y, width: area.width, height: bar },
            along,
            fields: () => [
              fieldOf(category, category.at(step.row)),
              { title: value.heading, text: step.written },
              ...(step.kept === undefined ? [] : [{ title: words.kept, text: step.kept }]),
            ],
          });
          canvas.draw({ ...rectangle(box), fill: color, datum });
          const drop = baselineDrop(theme);
          const name = texts.fit(step.name, longest);
          if (name !== "") canvas.draw({ type: "text", text: name, x: left - GAP, y: y + bar / 2 + drop, anchor: "end", fill: theme.text });
          if (bar < theme.fontSize) return;
          const figure = apart ? step.written : together(step);
          const taken = texts.width(figure);
          if (taken + GAP <= box.width) canvas.draw({ type: "text", text: figure, x: middle, y: y + bar / 2 + drop, anchor: "middle", fill: inkOn(color) ?? theme.text });
          else if (box.x + box.width + GAP / 2 + taken <= area.x + area.width) {
            canvas.draw({ type: "text", text: figure, x: box.x + box.width + GAP / 2, y: y + bar / 2 + drop, fill: theme.text });
          } else canvas.draw({ type: "text", text: texts.fit(figure, room), x: middle, y: y + bar / 2 + drop, anchor: "middle", fill: theme.text });
          if (apart && step.kept !== undefined) canvas.draw({ type: "text", text: step.kept, x: middle, y: rounded(y - between / 2) + drop, anchor: "middle", fill: theme.text });
        });
        return drawnFigure(area, canvas.nodes, data);
      },
    };
  },
};

import { CellTable } from "../cell-table.js";
import { asJson } from "../chart-expressions.js";
import { holdTo } from "../chart-limits.js";
import type { ColumnValue } from "../chart-input.js";
import type { ChartCell, ChartCells, ChartKind, PreparedKind } from "../chart-kind.js";
import { FigureReader, missing, type FigureChannel } from "../figure-reader.js";

/** Where a cell has more than one row, which no pivot table can add up for a measure it knows nothing of. */
const BESIDE = " / ";

/** The names of one side in the order the rows bring them; numbers and dates that jump about, from the least up. */
function ranksOf(channel: FigureChannel, rows: readonly number[]): ReadonlyMap<string, number> {
  const values = new Map<string, unknown>();
  for (const row of rows) values.set(String(channel.at(row)), channel.at(row));
  const kept = [...values].filter(([, value]) => !missing(value));
  const compare = ([, a]: [string, unknown], [, b]: [string, unknown]): number => ((a as number) < (b as number) ? -1 : (a as number) > (b as number) ? 1 : 0);
  const steps = kept.slice(1).map((entry, index) => compare(kept[index]!, entry));
  const ordered = steps.every((step) => step < 0) || steps.every((step) => step > 0);
  const sorted = channel.type === "number" || channel.type === "time" ? (ordered ? kept : [...kept].sort(compare)) : [...values];
  const ranks = new Map(sorted.map(([key], rank) => [key, rank]));
  // A row naming nothing goes last.
  for (const key of values.keys()) if (!ranks.has(key)) ranks.set(key, ranks.size);
  return ranks;
}

type Align = ChartCells["head"][number][number]["align"];

interface Heading {
  readonly key: string;
  readonly texts: readonly string[];
  readonly values: readonly unknown[];
}

function headingsOf(channels: readonly FigureChannel[], rows: readonly number[]): { readonly all: readonly Heading[]; readonly keyOf: (row: number) => string } {
  const ranks = channels.map((channel) => ranksOf(channel, rows));
  const places = (row: number): number[] => channels.map((channel, index) => ranks[index]!.get(String(channel.at(row)))!);
  const seen = new Map<string, { readonly places: readonly number[]; readonly row: number }>();
  const keyOf = (row: number): string => places(row).join(" ");
  for (const row of rows) if (!seen.has(keyOf(row))) seen.set(keyOf(row), { places: places(row), row });
  const all = [...seen]
    .sort(([, a], [, b]) => a.places.reduce((order, place, index) => order || place - b.places[index]!, 0))
    .map(([key, { row }]) => ({ key, texts: channels.map((channel) => channel.write(channel.at(row))), values: channels.map((channel) => channel.at(row) ?? null) }));
  return { all, keyOf };
}

/** The names of one side down, those of the other across, and at each crossing what its rows hold. */
export const pivotTableChart: ChartKind = {
  prepare(request): PreparedKind {
    const { chart } = request.input;
    const reader = new FigureReader(request);
    const read = (side: "rows" | "columns" | "values"): FigureChannel[] => (chart[side] as readonly ColumnValue[]).map((column, index) => reader.column(`${side}/${index}`, column));
    const [down, across, values] = [read("rows"), read("columns"), read("values")];
    const { rows } = reader;
    const [lines, columns] = [headingsOf(down, rows), headingsOf(across, rows)];
    // The page has every cell of it, however few a picture shows.
    holdTo("places", lines.all.length * columns.all.length * values.length, "pivot table");
    const crossing = new Map<string, number[]>();
    for (const row of rows) {
      const key = `${lines.keyOf(row)}|${columns.keyOf(row)}`;
      const held = crossing.get(key);
      if (held === undefined) crossing.set(key, [row]);
      else held.push(row);
    }

    const alignOf = ({ type }: FigureChannel): "start" | "end" => (type === "number" ? "end" : "start");
    const aligns = [...down.map(alignOf), ...columns.all.flatMap(() => values.map(alignOf))];
    // Over several columns a heading stands in their middle.
    const heading = (text: string, span: number, align: Align) => ({ text, span, align: span > 1 ? ("middle" as const) : align });
    const head: ChartCells["head"] = [
      ...across.map((channel, level) => {
        const groups: { text: string; span: number; align: Align; key: string }[] = [];
        for (const { key, texts } of columns.all) {
          const own = key.split(" ").slice(0, level + 1).join(" ");
          if (groups.at(-1)?.key === own) groups.at(-1)!.span += values.length;
          else groups.push({ text: texts[level]!, span: values.length, align: alignOf(values[0]!), key: own });
        }
        return [{ text: channel.heading, span: down.length, align: "end" as const }, ...groups.map(({ text, span, align }) => heading(text, span, align))];
      }),
      [
        ...down.map((channel) => ({ text: channel.heading, span: 1, align: alignOf(channel) })),
        // One value says once what every cell is.
        ...(values.length === 1
          ? columns.all.length === 0 ? [] : [heading(values[0]!.heading, columns.all.length, alignOf(values[0]!))]
          : columns.all.flatMap(() => values.map((channel) => ({ text: channel.heading, span: 1, align: alignOf(channel) })))),
      ],
    ];
    const line = (index: number): readonly ChartCell[] => {
      const { key, texts, values: named } = lines.all[index]!;
      return [
        ...texts.map((text, level) => ({ value: asJson(named[level]), text, rows: [] })),
        ...columns.all.flatMap((column) => {
          const held = crossing.get(`${key}|${column.key}`) ?? [];
          return values.map((channel): ChartCell => {
            const own = held.map((row) => channel.at(row) ?? null);
            return { value: asJson(own.length === 1 ? own[0] : own.length === 0 ? null : own.map(asJson)), text: own.map((value) => channel.write(value)).join(BESIDE), rows: held };
          });
        }),
      ];
    };
    const table = new CellTable(request, {
      head,
      headings: down.length,
      aligns,
      count: lines.all.length,
      grouped: true,
      line,
      data: (index, cells) =>
        cells.flatMap(({ rows: held, text }, at) => {
          if (at < down.length || text === "") return [];
          const column = columns.all[Math.floor((at - down.length) / values.length)]!;
          const channel = values[(at - down.length) % values.length]!;
          return [
            {
              from: at,
              to: at,
              rows: held,
              fields: () => [
                ...down.map(({ heading }, level) => ({ title: heading, text: lines.all[index]!.texts[level]! })),
                ...across.map(({ heading }, level) => ({ title: heading, text: column.texts[level]! })),
                { title: channel.heading, text },
              ],
            },
          ];
        }),
    });
    return {
      legend: { title: null, entries: [], ramp: null },
      tables: reader.tables([...down, ...across, ...values]),
      cells: () => ({ head, headings: down.length, aligns, lines: lines.all.map((_, index) => line(index)) }),
      draw: (height) => table.draw(height),
      naturalHeight: () => table.naturalHeight(),
    };
  },
};

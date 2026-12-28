/** Rows as things and the links between them. A thing is one wherever it is named, as a source or a target. */

import type { ChannelValue, Declared } from "./chart-input.js";
import { added, type ScaleName } from "./chart-failure.js";
import { amountAt, fieldOf, formatOf, missing, type FigureChannel, type FigureReader } from "./figure-reader.js";
import type { ValueField } from "./value-field.js";

export interface Thing {
  readonly name: string;
  readonly rows: number[];
  /** What the rows naming it call it: the channel it is first read from. */
  readonly named: ValueField;
}

/** Every row between the same two, together. */
export interface Link {
  readonly source: number;
  readonly target: number;
  readonly rows: number[];
  amount: number;
}

export interface LinkedThings {
  readonly things: readonly Thing[];
  readonly links: readonly Link[];
  readonly channels: readonly FigureChannel[];
  readonly value: FigureChannel | undefined;
  fieldsOf(link: Link): readonly ValueField[];
}

/** `directed`: from a source to a target is another link than back. A row naming one end alone names a thing without a link. */
export function readLinks(reader: FigureReader, chart: Declared, scale: ScaleName, directed: boolean): LinkedThings {
  const source = reader.channel("source", chart.source as ChannelValue);
  const target = reader.channel("target", chart.target as ChannelValue);
  const value = chart.value === undefined ? undefined : reader.channel("value", chart.value as ChannelValue, formatOf(chart));
  const places = new Map<string, number>();
  const things: Thing[] = [];
  const links = new Map<string, Link>();
  for (const row of reader.rows) {
    const amount = value === undefined ? 1 : amountAt(value, row, scale);
    if (amount === undefined) continue;
    const ends = [source, target].map((channel) => {
      const at = channel.at(row);
      if (missing(at)) return undefined;
      const key = String(at);
      let place = places.get(key);
      if (place === undefined) {
        place = things.push({ name: channel.write(at), rows: [], named: fieldOf(channel, at) }) - 1;
        places.set(key, place);
      }
      const { rows } = things[place]!;
      if (rows.at(-1) !== row) rows.push(row);
      return place;
    });
    const [from, to] = ends;
    if (from === undefined || to === undefined) continue;
    const id = directed || from <= to ? `${from} ${to}` : `${to} ${from}`;
    const link = links.get(id);
    if (link === undefined) links.set(id, { source: from, target: to, rows: [row], amount });
    else {
      link.rows.push(row);
      link.amount = added(link.amount, amount, "value", scale);
    }
  }
  return {
    things,
    links: [...links.values()],
    channels: [source, target, ...(value === undefined ? [] : [value])],
    value,
    fieldsOf: ({ rows, amount }) => [
      fieldOf(source, source.at(rows[0]!)),
      fieldOf(target, target.at(rows[0]!)),
      ...(value === undefined ? [] : [fieldOf(value, amount)]),
    ],
  };
}

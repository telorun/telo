/** Rows as a hierarchy: one branch per name of each level, holding what is beneath it. */

import type { ChartInput, ChannelValue } from "./chart-input.js";
import type { ChartLegend } from "./chart-legend.js";
import { amountAt, fieldOf, formatOf, missing, type FigureChannel, type FigureReader } from "./figure-reader.js";
import { added, type ScaleName } from "./chart-failure.js";
import type { ValueField } from "./value-field.js";

export interface Branch {
  readonly depth: number;
  readonly name: string;
  /** Of the outermost branch it is in. */
  readonly series: string;
  readonly color: string;
  readonly rows: number[];
  /** All beneath it, and what rows naming no further level add to it. */
  total: number;
  readonly children: Branch[];
}

export interface Hierarchy {
  /** The outermost branches with an amount, those hidden left out. */
  readonly branches: readonly Branch[];
  readonly total: number;
  readonly levels: readonly FigureChannel[];
  readonly value: FigureChannel;
  readonly legend: ChartLegend;
  fieldsOf(branch: Branch): readonly ValueField[];
}

export function readHierarchy(reader: FigureReader, { chart, theme, hidden = [] }: ChartInput, scale: ScaleName): Hierarchy {
  const value = reader.channel("value", chart.value as ChannelValue, formatOf(chart));
  const levels = (chart.levels as readonly ChannelValue[]).map((level) => reader.channel("level", level));
  const outermost = new Map<string, Branch>();
  const beneath = new Map<Branch, Map<string, Branch>>();
  for (const row of reader.rows) {
    const amount = amountAt(value, row, scale);
    if (amount === undefined) continue;
    let siblings = outermost;
    let above: Branch | undefined;
    for (const [depth, level] of levels.entries()) {
      const at = level.at(row);
      // A row naming no further level is of the branch it got to.
      if (missing(at)) break;
      const key = String(at);
      let branch = siblings.get(key);
      if (branch === undefined) {
        branch = { depth, name: level.write(at), series: above?.series ?? key, color: above?.color ?? theme.palette[outermost.size % theme.palette.length]!, rows: [], total: 0, children: [] };
        siblings.set(key, branch);
        above?.children.push(branch);
        beneath.set(branch, new Map());
      }
      branch.rows.push(row);
      branch.total = added(branch.total, amount, "value", scale);
      siblings = beneath.get(branch)!;
      above = branch;
    }
  }
  const all = [...outermost.values()];
  const branches = all.filter(({ series, total }) => total > 0 && !hidden.includes(series));
  const whole = branches.reduce((sum, { total }) => added(sum, total, "value", scale), 0);
  return {
    branches,
    total: whole,
    levels,
    value,
    legend: {
      title: levels[0]!.title ?? null,
      entries: all.map(({ series, name, color, total }) => ({ series, label: name, color, value: value.write(total), hidden: hidden.includes(series) })),
      ramp: null,
    },
    fieldsOf: ({ depth, rows, total }) => {
      const written = fieldOf(value, total);
      return [
        ...levels.slice(0, depth + 1).map((level) => fieldOf(level, level.at(rows[0]!))),
        { ...written, text: `${written.text} (${reader.percent(total / whole)})` },
      ];
    },
  };
}

/** Which colour stands for what: as data for a renderer that offers it as controls, and drawn beside the plot. */

import { baselineDrop, lineHeight } from "./chart-frame.js";
import type { LegendRamp } from "./color-scale.js";
import type { ChartTheme, SceneNode } from "./scene-contract.js";
import { rounded, type Rectangle } from "./scene-geometry.js";
import type { TextWidths } from "./text-widths.js";
import { shareOf, valueAt } from "./value-share.js";

export interface LegendEntry {
  /** What `hidden` names it by; null where it is a band of values, which cannot be hidden. */
  readonly series: string | null;
  readonly label: string;
  readonly color: string;
  /** The amount behind it, where a slice is all there is to read it from. */
  readonly value?: string;
  readonly hidden: boolean;
}

export interface ChartLegend {
  readonly title: string | null;
  readonly entries: readonly LegendEntry[];
  /** The colours of a scale of amounts, with the values written where they change. */
  readonly ramp: readonly { readonly label: string; readonly color: string }[] | null;
}

export type LegendPlace = "right" | "bottom" | "none";

export const SWATCH = 10;
export const SWATCH_GAP = 6;
const ENTRY_GAP = 16;
const RAMP_LENGTH = 120;
const RAMP_STEPS = 24;
/** A long name costs the legend its room, not the chart. */
const WIDEST = 0.4;
/** Nor do many of them below the plot take its height, the gap over them counted in. */
const HIGHEST = 0.3;
/** Between the plot and a legend below it. */
const ABOVE = ENTRY_GAP / 2;

const more = (count: number): string => `+${count}`;
const written = ({ label, value }: LegendEntry): string => (value === undefined ? label : `${label}  ${value}`);

export function askLegend({ title, entries, ramp }: ChartLegend, texts: TextWidths): void {
  if (title !== null) texts.ask(title, 600);
  for (const entry of entries) texts.ask(written(entry));
  if (entries.length > 1) texts.ask(more(entries.length));
  for (const stop of ramp ?? []) texts.ask(stop.label);
}

/**
 * The legend drawn at one side of the area, and what it leaves of it. Entries there is no room for are
 * left out, those last in order, and `+3` stands in their place, so that nobody takes the rest for all
 * of them. One below takes no more than its share of the height, or than the chart has to spare.
 */
export function placeLegend(
  legend: ChartLegend,
  ramp: LegendRamp | undefined,
  place: LegendPlace,
  area: Rectangle,
  theme: ChartTheme,
  texts: TextWidths,
  spare = 0,
): { readonly nodes: readonly SceneNode[]; readonly rest: Rectangle } {
  if (place === "none" || (legend.entries.length === 0 && legend.ramp === null)) return { nodes: [], rest: area };
  const line = lineHeight(theme);
  const drop = line / 2 + baselineDrop(theme);
  const heading = legend.title === null ? 0 : line * 1.2;
  const children: SceneNode[] = [];
  const title = (x: number, y: number, room: number): void => {
    const text = legend.title === null ? "" : texts.fit(legend.title, room, 600);
    if (text !== "") children.push({ type: "text", text, x: rounded(x), y: rounded(y + drop), weight: 600, fill: theme.text });
  };
  const entryAt = (entry: LegendEntry, x: number, y: number, room: number): void => {
    children.push({
      type: "group",
      part: "legend-entry",
      ...(entry.series === null ? {} : { series: entry.series }),
      children: [
        { type: "rectangle", x: rounded(x), y: rounded(y + (line - SWATCH) / 2), width: SWATCH, height: SWATCH, fill: entry.color, ...(entry.hidden ? { opacity: 0.3 } : {}) },
        { type: "text", text: texts.fit(written(entry), room), x: rounded(x + SWATCH + SWATCH_GAP), y: rounded(y + drop), fill: entry.hidden ? theme.mutedText : theme.text },
      ],
    });
  };
  const moreAt = (count: number, x: number, y: number): void => {
    children.push({ type: "text", text: more(count), x: rounded(x), y: rounded(y + drop), fill: theme.mutedText });
  };
  const rampAt = (x: number, y: number, length: number): void => {
    const { stops, at } = ramp!;
    const low = stops[0]!.value;
    const high = stops.at(-1)!.value;
    for (let step = 0; step < RAMP_STEPS; step++) {
      const from = rounded(x + (length * step) / RAMP_STEPS);
      const to = rounded(x + (length * (step + 1)) / RAMP_STEPS);
      children.push({ type: "rectangle", x: from, y: rounded(y + (line - SWATCH) / 2), width: rounded(to - from), height: SWATCH, fill: at(valueAt(step / (RAMP_STEPS - 1), low, high)) });
    }
    legend.ramp!.forEach(({ label }, index) => {
      const share = high === low ? 0.5 : shareOf(stops[index]!.value, low, high);
      const anchor = share === 0 ? "start" : share === 1 ? "end" : "middle";
      children.push({ type: "text", text: label, x: rounded(x + length * share), y: rounded(y + line + drop), anchor, fill: theme.mutedText });
    });
  };
  const group: SceneNode = { type: "group", part: "legend", children };

  if (place === "right") {
    const widest = Math.max(
      texts.widest(legend.title === null ? [] : [legend.title], 600),
      legend.entries.length === 0 ? 0 : SWATCH + SWATCH_GAP + texts.widest(legend.entries.map(written)),
      legend.ramp === null ? 0 : RAMP_LENGTH,
    );
    const width = Math.min(widest, area.width * WIDEST);
    const x = area.x + area.width - width;
    title(x, area.y, width);
    if (legend.ramp !== null) rampAt(x, area.y + heading, width);
    const lines = Math.max(0, Math.floor((area.height - heading) / line));
    const drawn = legend.entries.length <= lines ? legend.entries : legend.entries.slice(0, Math.max(0, lines - 1));
    drawn.forEach((entry, index) => entryAt(entry, x, area.y + heading + index * line, width - SWATCH - SWATCH_GAP));
    if (lines > 0 && drawn.length < legend.entries.length) moreAt(legend.entries.length - drawn.length, x, area.y + heading + drawn.length * line);
    return { nodes: [group], rest: { ...area, width: Math.max(0, area.width - width - ENTRY_GAP) } };
  }

  const rows: { entry: LegendEntry; x: number; width: number }[][] = [];
  let used = Number.POSITIVE_INFINITY;
  for (const entry of legend.entries) {
    const width = Math.min(area.width, SWATCH + SWATCH_GAP + texts.width(written(entry)));
    if (used + width > area.width) {
      rows.push([]);
      used = 0;
    }
    rows.at(-1)!.push({ entry, x: used, width });
    used += width + ENTRY_GAP;
  }
  const room = Math.max(area.height * HIGHEST, spare);
  // One line however little room there is, so that something says what the colours are.
  const lines = Math.max(1, Math.floor((room - ABOVE - heading) / line + 1e-6));
  let leftOut = rows.splice(lines).flat().length;
  if (leftOut > 0) {
    // The count stands after the last entry of the last line, in place of those it needs the room of.
    const last = rows.at(-1)!;
    const end = area.width - ENTRY_GAP - texts.width(more(legend.entries.length));
    while (last.length > 1 && last.at(-1)!.x + last.at(-1)!.width > end) {
      last.pop();
      leftOut++;
    }
    last[0] = { ...last[0]!, width: Math.max(0, Math.min(last[0]!.width, end)) };
  }
  const height = heading + (legend.ramp === null ? rows.length : 2) * line;
  const y = area.y + area.height - height;
  title(area.x, y, area.width);
  if (legend.ramp !== null) rampAt(area.x, y + heading, Math.min(RAMP_LENGTH, area.width));
  rows.forEach((row, index) => {
    for (const { entry, x, width } of row) entryAt(entry, area.x + x, y + heading + index * line, width - SWATCH - SWATCH_GAP);
  });
  if (leftOut > 0) {
    const { x, width } = rows.at(-1)!.at(-1)!;
    moreAt(leftOut, area.x + x + width + ENTRY_GAP, y + heading + (rows.length - 1) * line);
  }
  return { nodes: [group], rest: { ...area, height: Math.max(0, area.height - height - ABOVE) } };
}

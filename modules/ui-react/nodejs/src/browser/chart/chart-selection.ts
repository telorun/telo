import type { ChartScene, ChartSelection } from "@telorun/visualization";

export type IntervalSelection = Extract<ChartSelection, { type: "interval" }>;
type Rectangle = ChartScene["panels"][number];
export type Channel = "x" | "y";

/** What a parameter holds of a value. */
export const written = (value: unknown): string => (typeof value === "string" ? value : JSON.stringify(value));

/** An address's query with each parameter of `values` set, or for null left out — or empty where it is one of `emptied`, whose absence would be a value. */
export function withParameters(search: string, values: Readonly<Record<string, unknown>>, emptied: ReadonlySet<string> = new Set()): string {
  const params = new URLSearchParams(search);
  for (const [name, value] of Object.entries(values)) {
    params.delete(name);
    if (value !== null) params.set(name, written(value));
    else if (emptied.has(name)) params.set(name, "");
  }
  const query = params.toString();
  return query === "" ? "" : `?${query}`;
}

/** The address's parameters with each one it does not hold as the page's forms start it. */
export function inForce(params: URLSearchParams, starting: URLSearchParams): URLSearchParams {
  const all = new URLSearchParams(params);
  for (const [name, value] of starting) if (!params.has(name)) all.append(name, value);
  return all;
}

/** What pressing a datum writes: its values, or nothing where they are in force already; undefined where a press writes nothing. */
export function pressed(selection: Readonly<Record<string, unknown>>, params: URLSearchParams): Record<string, unknown> | undefined {
  const values = Object.entries(selection);
  if (values.length === 0) return undefined;
  const held = values.every(([name, value]) => params.get(name) === written(value));
  return Object.fromEntries(values.map(([name, value]) => [name, held ? null : value]));
}

/** The data the parameters select, or undefined where it selects none of them, so none is faded. */
export function selectedData(scene: ChartScene, params: URLSearchParams): ReadonlySet<number> | undefined {
  const points = scene.selections.filter((each) => each.type === "point" && params.has(each.parameter));
  if (points.length === 0) return undefined;
  const selected = new Set<number>();
  scene.data.forEach(({ selection }, index) => {
    const own = Object.entries(selection);
    if (own.length > 0 && own.every(([name, value]) => !params.has(name) || params.get(name) === written(value))) selected.add(index);
  });
  return selected.size === 0 ? undefined : selected;
}

export const intervalOn = (scene: ChartScene, channel?: Channel): IntervalSelection | undefined =>
  scene.selections.find((each): each is IntervalSelection => each.type === "interval" && (channel === undefined || each.channel === channel));

/** A stretch of an axis in pixels, across the panel it was begun in. */
export interface Stretch {
  channel: Channel;
  panel: number;
  from: number;
  to: number;
}

const EDGE = 0.01;

/** What an axis holds at a pixel of a panel, kept within it. */
export function valueAt(scene: ChartScene, panel: number, channel: Channel, at: number): unknown {
  const { x, y, width, height } = scene.panels[panel]!;
  const inside = (value: number, start: number, length: number) => Math.min(start + length - EDGE, Math.max(start + EDGE, value));
  const point = channel === "x" ? [inside(at, x, width), y + height / 2] : [x + width / 2, inside(at, y, height)];
  return scene.pointer(point[0]!, point[1]!)?.values[channel];
}

/** The number behind a value of a continuous axis: an instant's milliseconds, or an amount; undefined on one of categories. */
export function amountOf(value: unknown): number | undefined {
  if (typeof value === "number") return value;
  const instant = typeof value === "string" && /^\d{4}-\d\d-\d\d(T|$)/.test(value) ? Date.parse(value) : Number.NaN;
  return Number.isNaN(instant) ? undefined : instant;
}

/** The parameters a brushed stretch writes, the smaller end first on an axis of amounts; undefined for one of no length. */
export function brushed(scene: ChartScene, { from, to }: IntervalSelection, stretch: Stretch): Record<string, unknown> | undefined {
  const [start, end] = [Math.min(stretch.from, stretch.to), Math.max(stretch.from, stretch.to)];
  const ends = [start, end].map((at) => valueAt(scene, stretch.panel, stretch.channel, at));
  if (start === end || ends.some((value) => value === undefined || value === null)) return undefined;
  const [first, last] = ends.map(amountOf);
  if (first !== undefined && last !== undefined && first > last) ends.reverse();
  return { [from]: ends[0], [to]: ends[1] };
}

/** The parameters a range `factor` times as long as the one selected, or as the axis, writes around `centre`: null for each where it takes in the whole axis. */
export function zoomed(scene: ChartScene, selection: IntervalSelection, selected: Rectangle | undefined, factor: number, centre: { x: number; y: number }): Record<string, unknown> | undefined {
  const { channel, from, to } = selection;
  const panel = Math.max(0, scene.panels.findIndex(({ x, y, width, height }) => centre.x >= x && centre.x <= x + width && centre.y >= y && centre.y <= y + height));
  const area = scene.panels[panel];
  if (!area) return undefined;
  const across = channel === "x";
  const [start, length] = across ? [area.x, area.width] : [area.y, area.height];
  const half = ((across ? selected?.width : selected?.height) ?? length) * (factor / 2);
  if (half * 2 >= length) return { [from]: null, [to]: null };
  const middle = Math.min(start + length - half, Math.max(start + half, centre[channel]));
  return brushed(scene, selection, { channel, panel, from: middle - half, to: middle + half });
}

/** What a text of an address stands for on an axis: the amount of one of numbers, itself on one of time or categories; undefined where it is on neither. */
export function linesAt(scene: ChartScene, channel: Channel, value: string): ReturnType<ChartScene["across"]> {
  if (scene.panels.length === 0) return [];
  const held = valueAt(scene, 0, channel, Number.NEGATIVE_INFINITY);
  if (typeof held === "number") return value.trim() === "" || !Number.isFinite(Number(value)) ? [] : scene.across(channel, Number(value));
  if (amountOf(held) !== undefined && amountOf(value) === undefined) return [];
  return scene.across(channel, value);
}

/** Whether `value` stands for a place of an axis, on the part of it drawn or off it: an amount on one of numbers, an instant or a day on one of time, a category it has. With no axis laid out, an amount or an instant. */
export function placeable(scene: ChartScene | undefined, channel: Channel, value: string | null): boolean {
  if (value === null || value.trim() === "") return false;
  const numeric = Number.isFinite(Number(value));
  if (scene === undefined || scene.panels.length === 0) return numeric || amountOf(value) !== undefined;
  const held = valueAt(scene, 0, channel, Number.NEGATIVE_INFINITY);
  if (typeof held === "number") return numeric;
  return amountOf(held) !== undefined ? amountOf(value) !== undefined : scene.across(channel, value).length > 0;
}

/** The stretches the address selects, where they are less than the whole axis: what a chart its own selection leaves out of draws. */
export function selectedStretches(scene: ChartScene, selection: IntervalSelection, params: URLSearchParams): readonly Rectangle[] {
  const { channel } = selection;
  const ends = [selection.from, selection.to].map((name) => {
    const value = params.get(name);
    const lines = value === null ? [] : linesAt(scene, channel, value);
    return lines.length === scene.panels.length ? lines : undefined;
  });
  const [first, last] = ends;
  if (!first || !last) return [];
  return scene.panels.flatMap((panel, index) => {
    const at = (line: { from: { x: number; y: number } }) => (channel === "x" ? line.from.x : line.from.y);
    const [start, end] = [at(first[index]!), at(last[index]!)].sort((a, b) => a - b) as [number, number];
    const whole = channel === "x" ? panel.width : panel.height;
    if (end - start >= whole - 2) return [];
    return [channel === "x" ? { ...panel, x: start, width: end - start } : { ...panel, y: start, height: end - start }];
  });
}

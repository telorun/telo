/** What a time series chart computes from its data, apart from drawing it. */

export type SeriesFormat = "number" | "percent" | "bytes" | "duration";

/** One series: its labels and its points in time order, a value that is no finite number held as `null`, a gap. */
export interface ChartSeries {
  labels: Record<string, string>;
  points: { t: number; v: number | null }[];
}

export interface TimeRange {
  from: number;
  to: number;
}

/** A value as a number when it is a finite one: a number, an integer in either representation, or text that spells one. `NaN`, `±Inf`, null and anything else are gaps. */
export function finiteValue(value: unknown): number | null {
  const number = typeof value === "number" ? value : typeof value === "bigint" ? Number(value) : typeof value === "string" && value.trim() !== "" ? Number(value) : Number.NaN;
  return Number.isFinite(number) ? number : null;
}

/** The instant of an RFC 3339 text, in milliseconds, or nothing when it is none. */
export function instantOf(value: unknown): number | undefined {
  if (typeof value !== "string") return undefined;
  const at = Date.parse(value);
  return Number.isNaN(at) ? undefined : at;
}

/** The series a value holds, each in time order; a point with no readable time is left out. */
export function readSeries(value: unknown): ChartSeries[] {
  if (!Array.isArray(value)) return [];
  return value.map((entry) => {
    const record = (entry ?? {}) as { labels?: unknown; points?: unknown };
    const labels: Record<string, string> = {};
    if (record.labels !== null && typeof record.labels === "object") {
      for (const [name, text] of Object.entries(record.labels)) labels[name] = String(text);
    }
    const points: ChartSeries["points"] = [];
    for (const point of Array.isArray(record.points) ? record.points : []) {
      const t = instantOf((point as { time?: unknown } | null)?.time);
      if (t !== undefined) points.push({ t, v: finiteValue((point as { value?: unknown }).value) });
    }
    points.sort((a, b) => a.t - b.t);
    return { labels, points };
  });
}

/** A series' labels as `name=value` pairs in name order; empty when it has none. */
export const labelsText = (labels: Record<string, string>): string =>
  Object.keys(labels)
    .sort()
    .map((name) => `${name}=${labels[name]}`)
    .join(", ");

/** The earliest and latest instant any series holds a point at, or nothing when none does. */
export function extentOf(series: readonly ChartSeries[]): TimeRange | undefined {
  let from = Infinity;
  let to = -Infinity;
  for (const each of series) {
    if (each.points.length === 0) continue;
    from = Math.min(from, each.points[0].t);
    to = Math.max(to, each.points[each.points.length - 1].t);
  }
  return from <= to ? { from, to } : undefined;
}

/** Whether any series holds a finite value inside the range. */
export const hasValues = (series: readonly ChartSeries[], range: TimeRange): boolean =>
  series.some((each) => each.points.some((point) => point.v !== null && point.t >= range.from && point.t <= range.to));

/** The runs of consecutive points holding a value: a gap ends a run. */
export function runsOf(points: readonly { t: number; v: number | null }[]): { t: number; v: number }[][] {
  const runs: { t: number; v: number }[][] = [];
  let run: { t: number; v: number }[] = [];
  for (const point of points) {
    if (point.v === null) {
      if (run.length > 0) runs.push(run);
      run = [];
    } else run.push({ t: point.t, v: point.v });
  }
  if (run.length > 0) runs.push(run);
  return runs;
}

/** Every series' points with the visible series before it added on, for a stacked chart: a value is added at the instants both hold a point, and a gap stays a gap. */
export function stacked(series: readonly ChartSeries[]): ChartSeries[] {
  const totals = new Map<number, number>();
  return series.map((each) => ({
    labels: each.labels,
    points: each.points.map((point) => {
      if (point.v === null) return point;
      const total = (totals.get(point.t) ?? 0) + point.v;
      totals.set(point.t, total);
      return { t: point.t, v: total };
    }),
  }));
}

/** About `count` ticks at round steps covering `min` to `max`. */
export function niceTicks(min: number, max: number, count = 5): number[] {
  if (min === max) {
    const pad = min === 0 ? 1 : Math.abs(min) * 0.1;
    return niceTicks(min - pad, max + pad, count);
  }
  const raw = (max - min) / Math.max(1, count - 1);
  const magnitude = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((factor) => factor * magnitude).find((candidate) => candidate >= raw) ?? raw;
  const first = Math.floor(min / step) * step;
  const ticks: number[] = [];
  for (let at = first; at < max + step * 0.999; at += step) ticks.push(Number(at.toPrecision(12)));
  return ticks;
}

const BYTE_UNITS = ["B", "KiB", "MiB", "GiB", "TiB", "PiB"];
const DURATIONS: { unit: Intl.NumberFormatOptions["unit"]; seconds: number }[] = [
  { unit: "millisecond", seconds: 0.001 },
  { unit: "second", seconds: 1 },
  { unit: "minute", seconds: 60 },
  { unit: "hour", seconds: 3600 },
  { unit: "day", seconds: 86_400 },
];

const locales = (lang: string): string[] | undefined => (lang === "und" ? undefined : [lang]);

/** A value written in its format in the viewer's language; `scale` is the magnitude the axis is written against, so every tick shares one unit. */
export function formatValue(value: number, format: SeriesFormat, lang: string, scale: number = Math.abs(value)): string {
  const where = locales(lang);
  if (format === "percent") return new Intl.NumberFormat(where, { style: "percent", maximumFractionDigits: 2 }).format(value);
  if (format === "bytes") {
    let index = 0;
    while (index < BYTE_UNITS.length - 1 && scale >= 1024 ** (index + 1)) index += 1;
    return `${new Intl.NumberFormat(where, { maximumFractionDigits: 2 }).format(value / 1024 ** index)} ${BYTE_UNITS[index]}`;
  }
  if (format === "duration") {
    const chosen = [...DURATIONS].reverse().find((entry) => scale >= entry.seconds) ?? DURATIONS[0];
    return new Intl.NumberFormat(where, { style: "unit", unit: chosen.unit, unitDisplay: "narrow", maximumFractionDigits: 2 }).format(value / chosen.seconds);
  }
  return new Intl.NumberFormat(where, { notation: Math.abs(scale) >= 10_000 ? "compact" : "standard", maximumFractionDigits: 2 }).format(value);
}

/** An axis label for an instant, as fine as the range shown needs. */
export function tickFormat(range: TimeRange, lang: string, timeZone: string | undefined): (at: number) => string {
  const span = range.to - range.from;
  const day = 86_400_000;
  const options: Intl.DateTimeFormatOptions =
    span <= 2 * day ? { timeStyle: "short", timeZone } : span <= 60 * day ? { month: "short", day: "numeric", ...(span <= 7 * day ? { hour: "numeric", minute: "numeric" } : {}), timeZone } : { dateStyle: "medium", timeZone };
  const format = new Intl.DateTimeFormat(locales(lang), options);
  return (at) => format.format(new Date(at));
}

/** An instant as the readout writes it, with its seconds, in the viewer's zone. */
export const readoutTime = (at: number, lang: string, timeZone: string | undefined): string =>
  new Intl.DateTimeFormat(locales(lang), { dateStyle: "medium", timeStyle: "medium", timeZone }).format(new Date(at));

/** The distinct instants any of the series holds a point at inside the range, in order. */
export function instantsIn(series: readonly ChartSeries[], range: TimeRange): number[] {
  const seen = new Set<number>();
  for (const each of series) for (const point of each.points) if (point.t >= range.from && point.t <= range.to) seen.add(point.t);
  return [...seen].sort((a, b) => a - b);
}

/** The instant of `instants` nearest `at`; `instants` is in order and not empty. */
export function nearestInstant(instants: readonly number[], at: number): number {
  let low = 0;
  let high = instants.length - 1;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (instants[middle] < at) low = middle + 1;
    else high = middle;
  }
  const after = instants[low];
  const before = instants[Math.max(0, low - 1)];
  return Math.abs(before - at) <= Math.abs(after - at) ? before : after;
}

/** A series' value at an instant it holds a point at: `null` for a gap and for no point. */
export const valueAt = (each: ChartSeries, at: number): number | null => each.points.find((point) => point.t === at)?.v ?? null;

/** The range between two fractions of `range`, ordered; nothing when it holds no time. */
export function rangeBetween(range: TimeRange, a: number, b: number): TimeRange | undefined {
  const from = Math.round(range.from + (range.to - range.from) * Math.min(a, b));
  const to = Math.round(range.from + (range.to - range.from) * Math.max(a, b));
  return to > from ? { from, to } : undefined;
}

/** `range` made `factor` times as long around `centre`, kept inside `whole`; the whole range itself when it would not be inside it. */
export function scaledAround(range: TimeRange, centre: number, factor: number, whole: TimeRange): TimeRange {
  const span = (range.to - range.from) * factor;
  if (span >= whole.to - whole.from) return whole;
  const from = Math.min(Math.max(centre - span / 2, whole.from), whole.to - span);
  return { from: Math.round(from), to: Math.round(from + span) };
}

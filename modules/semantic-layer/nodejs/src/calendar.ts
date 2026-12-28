import { civilTimeIn, daysInMonth, instantOfCivilTime } from "@telorun/cel";
import { FIRST_INSTANT } from "./supported-years.js";

/** The units a time is cut into, finest first. */
export const GRAINS = ["minute", "hour", "day", "week", "month", "quarter", "year"] as const;
export type Grain = (typeof GRAINS)[number];

export type WeekStart = "monday" | "saturday" | "sunday";

/** How far back a compared period lies. */
export interface Offset {
  unit: Grain;
  count: number;
}

export const DAY_MS = 86_400_000;
const ELAPSED_MS = { minute: 60_000, hour: 3_600_000 } as const;
const MONTHS = { month: 1, quarter: 3, year: 12 } as const;
/** The weekday of 1970-01-01, a Thursday, counted from each day a week may start on. */
const EPOCH_WEEKDAY: Record<WeekStart, number> = { monday: 3, saturday: 5, sunday: 4 };

const isElapsed = (unit: Grain): unit is "minute" | "hour" => unit === "minute" || unit === "hour";
const modulo = (value: number, by: number) => ((value % by) + by) % by;

/** A calendar date as its days since 1970-01-01. */
type CalendarDate = number;

const dateOf = (year: number, month: number, day: number): CalendarDate => {
  const date = new Date(0);
  date.setUTCFullYear(year, month - 1, day);
  return Math.floor(date.getTime() / DAY_MS);
};

const partsOf = (date: CalendarDate) => {
  const at = new Date(date * DAY_MS);
  return { year: at.getUTCFullYear(), month: at.getUTCMonth() + 1, day: at.getUTCDate() };
};

/** The wall clock of an instant, as milliseconds of a UTC clock showing it. */
function wallClock(instant: number, zone: string): number {
  if (zone === "UTC") return instant;
  const { year, month, day, hour, minute, second } = civilTimeIn(instant, zone);
  return dateOf(year, month, day) * DAY_MS + ((hour * 60 + minute) * 60 + second) * 1000 + modulo(instant, 1000);
}

const offsetAt = (instant: number, zone: string) => wallClock(instant, zone) - instant;

/** The first instant past `before` at which `holds`, which is true at `at` and stays true once it is. */
function firstInstant(before: number, at: number, holds: (instant: number) => boolean): number {
  while (at - before > 1) {
    const middle = before + Math.floor((at - before) / 2);
    if (holds(middle)) at = middle;
    else before = middle;
  }
  return at;
}

export const dateIn = (instant: number, zone: string): CalendarDate => Math.floor(wallClock(instant, zone) / DAY_MS);

/** Where a day starts in a zone: the earliest instant whose local date is that day or later. */
export function dayStart(date: CalendarDate, zone: string): number {
  if (zone === "UTC") return date * DAY_MS;
  const midnight = instantOfCivilTime({ ...partsOf(date), hour: 0, minute: 0, second: 0 }, zone);
  if (wallClock(midnight, zone) === date * DAY_MS) return midnight;
  // The clock skips this midnight, so the day starts where the skipped span ends.
  return firstInstant(midnight - 2 * DAY_MS, midnight, (instant) => dateIn(instant, zone) >= date);
}

/** A date moved by whole units; `clamped` where the month lacks its day, which becomes the month's last. */
function moveDate(date: CalendarDate, unit: Exclude<Grain, "minute" | "hour">, count: number) {
  if (unit === "day" || unit === "week") return { date: date + count * (unit === "week" ? 7 : 1), clamped: false };
  const { year, month, day } = partsOf(date);
  const months = year * 12 + (month - 1) + count * MONTHS[unit];
  const target = { year: Math.floor(months / 12), month: modulo(months, 12) + 1 };
  const last = daysInMonth(target.year, target.month);
  return { date: dateOf(target.year, target.month, Math.min(day, last)), clamped: day > last };
}

/** The first day of the week, month, quarter or year a date lies in. */
function firstDateOf(date: CalendarDate, grain: Exclude<Grain, "minute" | "hour">, weekStart: WeekStart): CalendarDate {
  if (grain === "day") return date;
  if (grain === "week") return date - modulo(date + EPOCH_WEEKDAY[weekStart], 7);
  const { year, month } = partsOf(date);
  const months = MONTHS[grain];
  return dateOf(year, month - ((month - 1) % months), 1);
}

/** The latest instant up to `instant` whose wall clock reads a whole minute or hour. */
function wholeAtOrBefore(instant: number, step: number, zone: string): number {
  const offset = offsetAt(instant, zone);
  const whole = instant - modulo(instant + offset, step);
  if (whole === instant || offsetAt(whole, zone) === offset) return whole;
  const change = firstInstant(whole, instant, (at) => offsetAt(at, zone) === offset);
  return wholeAtOrBefore(change - 1, step, zone);
}

/** The next instant whose wall clock reads a whole minute or hour. */
function wholeAfter(instant: number, step: number, zone: string): number {
  const offset = offsetAt(instant, zone);
  const whole = instant + step - modulo(instant + offset, step);
  const later = offsetAt(whole, zone);
  if (later === offset) return whole;
  const change = firstInstant(instant, whole, (at) => offsetAt(at, zone) === later);
  return change + modulo(-(change + later), step);
}

/**
 * Where the buckets of a period `[from, until)` lie: each start, then where the last one ends.
 * Undefined once there are more than `most`. An empty period has none.
 */
export function bucketBoundaries(
  { from, until }: { from: number; until: number },
  grain: Grain,
  { timeZone, weekStart }: { timeZone: string; weekStart: WeekStart },
  most: number,
): number[] | undefined {
  if (from >= until) return [];
  let start: number;
  let next: (start: number) => number;
  if (isElapsed(grain)) {
    const step = ELAPSED_MS[grain];
    start = wholeAtOrBefore(from, step, timeZone);
    next = (at) => wholeAfter(at, step, timeZone);
  } else {
    let date = firstDateOf(dateIn(from, timeZone), grain, weekStart);
    start = dayStart(date, timeZone);
    next = () => dayStart((date = moveDate(date, grain, 1).date), timeZone);
  }
  const boundaries = [start];
  for (;;) {
    let end = next(boundaries[boundaries.length - 1]);
    // A day the zone skipped entirely starts where the next one does.
    while (end <= boundaries[boundaries.length - 1]) end = next(end);
    // Of two midnights the later one's hours belong to the day already begun.
    if (boundaries.length === 1 && end <= from) boundaries[0] = end;
    else boundaries.push(end);
    if (end >= until) return boundaries;
    if (boundaries.length > most) return undefined;
  }
}

/** The bucket an instant lies in. */
export function bucketOf(instant: number, grain: Grain, calendar: { timeZone: string; weekStart: WeekStart }): { start: number; end: number } {
  const [start, end] = bucketBoundaries({ from: instant, until: instant + 1 }, grain, calendar, 1)!;
  return { start, end };
}

/** The finest grain giving at most `most` buckets, or `year`. A day is never cut finer. */
export function finestGrain(
  period: { from: number; until: number },
  calendar: { timeZone: string; weekStart: WeekStart },
  most: number,
  ofDays: boolean,
): Grain {
  const shortest = { minute: 60_000, hour: 3_600_000, day: 0.9 * DAY_MS, week: 6.9 * DAY_MS, month: 27 * DAY_MS, quarter: 89 * DAY_MS, year: 364 * DAY_MS };
  for (const grain of GRAINS) {
    if (ofDays && isElapsed(grain)) continue;
    const longest = isElapsed(grain) ? 2 * shortest[grain] : 1.2 * shortest[grain];
    if ((period.until - period.from) / longest > most) continue;
    if (bucketBoundaries(period, grain, calendar, most) !== undefined) return grain;
  }
  return "year";
}

/** Where a period or a bucket starting at `instant` started, `offset` earlier. */
export const movedStart = (instant: number, offset: Offset, zone: string) => moveBack(instant, offset, zone, "start");

/** Where a period ending before `instant` ended, `offset` earlier: on a day the month lacks, at the month's end. */
export const movedEnd = (instant: number, offset: Offset, zone: string) => moveBack(instant, offset, zone, "end");

function moveBack(instant: number, { unit, count }: Offset, zone: string, side: "start" | "end"): number {
  if (isElapsed(unit)) return instant - count * ELAPSED_MS[unit];
  const date = dateIn(instant, zone);
  const moved = moveDate(date, unit, -count);
  // Before the first day any zone can have in year 1, or before what a date can count.
  if (!(moved.date >= FIRST_INSTANT / DAY_MS - 1)) return FIRST_INSTANT - DAY_MS;
  if (moved.clamped && side === "end") return dayStart(moved.date + 1, zone);
  if (instant === dayStart(date, zone)) return dayStart(moved.date, zone);
  const { hour, minute, second } = civilTimeIn(instant, zone);
  return instantOfCivilTime({ ...partsOf(moved.date), hour, minute, second }, zone) + modulo(instant, 1000);
}

/** Where a bucket of one grain ends that starts at `start`, for a grain of a week or less. */
export function grainEnd(start: number, grain: "minute" | "hour" | "day" | "week", zone: string): number {
  if (isElapsed(grain)) return start + ELAPSED_MS[grain];
  return dayStart(dateIn(start, zone) + (grain === "week" ? 7 : 1), zone);
}

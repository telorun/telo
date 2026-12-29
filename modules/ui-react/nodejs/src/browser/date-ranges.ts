/**
 * Date-range arithmetic over calendar days, and over instants where a preset is
 * finer than a day, the renderer's twin of `ui`'s
 * reference: a preset's bounds resolved against the page's server clock in the
 * delivered time zone, what makes a preset unavailable, week numbers, stepping,
 * the first instant of a day, and how a held range is written down and read
 * back. It reads no clock and no zone of its own — the instant and the zone are
 * arguments. `ui`'s `conformance/date-ranges.json` pins every rule.
 */

export type DayPeriod = "day" | "week" | "month" | "quarter" | "halfYear" | "year";
export type Period = "minute" | "hour" | DayPeriod;
export type WeekStart = "monday" | "saturday" | "sunday";
export type LengthUnit = "day" | "week" | "month" | "quarter" | "year";
/** A calendar day, `YYYY-MM-DD`. */
export type Day = string;
/** The period holding now, moved by `offset` periods (0 when omitted). */
export interface PeriodBound {
  period: Period;
  offset?: number;
}
/** A literal day, or a period; absent or null is an open end. */
export type Bound = Day | PeriodBound;
export interface DateRangePreset {
  name: string;
  from?: Bound | null;
  to?: Bound | null;
}
/** A range of days; a null end is open. */
export interface DayRange {
  from: Day | null;
  to: Day | null;
}
/** A range of time, `to` the first instant after it; a null end is open. */
export interface InstantRange {
  from: string | null;
  to: string | null;
}
/** What a control holds: a preset's name, or an absolute range — two days, or two instants. */
export type HeldRange = string | DayRange | InstantRange;
/** The page's server clock and the zone a range is resolved in. */
export interface RangeMoment {
  now: string | number;
  timeZone: string;
}
export interface RangeLength {
  unit: LengthUnit;
  count: number;
}
/** Why a preset cannot be chosen: longer than the control allows, an end left
 *  open that the property requires, or no time at all. */
export type PresetUnavailable = "tooLong" | "openEnded" | "empty";

const DAY_MS = 86_400_000;
const FINE_MS = { minute: 60_000, hour: 3_600_000 };
const MONTHS: Record<Exclude<DayPeriod, "day" | "week">, number> = { month: 1, quarter: 3, halfYear: 6, year: 12 };
const PERIODS_LARGEST_FIRST: DayPeriod[] = ["year", "halfYear", "quarter", "month", "week", "day"];
const WEEK_START_DAY: Record<WeekStart, number> = { sunday: 0, monday: 1, saturday: 6 };

const pad = (value: number, width = 2) => String(value).padStart(width, "0");

/** Whether text is a calendar day that exists. */
export function isDay(text: unknown): text is Day {
  if (typeof text !== "string") return false;
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text);
  if (!match) return false;
  const [year, month, date] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const at = new Date(Date.UTC(year, month - 1, date));
  return at.getUTCFullYear() === year && at.getUTCMonth() === month - 1 && at.getUTCDate() === date;
}

/** Days since 1970-01-01. */
const ordinal = (day: Day): number => Date.UTC(Number(day.slice(0, 4)), Number(day.slice(5, 7)) - 1, Number(day.slice(8, 10))) / DAY_MS;
const dayAt = (days: number): Day => {
  const at = new Date(days * DAY_MS);
  return `${pad(at.getUTCFullYear(), 4)}-${pad(at.getUTCMonth() + 1)}-${pad(at.getUTCDate())}`;
};
const ymd = (year: number, month: number, date: number): Day => dayAt(Date.UTC(year, month, date) / DAY_MS);
const parts = (day: Day) => ({ year: Number(day.slice(0, 4)), month: Number(day.slice(5, 7)) - 1, date: Number(day.slice(8, 10)) });

/** The first day of the period holding `day`. */
export function periodStart(day: Day, period: DayPeriod, weekStart: WeekStart): Day {
  if (period === "day") return day;
  if (period === "week") {
    const days = ordinal(day);
    const weekday = new Date(days * DAY_MS).getUTCDay();
    return dayAt(days - ((weekday - WEEK_START_DAY[weekStart] + 7) % 7));
  }
  const { year, month } = parts(day);
  const size = MONTHS[period];
  return ymd(year, Math.floor(month / size) * size, 1);
}

/** The first day of the period `count` periods after the one starting on `start`. */
function shiftStart(start: Day, period: DayPeriod, count: number): Day {
  if (period === "day") return dayAt(ordinal(start) + count);
  if (period === "week") return dayAt(ordinal(start) + 7 * count);
  const { year, month } = parts(start);
  return ymd(year, month + MONTHS[period] * count, 1);
}

/** The last day of the period starting on `start`. */
const endOf = (start: Day, period: DayPeriod): Day => dayAt(ordinal(shiftStart(start, period, 1)) - 1);

/** The last day of the period holding `day`. */
export function periodEnd(day: Day, period: DayPeriod, weekStart: WeekStart): Day {
  return endOf(periodStart(day, period, weekStart), period);
}

const zoneDays = new Map<string, Intl.DateTimeFormat>();
function zoneFormat(timeZone: string): Intl.DateTimeFormat {
  let format = zoneDays.get(timeZone);
  if (!format) {
    format = new Intl.DateTimeFormat("en-US", {
      timeZone,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    });
    zoneDays.set(timeZone, format);
  }
  return format;
}

/** The wall-clock reading of an instant in a zone, as milliseconds of a UTC clock showing it. */
function wallClock(instant: number, timeZone: string): number {
  const read: Record<string, number> = {};
  for (const part of zoneFormat(timeZone).formatToParts(instant)) if (part.type !== "literal") read[part.type] = Number(part.value);
  return Date.UTC(read.year, read.month - 1, read.day, read.hour, read.minute, read.second);
}

/** The wall-clock reading of an instant in a zone to the millisecond, as milliseconds of a UTC clock showing it. */
export function wallReading(instant: number, timeZone: string): number {
  return wallClock(instant, timeZone) + (((instant % 1000) + 1000) % 1000);
}

/** The instant a zone's clock reads `wall` (milliseconds of a UTC clock showing
 *  it): the earlier of two where the clock repeats an hour, and where a
 *  daylight-saving change skips the reading, the instant the clock before the
 *  change would have shown it — as far past the change as the reading is past
 *  the skipped hour's start. */
export function instantAtWall(wall: number, timeZone: string): number {
  const offsetAt = (instant: number) => wallReading(instant, timeZone) - instant;
  const offsets = new Set([offsetAt(wall - DAY_MS), offsetAt(wall), offsetAt(wall + DAY_MS)]);
  const exact = [...offsets].map((offset) => wall - offset).filter((instant) => wallReading(instant, timeZone) === wall);
  return exact.length > 0 ? Math.min(...exact) : wall - offsetAt(wall - DAY_MS);
}

/** The day after `day`. */
export const nextDay = (day: Day): Day => dayAt(ordinal(day) + 1);

/** The day `count` days after `day`, before it when negative. */
export const addDays = (day: Day, count: number): Day => dayAt(ordinal(day) + count);

/** The first day of the month `count` months after the one holding `day`. */
export const monthStart = (day: Day, count = 0): Day => ymd(parts(day).year, parts(day).month + count, 1);

/** The day an instant falls on in a time zone — what "today" is under the page's server clock. */
export function dayIn(instant: string | number, timeZone: string): Day {
  const at = typeof instant === "number" ? instant : Date.parse(instant);
  return dayAt(Math.floor(wallClock(at, timeZone) / DAY_MS));
}

/** The first instant of a day in a time zone, as RFC 3339 in UTC: the earliest
 *  instant whose day there is `day` or later, so a day whose midnight a
 *  daylight-saving change skips starts when its clock does. */
export function dayStartInstant(day: Day, timeZone: string): string {
  const days = ordinal(day);
  let low = days * DAY_MS - 15 * 3_600_000;
  let high = days * DAY_MS + 15 * 3_600_000;
  while (high - low > 1000) {
    const middle = low + Math.floor((high - low) / 2000) * 1000;
    if (Math.floor(wallClock(middle, timeZone) / DAY_MS) >= days) high = middle;
    else low = middle;
  }
  return instantText(high);
}

const instantText = (at: number): string => new Date(at).toISOString().replace(".000Z", "Z");
const timeOf = (moment: string | number): number => (typeof moment === "number" ? moment : Date.parse(moment));

/** The nearest instant the zone's clock reads a whole minute or hour at: the last up to `at`, or the first after it. */
function wholeReading(at: number, unit: number, side: "from" | "to", timeZone: string): number {
  const past = (instant: number) => ((wallReading(instant, timeZone) % unit) + unit) % unit;
  let found = side === "from" ? at - past(at) : at + unit - past(at);
  // A clock change of less than the unit leaves the reading between two whole ones.
  for (let rest = past(found); rest !== 0; rest = past(found)) found += side === "from" ? -rest : unit - rest;
  return found;
}

const offsetOf = (bound: PeriodBound): number => Number(bound.offset ?? 0);

/** A bound finer than a day, which stands at an instant and on no whole day. */
const isFine = (bound: Bound | null | undefined): bound is PeriodBound & { period: "minute" | "hour" } =>
  bound != null && typeof bound === "object" && (bound.period === "minute" || bound.period === "hour");

/** Whether a preset holds a bound finer than a day, so it stands for two instants and never for days. */
export const finerThanDay = (preset: DateRangePreset): boolean => isFine(preset.from) || isFine(preset.to);

/** Whether an absolute range is held as instants. */
export const heldAsInstants = (range: DayRange | InstantRange): boolean => [range.from, range.to].some((end) => end !== null && !isDay(end));

/** The instant a bound stands at: the first moment of what it names for `from`,
 *  the first after it for `to`. A minute or an hour starts where the zone's
 *  clock reads a whole one and is moved by elapsed time. */
function boundInstant(bound: Bound | null | undefined, side: "from" | "to", at: RangeMoment, weekStart: WeekStart): string | null {
  if (isFine(bound)) {
    const unit = FINE_MS[bound.period];
    return instantText(wholeReading(timeOf(at.now), unit, side, at.timeZone) + offsetOf(bound) * unit);
  }
  const day = resolveBound(bound, side, at, weekStart);
  return day === null ? null : dayStartInstant(side === "from" ? day : nextDay(day), at.timeZone);
}

/** The instants a preset runs between now. */
export function presetInstants(preset: DateRangePreset, at: RangeMoment, weekStart: WeekStart): InstantRange {
  return { from: boundInstant(preset.from, "from", at, weekStart), to: boundInstant(preset.to, "to", at, weekStart) };
}

/** The day a bound names on the side it stands on: a literal day as written, a
 *  period's first day for `from` and its last for `to`, the day a minute or an
 *  hour touches; null for an open end. */
export function resolveBound(bound: Bound | null | undefined, side: "from" | "to", at: RangeMoment, weekStart: WeekStart): Day | null {
  if (bound == null) return null;
  if (typeof bound === "string") return bound;
  if (isFine(bound)) return dayTouched(boundInstant(bound, side, at, weekStart)!, side, at.timeZone);
  const { period } = bound as { period: DayPeriod };
  const start = shiftStart(periodStart(dayIn(at.now, at.timeZone), period, weekStart), period, offsetOf(bound));
  return side === "from" ? start : endOf(start, period);
}

/** The day an end of a range of time stands on: one ending at a midnight ends on the day before it. */
const dayTouched = (instant: string, side: "from" | "to", timeZone: string): Day => dayIn(Date.parse(instant) - (side === "to" ? 1 : 0), timeZone);

/** The days a preset holds today; of one finer than a day, those it touches. */
export function presetRange(preset: DateRangePreset, at: RangeMoment, weekStart: WeekStart): DayRange {
  return { from: resolveBound(preset.from, "from", at, weekStart), to: resolveBound(preset.to, "to", at, weekStart) };
}

/** What a preset holds now: two instants where a bound is finer than a day, else days. */
export const presetSpan = (preset: DateRangePreset, at: RangeMoment, weekStart: WeekStart): DayRange | InstantRange =>
  finerThanDay(preset) ? presetInstants(preset, at, weekStart) : presetRange(preset, at, weekStart);

/** The days two instants touch. */
export const daysTouched = (range: InstantRange, timeZone: string): DayRange => ({
  from: range.from === null ? null : dayTouched(range.from, "from", timeZone),
  to: range.to === null ? null : dayTouched(range.to, "to", timeZone),
});

/** Whether a range holds nothing: days starting after they end, or instants with no time between them. */
export const rangeEmpty = (range: DayRange | InstantRange): boolean => {
  if (range.from === null || range.to === null) return false;
  return heldAsInstants(range) ? Date.parse(range.from) >= Date.parse(range.to) : range.from > range.to;
};

/** The day `length` after `day`, a month's day past the shorter month's end taking its last day. */
function dayAfter(day: Day, length: RangeLength): Day {
  const count = Number(length.count);
  if (length.unit === "day" || length.unit === "week") return dayAt(ordinal(day) + count * (length.unit === "week" ? 7 : 1));
  const { year, month, date } = parts(day);
  const target = month + count * MONTHS[length.unit];
  const last = Number(endOf(ymd(year, target, 1), "month").slice(8, 10));
  return ymd(year, target, Math.min(date, last));
}

/** Whether a range is longer than a length: it reaches the day `count` units
 *  after its start, or of two instants passes that day at the same time in the
 *  zone — never short of whole days of 24 hours, however long the clock's day
 *  is. A range with an open end is longer than any length. */
export function rangeLongerThan(range: DayRange | InstantRange, length: RangeLength, timeZone: string): boolean {
  if (range.from === null || range.to === null) return true;
  if (!heldAsInstants(range)) return range.to >= dayAfter(range.from, length);
  const from = Date.parse(range.from);
  const wall = wallReading(from, timeZone);
  const day = dayAt(Math.floor(wall / DAY_MS));
  const reached = dayAfter(day, length);
  const limit = instantAtWall(ordinal(reached) * DAY_MS + (((wall % DAY_MS) + DAY_MS) % DAY_MS), timeZone);
  const elapsed = length.unit === "day" || length.unit === "week" ? from + (ordinal(reached) - ordinal(day)) * DAY_MS : limit;
  return Date.parse(range.to) > Math.max(limit, elapsed);
}

/** Which members of the range the entered property requires. */
export interface RequiredEnds {
  from: boolean;
  to: boolean;
}

/** Why a preset cannot be chosen now, or null when it can: it resolves to no
 *  time, leaves open an end the property requires, or is longer than
 *  `maximumLength` — an open range always is. */
export function presetUnavailable(
  preset: DateRangePreset,
  context: RangeMoment & { weekStart: WeekStart; maximumLength?: RangeLength | null; requires?: RequiredEnds | null },
): PresetUnavailable | null {
  const range = presetSpan(preset, context, context.weekStart);
  if (rangeEmpty(range)) return "empty";
  if ((context.requires?.from && range.from === null) || (context.requires?.to && range.to === null)) return "openEnded";
  if (context.maximumLength && rangeLongerThan(range, context.maximumLength, context.timeZone)) return "tooLong";
  return null;
}

/** Whether a preset can never be chosen beside a `maximumLength`: one of its
 *  ends is open. What makes a control's `default` naming it unavailable. */
export const presetOpenEnded = (preset: DateRangePreset): boolean => preset.from == null || preset.to == null;

/** The number of the week holding `day`. Weeks starting on Monday are numbered
 *  by ISO 8601; the others count the week holding 1 January as 1. */
export function weekNumber(day: Day, weekStart: WeekStart): number {
  if (weekStart === "monday") {
    const days = ordinal(day);
    const weekday = (new Date(days * DAY_MS).getUTCDay() + 6) % 7;
    const thursday = dayAt(days - weekday + 3);
    const firstThursday = ordinal(periodStart(ymd(parts(thursday).year, 0, 4), "week", "monday")) + 3;
    return Math.floor((ordinal(thursday) - firstThursday) / 7) + 1;
  }
  const start = periodStart(day, "week", weekStart);
  const end = dayAt(ordinal(start) + 6);
  if (end.slice(0, 4) !== start.slice(0, 4)) return 1;
  const first = periodStart(ymd(parts(start).year, 0, 1), "week", weekStart);
  return Math.floor((ordinal(start) - ordinal(first)) / 7) + 1;
}

/** The number of the week a range is exactly, or null: what `· W49` is drawn for. */
export function wholeWeekNumber(range: DayRange, weekStart: WeekStart): number | null {
  if (range.from === null || range.to === null) return null;
  if (periodStart(range.from, "week", weekStart) !== range.from || ordinal(range.to) - ordinal(range.from) !== 6) return null;
  return weekNumber(range.from, weekStart);
}

/** How many of a period a range is a whole run of, or 0. */
function wholeRun(range: { from: Day; to: Day }, period: DayPeriod, weekStart: WeekStart): number {
  if (periodStart(range.from, period, weekStart) !== range.from) return 0;
  if (periodEnd(range.to, period, weekStart) !== range.to) return 0;
  if (period === "day") return ordinal(range.to) - ordinal(range.from) + 1;
  if (period === "week") return (ordinal(range.to) - ordinal(range.from) + 1) / 7;
  const from = parts(range.from);
  const to = parts(range.to);
  return ((to.year - from.year) * 12 + to.month - from.month + 1) / MONTHS[period];
}

/** The range a step moves to, or null where stepping is disabled. A preset
 *  whose two ends share a period moves by the periods it spans; any other range
 *  by the largest calendar period its days are a whole run of, else by its
 *  length in days. Two instants, and a preset with a bound finer than a day,
 *  move by their own length and come to two instants. Disabled on an open range, a range holding no time, a name
 *  no preset carries, and where the result is longer than `maximumLength`. */
export function stepRange(
  held: HeldRange,
  direction: "previous" | "next",
  context: RangeMoment & { presets: readonly DateRangePreset[]; weekStart: WeekStart; maximumLength?: RangeLength | null },
): DayRange | InstantRange | null {
  const sign = direction === "next" ? 1 : -1;
  let range: DayRange | InstantRange;
  let shared: { period: DayPeriod; count: number } | undefined;
  if (typeof held === "string") {
    const preset = context.presets.find((candidate) => candidate.name === held);
    if (!preset) return null;
    range = presetSpan(preset, context, context.weekStart);
    const { from, to } = preset;
    if (from != null && to != null && !finerThanDay(preset) && typeof from === "object" && typeof to === "object" && from.period === to.period) {
      shared = { period: from.period as DayPeriod, count: offsetOf(to) - offsetOf(from) + 1 };
    }
  } else range = held;
  if (range.from === null || range.to === null || rangeEmpty(range)) return null;
  const closed = { from: range.from, to: range.to };
  let result: DayRange | InstantRange;
  if (heldAsInstants(range)) result = movedInstants(closed, sign);
  else if (shared && shared.count > 0) result = movedPeriods(closed, shared.period, sign * shared.count, context.weekStart);
  else {
    const period = PERIODS_LARGEST_FIRST.find((candidate) => wholeRun(closed, candidate, context.weekStart) > 0)!;
    result = movedPeriods(closed, period, sign * wholeRun(closed, period, context.weekStart), context.weekStart);
  }
  if (context.maximumLength && rangeLongerThan(result, context.maximumLength, context.timeZone)) return null;
  return result;
}

/** Two instants moved by the time between them. */
function movedInstants(range: { from: string; to: string }, sign: number): InstantRange {
  const [from, to] = [Date.parse(range.from), Date.parse(range.to)];
  const by = sign * (to - from);
  return { from: instantText(from + by), to: instantText(to + by) };
}

/** A range of whole periods moved by `count` of them. */
function movedPeriods(range: { from: Day; to: Day }, period: DayPeriod, count: number, weekStart: WeekStart): DayRange {
  if (period === "day" || period === "week") {
    const days = count * (period === "week" ? 7 : 1);
    return { from: dayAt(ordinal(range.from) + days), to: dayAt(ordinal(range.to) + days) };
  }
  const from = shiftStart(periodStart(range.from, period, weekStart), period, count);
  return { from, to: endOf(shiftStart(periodStart(range.to, period, weekStart), period, count), period) };
}

/** How a held range is written in an address or a store: the preset's name, or
 *  `<from>/<to>` with `..` for an open end. */
export function writeHeldRange(held: HeldRange): string {
  return typeof held === "string" ? held : `${held.from ?? ".."}/${held.to ?? ".."}`;
}

/** What a written range reads as: the name of a preset the control has, a
 *  valid interval of two days or, where the control takes `instants`, of two of those, cleared when present and empty, or dropped — a name no
 *  preset carries, a malformed or reversed interval, or one open at both ends. */
export function readHeldRange(text: string, names: readonly string[], instants = false): { held: HeldRange } | { cleared: true } | { dropped: true } {
  if (text === "") return { cleared: true };
  if (!text.includes("/")) return names.includes(text) ? { held: text } : { dropped: true };
  const ends = text.split("/");
  if (ends.length !== 2) return { dropped: true };
  const [from, to] = ends.map((end) => (end === ".." ? null : end));
  const range = keptInterval(from, to) ?? (instants ? instantInterval(from!, to!) : undefined);
  return range ? { held: range } : { dropped: true };
}

/** What a form keeps for a range read back: the name of a preset the field
 *  has, or `{ from, to }` holding a valid interval; undefined when dropped. */
export function readKeptRange(value: unknown, names: readonly string[]): HeldRange | undefined {
  if (typeof value === "string") return names.includes(value) ? value : undefined;
  if (value === null || typeof value !== "object" || Array.isArray(value)) return undefined;
  const { from, to, ...rest } = value as Record<string, unknown>;
  if (Object.keys(rest).length > 0) return undefined;
  return keptInterval(from ?? null, to ?? null);
}

const INSTANT = /^(\d{4}-\d{2}-\d{2})T([01]\d|2[0-3]):[0-5]\d:[0-5]\d(\.\d+)?(Z|[+-]([01]\d|2[0-3]):[0-5]\d)$/;
const isInstant = (text: string): boolean => isDay(INSTANT.exec(text)?.[1]);

function instantInterval(from: string | null, to: string | null): InstantRange | undefined {
  if ((from === null && to === null) || [from, to].some((end) => end !== null && !isInstant(end))) return undefined;
  return rangeEmpty({ from, to }) ? undefined : { from, to };
}

function keptInterval(from: unknown, to: unknown): DayRange | undefined {
  if (from === null && to === null) return undefined;
  if ((from !== null && !isDay(from)) || (to !== null && !isDay(to))) return undefined;
  const range = { from: from as Day | null, to: to as Day | null };
  return rangeEmpty(range) ? undefined : range;
}

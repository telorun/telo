/**
 * A recurring window as alert managers declare one: time-of-day ranges, weekdays,
 * days of the month, months and years, each a list of single values or `a:b`
 * ranges, read in an IANA zone. An empty or absent list admits every value. A range
 * whose end comes before its start wraps (`friday:monday`, `22:00`–`06:00`).
 */
export interface TimeIntervalSpec {
  times?: readonly { start: string; end: string }[];
  weekdays?: readonly string[];
  daysOfMonth?: readonly string[];
  months?: readonly string[];
  years?: readonly string[];
  location?: string;
}

const WEEKDAYS = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];
const MONTHS = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];

interface LocalTime {
  year: number;
  month: number;
  day: number;
  weekday: number;
  minute: number;
  daysInMonth: number;
}

const formatters = new Map<string, Intl.DateTimeFormat>();

function localTime(ms: number, zone: string): LocalTime {
  let format = formatters.get(zone);
  if (!format) {
    format = new Intl.DateTimeFormat("en-US", {
      timeZone: zone,
      hourCycle: "h23",
      year: "numeric",
      month: "numeric",
      day: "numeric",
      weekday: "long",
      hour: "numeric",
      minute: "numeric",
    });
    formatters.set(zone, format);
  }
  const parts: Record<string, string> = {};
  for (const part of format.formatToParts(new Date(ms))) parts[part.type] = part.value;
  const year = Number(parts.year);
  const month = Number(parts.month);
  return {
    year,
    month,
    day: Number(parts.day),
    weekday: WEEKDAYS.indexOf(parts.weekday!.toLowerCase()),
    minute: Number(parts.hour) * 60 + Number(parts.minute),
    daysInMonth: new Date(Date.UTC(year, month, 0)).getUTCDate(),
  };
}

function minuteOf(text: string): number {
  const [h, m] = text.split(":").map(Number);
  return h! * 60 + m!;
}

/** Whether `value` lies in the inclusive range `[from, to]`, wrapping past `size` when `to` < `from`. */
function inRange(value: number, from: number, to: number): boolean {
  return from <= to ? value >= from && value <= to : value >= from || value <= to;
}

function rangeOf(entry: string, read: (part: string) => number): [number, number] {
  const [from, to] = entry.split(":");
  const start = read(from!);
  return [start, to === undefined ? start : read(to)];
}

function listAdmits(entries: readonly string[] | undefined, value: number, read: (part: string) => number): boolean {
  if (!entries || entries.length === 0) return true;
  return entries.some((entry) => {
    const [from, to] = rangeOf(entry, read);
    return inRange(value, from, to);
  });
}

function weekdayOf(name: string): number {
  return WEEKDAYS.indexOf(name.toLowerCase());
}

function monthOf(name: string): number {
  const index = MONTHS.indexOf(name.toLowerCase());
  return index >= 0 ? index + 1 : Number(name);
}

/** Whether the instant `ms` lies inside the window. */
export function intervalContains(spec: TimeIntervalSpec, ms: number): boolean {
  const t = localTime(ms, spec.location ?? "UTC");
  if (spec.times && spec.times.length > 0) {
    // An end of 24:00 is the end of the day; `[start, end)` like alert managers.
    const admitted = spec.times.some(({ start, end }) => {
      const from = minuteOf(start);
      const to = minuteOf(end);
      return from < to ? t.minute >= from && t.minute < to : t.minute >= from || t.minute < to;
    });
    if (!admitted) return false;
  }
  if (!listAdmits(spec.weekdays, t.weekday, weekdayOf)) return false;
  if (!listAdmits(spec.daysOfMonth, t.day, (part) => {
    const n = Number(part);
    return n < 0 ? t.daysInMonth + n + 1 : n;
  })) return false;
  if (!listAdmits(spec.months, t.month, monthOf)) return false;
  if (!listAdmits(spec.years, t.year, Number)) return false;
  return true;
}

/** Where a time axis has ticks: at whole units of the zone's own calendar, never finer than the data. */

import { DAY, dayNumber, HOUR, MINUTE, SECOND, type CalendarUnit, type ZoneCalendar, UNITS } from "./zone-calendar.js";

interface Step {
  readonly unit: CalendarUnit;
  readonly count: number;
  /** About how long one is, to choose by. */
  readonly length: number;
}

const step = (unit: CalendarUnit, count: number, length: number): Step => ({ unit, count, length: length * count });

const STEPS: readonly Step[] = [
  ...[1, 5, 15, 30].map((count) => step("second", count, SECOND)),
  ...[1, 5, 15, 30].map((count) => step("minute", count, MINUTE)),
  ...[1, 3, 6, 12].map((count) => step("hour", count, HOUR)),
  ...[1, 2].map((count) => step("day", count, DAY)),
  step("week", 1, 7 * DAY),
  ...[1, 3, 6].map((count) => step("month", count, 30.4375 * DAY)),
  ...[1, 2, 5, 10, 20, 50, 100, 200, 500, 1000].map((count) => step("year", count, 365.25 * DAY)),
];

/** The steps from the units every value starts, coarser ones as they are. */
function allowed(finest: CalendarUnit): readonly Step[] {
  const least = UNITS.indexOf(finest);
  // Months are not whole weeks, but a tick at a month between weekly values reads as well.
  return STEPS.filter(({ unit }) => UNITS.indexOf(unit) >= least);
}

export function timeTicks(calendar: ZoneCalendar, from: number, to: number, count: number, finest: CalendarUnit): number[] {
  if (count <= 0 || !(to > from)) return [];
  const steps = allowed(finest);
  const off = ({ length }: Step): number => {
    const ticks = (to - from) / length;
    return ticks > count ? ticks / count : count / ticks;
  };
  let chosen = 0;
  for (let at = 1; at < steps.length; at++) if (off(steps[at]!) < off(steps[chosen]!)) chosen = at;
  // A short range can lie between two ticks of the step it is nearest to.
  for (; ; chosen--) {
    const ticks = ticksOf(calendar, from, to, steps[chosen]!);
    if (ticks.length >= Math.min(2, count) || chosen === 0) return ticks;
  }
}

function ticksOf(calendar: ZoneCalendar, from: number, to: number, { unit, count }: Step): number[] {
  if (unit === "second" || unit === "minute" || unit === "hour") {
    return clockTicks(calendar, from, to, count * (unit === "second" ? SECOND : unit === "minute" ? MINUTE : HOUR));
  }
  const ticks: number[] = [];
  const first = calendar.dayOf(from);
  const last = calendar.dayOf(to);
  const add = (day: number): void => {
    const at = calendar.dayStart(day);
    if (at >= from && at <= to && at !== ticks.at(-1)) ticks.push(at);
  };
  if (unit === "day" || unit === "week") {
    for (let day = first; day <= last; day++) if (unit === "week" ? calendar.startsWeek(day) : day % count === 0) add(day);
    return ticks;
  }
  const months = unit === "year" ? 12 * count : count;
  const start = new Date(first * DAY);
  const month = start.getUTCFullYear() * 12 + start.getUTCMonth();
  for (let at = Math.floor(month / months) * months; ; at += months) {
    const day = dayNumber(Math.floor(at / 12), (at % 12) + 1, 1);
    if (day > last) return ticks;
    add(day);
  }
}

/** Every instant whose clock reads a whole step: a repeated hour is there twice, a skipped one not at all. */
function clockTicks(calendar: ZoneCalendar, from: number, to: number, length: number): number[] {
  const ticks: number[] = [];
  let start = from;
  let offset = calendar.offsetAt(start);
  while (start <= to) {
    // The end of the stretch over which the clock is not changed.
    let end = Math.min(start + DAY, to + 1);
    let next = calendar.offsetAt(end);
    if (next !== offset) {
      let before = start;
      while (end - before > SECOND) {
        const middle = before + Math.max(SECOND, Math.floor((end - before) / (2 * SECOND)) * SECOND);
        if (middle >= end) break;
        if (calendar.offsetAt(middle) === offset) before = middle;
        else end = middle;
      }
      end = Math.floor(end / SECOND) * SECOND;
      next = calendar.offsetAt(end);
    }
    for (let at = Math.ceil((start + offset) / length) * length - offset; at < end; at += length) ticks.push(at);
    start = end;
    offset = next;
  }
  return ticks;
}

/** Days, weeks, months and years as a time zone starts them, over `@telorun/cel`'s calendar. */

import { civilTimeIn, instantOfCivilTime, type CivilTime } from "@telorun/cel";
import type { WeekStart } from "./chart-input.js";

export const SECOND = 1000;
export const MINUTE = 60 * SECOND;
export const HOUR = 60 * MINUTE;
export const DAY = 24 * HOUR;

/** Units an instant can start, finest first. */
export const UNITS = ["second", "minute", "hour", "day", "week", "month", "year"] as const;
export type CalendarUnit = (typeof UNITS)[number];

/** The years a date is written in, 1 to 9999, in UTC to the second. */
export const FIRST_INSTANT = dayNumber(1, 1, 1) * DAY;
export const LAST_INSTANT = (dayNumber(9999, 12, 31) + 1) * DAY - SECOND;

const FIRST_WEEKDAY: Readonly<Record<WeekStart, number>> = { monday: 1, saturday: 6, sunday: 0 };

/** A day as a number, 0 on 1970-01-01. */
export function dayNumber(year: number, month: number, day: number): number {
  const date = new Date(0);
  date.setUTCFullYear(year, month - 1, day);
  return Math.round(date.getTime() / DAY);
}

const dayParts = (day: number): { year: number; month: number; date: number } => {
  const at = new Date(day * DAY);
  return { year: at.getUTCFullYear(), month: at.getUTCMonth() + 1, date: at.getUTCDate() };
};

export class ZoneCalendar {
  private readonly starts = new Map<number, number>();
  private readonly firstWeekday: number;
  private ends: readonly [number, number] | undefined;

  constructor(
    readonly timeZone: string,
    weekStart: WeekStart,
  ) {
    this.firstWeekday = FIRST_WEEKDAY[weekStart];
  }

  /** An instant whose year the zone's clock has no four digits for, held to the nearest that has. */
  held(instant: number): number {
    if (instant >= FIRST_INSTANT + DAY && instant <= LAST_INSTANT - DAY) return instant;
    // Read a day inside: a year before the first is written as if it were after it.
    this.ends ??= [FIRST_INSTANT - this.offsetAt(FIRST_INSTANT + DAY), LAST_INSTANT - this.offsetAt(LAST_INSTANT - DAY)];
    return Math.max(this.ends[0], Math.min(this.ends[1], instant));
  }

  civil(instant: number): CivilTime {
    return civilTimeIn(instant, this.timeZone);
  }

  dayOf(instant: number): number {
    const { year, month, day } = this.civil(instant);
    return dayNumber(year, month, day);
  }

  /** The earliest instant whose local date is that day or later, so a skipped midnight starts its day where the clock lands. */
  dayStart(day: number): number {
    const held = this.starts.get(day);
    if (held !== undefined) return held;
    // Before the first day the calendar reads the wrong year.
    if (day * DAY === FIRST_INSTANT) return this.held(Number.NEGATIVE_INFINITY);
    const { year, month, date } = dayParts(day);
    let start = instantOfCivilTime({ year, month, day: date, hour: 0, minute: 0, second: 0 }, this.timeZone);
    const read = this.civil(start);
    if (read.hour !== 0 || read.minute !== 0 || read.second !== 0) {
      let before = day * DAY - 15 * HOUR;
      start = day * DAY + 15 * HOUR;
      while (start - before > SECOND) {
        const middle = before + Math.floor((start - before) / (2 * SECOND)) * SECOND;
        if (this.dayOf(middle) >= day) start = middle;
        else before = middle;
      }
    }
    this.starts.set(day, start);
    return start;
  }

  /** The coarsest unit that starts at the instant. */
  unitStarting(instant: number): CalendarUnit {
    const { year, month, day, minute, second } = this.civil(instant);
    const number = dayNumber(year, month, day);
    if (instant % SECOND === 0 && this.dayStart(number) === instant) {
      if (day === 1) return month === 1 ? "year" : "month";
      return this.startsWeek(number) ? "week" : "day";
    }
    return second !== 0 || instant % SECOND !== 0 ? "second" : minute !== 0 ? "minute" : "hour";
  }

  startsWeek(day: number): boolean {
    // 1970-01-01 was a Thursday.
    return (((day + 4 - this.firstWeekday) % 7) + 7) % 7 === 0;
  }

  /** How far the clock is ahead of UTC at an instant. */
  offsetAt(instant: number): number {
    const { year, month, day, hour, minute, second } = this.civil(instant);
    const clock = dayNumber(year, month, day) * DAY + hour * HOUR + minute * MINUTE + second * SECOND;
    return clock - Math.floor(instant / SECOND) * SECOND;
  }
}

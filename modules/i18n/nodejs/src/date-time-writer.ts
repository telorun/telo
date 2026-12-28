/**
 * The writer of dates and times: a closed set of fields, a language and a time zone compiled
 * once, then each instant written from the pinned CLDR data in the Gregorian calendar. The
 * zone's rules are reached only through `@telorun/cel`'s calendar; no text is the host's.
 */

import { civilTimeIn, timeZoneNameRefusal, type CivilTime } from "@telorun/cel";
import { formatDecimal } from "@telorun/message-format";
import { dateTimeLocale, type DateTimeLocale } from "./date-time-locale.js";

/** Which fields of an instant are written. */
export type DateTimeFields =
  | "year"
  | "month"
  | "monthDay"
  | "time"
  | "timeWithSeconds"
  | "date"
  | "dateTime"
  | "dateTimeWithSeconds";

/** An instant is milliseconds since 1970 UTC. */
export type DateTimeWriter = (instant: number | null | undefined) => string;

type Part = (civil: CivilTime) => string;

const DAY = 86_400_000;
/** 0001-01-01T00:00Z and the end of 9999-12-31 UTC: the years written, give or take a zone's offset. */
const FIRST_INSTANT = -62_135_596_800_000;
const PAST_LAST_INSTANT = 253_402_300_800_000;

/** How a language without CLDR data here writes each set of fields. */
const ISO_PATTERNS: Readonly<Record<DateTimeFields, string>> = {
  year: "y",
  month: "MM",
  monthDay: "MM-dd",
  time: "HH:mm",
  timeWithSeconds: "HH:mm:ss",
  date: "y-MM-dd",
  dateTime: "y-MM-dd HH:mm",
  dateTimeWithSeconds: "y-MM-dd HH:mm:ss",
};

function patternOf(fields: DateTimeFields, locale: DateTimeLocale): string {
  const { data, hourCycle } = locale;
  const time = () => data[`${hourCycle}m`];
  const timeWithSeconds = () => data[`${hourCycle}ms`];
  const dateAnd = (written: string) => data.dateTime.replace("{1}", data.yMMMd).replace("{0}", written);
  switch (fields) {
    case "year":
      return data.y;
    case "month":
      return data.MMM;
    case "monthDay":
      return data.MMMd;
    case "time":
      return time();
    case "timeWithSeconds":
      return timeWithSeconds();
    case "date":
      return data.yMMMd;
    case "dateTime":
      return dateAnd(time());
    case "dateTimeWithSeconds":
      return dateAnd(timeWithSeconds());
  }
}

/** The name of the flexible day period a time falls in; an exact one (`noon`) wins. */
function dayPeriod(civil: CivilTime, locale: DateTimeLocale, seconds: boolean): string {
  const names = locale.data.dayPeriods!;
  const rules = Object.entries(locale.dayPeriodRules!).filter(([name]) => names[name] !== undefined);
  const at = civil.hour * 60 + civil.minute;
  const whole = !seconds || civil.second === 0;
  const exact = rules.find(([, rule]) => rule.length === 1 && rule[0] === at && whole);
  const held = exact ?? rules.find(([, rule]) => rule.length === 2 && at >= rule[0]! && at < rule[1]!);
  return held ? names[held[0]]! : civil.hour < 12 ? locale.data.am : locale.data.pm;
}

/** A CLDR date pattern as the parts that write it. */
function compilePattern(pattern: string, locale: DateTimeLocale | undefined, digits: readonly string[]): Part[] {
  const number = (value: number, width: number) =>
    String(value)
      .padStart(width, "0")
      .replace(/\d/g, (digit) => digits[Number(digit)]!);
  const seconds = pattern.includes("s");

  return Array.from(pattern.matchAll(/'((?:[^']|'')*)'|([a-zA-Z])\2*|[^a-zA-Z']+/g), ([token, quoted, letter]): Part => {
    if (letter === undefined) {
      const text = quoted === undefined ? token : quoted === "" ? "'" : quoted.replaceAll("''", "'");
      return () => text;
    }
    const width = token.length;
    switch (letter) {
      case "y":
        return (civil) => number(civil.year, width);
      case "M":
      case "L": {
        if (width < 3) return (civil) => number(civil.month, width);
        const names = letter === "M" ? locale!.data.months : locale!.data.standAloneMonths;
        return (civil) => names[civil.month - 1]!;
      }
      case "d":
        return (civil) => number(civil.day, width);
      case "H":
        return (civil) => number(civil.hour, width);
      case "h":
        return (civil) => number(civil.hour % 12 || 12, width);
      case "K":
        return (civil) => number(civil.hour % 12, width);
      case "m":
        return (civil) => number(civil.minute, width);
      case "s":
        return (civil) => number(civil.second, width);
      case "a":
        return (civil) => (civil.hour < 12 ? locale!.data.am : locale!.data.pm);
      case "B":
        return (civil) => dayPeriod(civil, locale!, seconds);
      default:
        throw new Error(`the date pattern ${JSON.stringify(pattern)} holds a field this writer does not write`);
    }
  });
}

export function compileDateTimeFormat(fields: DateTimeFields, locale: string, timeZone: string): DateTimeWriter {
  if (!Object.hasOwn(ISO_PATTERNS, fields)) {
    throw new RangeError(`${JSON.stringify(fields)} is not a set of date and time fields`);
  }
  if (timeZoneNameRefusal(timeZone) !== undefined) {
    throw new RangeError(`${JSON.stringify(timeZone)} is not a listed time zone`);
  }
  const language = dateTimeLocale(locale);
  const digits = Array.from({ length: 10 }, (_, digit) =>
    language ? formatDecimal(digit, locale, { minimumFractionDigits: 0, maximumFractionDigits: 0 }).text : String(digit),
  );
  const parts = compilePattern(language ? patternOf(fields, language) : ISO_PATTERNS[fields], language, digits);

  return (instant) => {
    if (instant === null || instant === undefined) return "";
    if (typeof instant !== "number") {
      throw new TypeError(`a date and time writer writes an instant in milliseconds, not a ${typeof instant}`);
    }
    const outside = () => new RangeError(`the instant ${instant} is not in a year from 1 to 9999 in ${timeZone}`);
    if (!(instant >= FIRST_INSTANT - DAY && instant < PAST_LAST_INSTANT + DAY)) throw outside();
    const civil = civilTimeIn(Math.floor(instant), timeZone);
    // The calendar writes a year before 1 by its era, so a December there is 1 BC.
    if (civil.year > 9999 || (instant < FIRST_INSTANT + DAY && civil.month === 12)) throw outside();
    let text = "";
    for (const part of parts) text += part(civil);
    return text;
  };
}

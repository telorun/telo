/**
 * The CLDR data a date or time reads in a language: the Gregorian entries along the
 * language's CLDR inheritance chain, the nearest winning, and the hour cycle of its region.
 * A language the data does not hold has none, and is written in ISO digits.
 */

import { numberLocaleChain } from "@telorun/message-format";
import {
  DATE_TIME_LOCALES,
  DAY_PERIOD_RULES,
  HOUR_CYCLES,
  LIKELY_REGIONS,
} from "./date-time-cldr-data.js";
import { readLanguageTag } from "./language-tag.js";

/** `[at]`, or `[from, before]`, in minutes of the day, by period name. */
export type DayPeriodRules = Readonly<Record<string, readonly number[]>>;

export interface DateTimeLocaleEntry {
  readonly y: string;
  readonly MMM: string;
  readonly MMMd: string;
  readonly yMMMd: string;
  readonly hm: string;
  readonly Hm: string;
  readonly hms: string;
  readonly Hms: string;
  /** `{1}` is the date and `{0}` the time. */
  readonly dateTime: string;
  readonly months: readonly string[];
  readonly standAloneMonths: readonly string[];
  readonly am: string;
  readonly pm: string;
  /** Only where a time pattern names a flexible day period. */
  readonly dayPeriods?: Readonly<Record<string, string>>;
}

export interface DateTimeLocale {
  readonly data: DateTimeLocaleEntry;
  readonly hourCycle: "h" | "H";
  readonly dayPeriodRules: DayPeriodRules | undefined;
}

export function dateTimeLocale(locale: string): DateTimeLocale | undefined {
  const { language, script, region, tag } = readLanguageTag(locale);
  const chain = numberLocaleChain(tag).filter((at) => Object.hasOwn(DATE_TIME_LOCALES, at));
  if (chain.length === 0) return undefined;
  const data = Object.assign({}, ...chain.reverse().map((at) => DATE_TIME_LOCALES[at])) as DateTimeLocaleEntry;

  const spokenIn = (
    region ??
    LIKELY_REGIONS[script === undefined ? language : `${language}-${script}`] ??
    LIKELY_REGIONS[language] ??
    "001"
  ).toLowerCase();
  const hourCycle = HOUR_CYCLES[`${language}-${spokenIn}`] ?? HOUR_CYCLES[spokenIn] ?? HOUR_CYCLES["001"]!;
  return { data, hourCycle, dayPeriodRules: DAY_PERIOD_RULES[language] };
}

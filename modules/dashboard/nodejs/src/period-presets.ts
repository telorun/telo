import { presetInstants, type DateRangePreset, type WeekStart } from "@telorun/ui";

/** The periods a `DateRangeControl` offers where it names no `presets`; docs/writing-a-dashboard.md lists them. */
export const COMMON_PERIODS: readonly DateRangePreset[] = [
  { name: "last60Minutes", from: { period: "minute", offset: -59 }, to: { period: "minute" } },
  { name: "last4Hours", from: { period: "minute", offset: -239 }, to: { period: "minute" } },
  { name: "last24Hours", from: { period: "hour", offset: -23 }, to: { period: "hour" } },
  { name: "today", from: { period: "day" }, to: { period: "day" } },
  { name: "yesterday", from: { period: "day", offset: -1 }, to: { period: "day", offset: -1 } },
  { name: "last7Days", from: { period: "day", offset: -6 }, to: { period: "day" } },
  { name: "last30Days", from: { period: "day", offset: -29 }, to: { period: "day" } },
  { name: "thisWeek", from: { period: "week" }, to: { period: "week" } },
  { name: "lastWeek", from: { period: "week", offset: -1 }, to: { period: "week", offset: -1 } },
  { name: "thisMonth", from: { period: "month" }, to: { period: "month" } },
  { name: "lastMonth", from: { period: "month", offset: -1 }, to: { period: "month", offset: -1 } },
  { name: "thisQuarter", from: { period: "quarter" }, to: { period: "quarter" } },
  { name: "thisYear", from: { period: "year" }, to: { period: "year" } },
  { name: "lastYear", from: { period: "year", offset: -1 }, to: { period: "year", offset: -1 } },
];

/** Where a request's days begin. */
export interface Calendar {
  readonly timeZone: string;
  readonly weekStart: WeekStart;
  /** The instant periods are reckoned from, in milliseconds since the epoch. */
  readonly now: number;
}

/** A name stands for a period where it starts with a letter; an instant starts with a digit. */
export const isPeriodName = (value: string): boolean => /^[A-Za-z]/.test(value);

/** One end of a period as RFC 3339, its start or the instant after its end; null where that end is open. */
export const periodEnd = (preset: DateRangePreset, end: "from" | "to", { weekStart, ...at }: Calendar): string | null => presetInstants(preset, at, weekStart)[end];

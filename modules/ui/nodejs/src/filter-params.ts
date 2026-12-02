/**
 * The parameters a filter bar's held values send when a listing reads the
 * first page of a sequence — every later page of it sends the same ones, and a
 * reload starts a new sequence. The reference `conformance/listing-reads.json`
 * (`bars`) holds a renderer to: relative values and preset names are resolved
 * against the page's server clock in the delivered time zone, never the
 * device's.
 */
import {
  dayIn,
  dayStartInstant,
  nextDay,
  presetRange,
  rangeEmpty,
  rangeLongerThan,
  readHeldRange,
  type DateRangePreset,
  type DayRange,
  type RangeLength,
  type WeekStart,
} from "./date-ranges.js";
import type { Param } from "./listing-requests.js";
import { readRelative, relativeFormat, resolveRelative } from "./relative-values.js";

/** A plain filter of a bar, as much of its wire entry as its parameters read. */
export interface ValueBarField {
  type: "value";
  property: string;
  operator: string;
  schema?: { format?: unknown };
}

/** A range filter of a bar, as much of its wire entry as its parameters read. */
export interface DateRangeBarField {
  type: "dateRange";
  property: string;
  format: "date" | "date-time";
  presets: { items: readonly DateRangePreset[]; weekStart: WeekStart } | null;
  maximumLength?: RangeLength;
}

export type BarField = ValueBarField | DateRangeBarField;

/** What a bar holds, by filter key: the texts of each filter's values, as the address spells them. */
export type BarHolding = Readonly<Record<string, readonly string[]>>;

/** When a sequence's first page is read: the page's server clock (RFC 3339) and the delivered zone. */
export interface ReadMoment {
  now: string;
  timeZone: string;
}

/** A filter's key in a bar's state and address: the property, with its
 *  operator unless it is `eq`, or `.range` for a range of days. */
export const barFilterKey = (field: { type: string; property: string; operator?: string }): string =>
  field.type === "dateRange" ? `${field.property}.range` : field.operator === "eq" ? field.property : `${field.property}.${field.operator}`;

/** The days a range filter's held text names at `at`, or nothing when it names
 *  none, holds no day or is longer than the filter allows — a range that is
 *  never applied. */
export function heldDays(field: DateRangeBarField, text: string, at: ReadMoment): DayRange | undefined {
  const items = field.presets?.items ?? [];
  const read = readHeldRange(text, items.map((item) => item.name));
  if (!("held" in read)) return undefined;
  const held = read.held;
  const range =
    typeof held === "string"
      ? presetRange(items.find((item) => item.name === held)!, dayIn(at.now, at.timeZone), field.presets!.weekStart)
      : held;
  if (rangeEmpty(range) || (field.maximumLength && rangeLongerThan(range, field.maximumLength))) return undefined;
  return range;
}

/** What a range of days sends: `gte` and `lte` days over a `date` property; over
 *  a `date-time` one `gte` the first instant of the first day and `lt` the first
 *  instant of the day after the last, in the zone. An open end sends nothing. */
export function rangeParams(field: DateRangeBarField, range: DayRange, timeZone: string): Param[] {
  const params: Param[] = [];
  if (range.from !== null) {
    params.push([`${field.property}.gte`, field.format === "date" ? range.from : dayStartInstant(range.from, timeZone)]);
  }
  if (range.to !== null) {
    params.push(
      field.format === "date"
        ? [`${field.property}.lte`, range.to]
        : [`${field.property}.lt`, dayStartInstant(nextDay(range.to), timeZone)],
    );
  }
  return params;
}

/** The parameters a bar's held values send at `at`, in the bar's order. */
export function barParams(fields: readonly BarField[], holding: BarHolding, at: ReadMoment): Param[] {
  return fields.flatMap((field): Param[] => {
    const texts = (holding[barFilterKey(field)] ?? []).map((text) => text.trim()).filter((text) => text !== "");
    if (field.type === "dateRange") {
      const range = texts.length === 1 ? heldDays(field, texts[0], at) : undefined;
      return range ? rangeParams(field, range, at.timeZone) : [];
    }
    const name = field.operator === "eq" ? field.property : `${field.property}.${field.operator}`;
    return texts.map((text): Param => {
      const relative = readRelative(text);
      const format = relative && relativeFormat(field.schema, field.operator);
      return [name, relative && format ? resolveRelative(relative, format, at.now, at.timeZone) : text];
    });
  });
}

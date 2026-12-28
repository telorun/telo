import { celTimestampFromMillis, isCelTimestamp, timestampMillis } from "@telorun/sdk";
import { daysInMonth } from "@telorun/cel";
import { DAY_MS } from "./calendar.js";
import type { DatasetField, FieldValue } from "./dataset-contract.js";

const INSTANT = /^(\d{4})-(\d{2})-(\d{2})(?:[Tt ](\d{2}):(\d{2})(?::(\d{2})(?:[.,](\d+))?)?\s?(Z|z|[+-]\d{2}:?\d{2})?)?$/;

/** An instant as text says it; `day` where it is a date alone. */
export interface ReadInstant {
  millis: number;
  day: boolean;
}

/** Reads a timestamp, or text holding a date and optionally a time and an offset, UTC without one. */
export function readInstant(value: unknown): ReadInstant | undefined {
  if (isCelTimestamp(value)) return { millis: Math.floor(timestampMillis(value)), day: false };
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? undefined : { millis: value.getTime(), day: false };
  const parts = typeof value === "string" ? INSTANT.exec(value) : null;
  if (!parts) return undefined;
  const [year, month, day, hour, minute, second] = parts.slice(1, 7).map((part) => Number(part ?? 0));
  if (year < 1 || month < 1 || month > 12 || day < 1 || day > daysInMonth(year, month)) return undefined;
  if (hour > 23 || minute > 59 || second > 59) return undefined;
  const date = new Date(0);
  date.setUTCFullYear(year, month - 1, day);
  date.setUTCHours(hour, minute, second, Number((parts[7] ?? "0").slice(0, 3).padEnd(3, "0")));
  const offset = /^([+-])(\d{2}):?(\d{2})$/.exec(parts[8] ?? "");
  const shift = offset ? (offset[1] === "-" ? -1 : 1) * (Number(offset[2]) * 60 + Number(offset[3])) * 60_000 : 0;
  return { millis: date.getTime() - shift, day: parts[4] === undefined };
}

/** A time as a row holds it: a day as `YYYY-MM-DD`, an instant as RFC 3339 in UTC or a timestamp. */
export function writeInstant(millis: number, field: DatasetField): unknown {
  if (field.timestamp) return celTimestampFromMillis(millis);
  const text = new Date(millis).toISOString();
  return field.type === "date" ? text.slice(0, 10) : text.replace(".000Z", "Z");
}

/** The first millisecond of the day, in UTC, an instant lies in. */
export const startOfDay = (millis: number): number => Math.floor(millis / DAY_MS) * DAY_MS;

/** A value as a row of the answer holds it. */
export function writeValue(value: FieldValue, field: DatasetField): unknown {
  if (value === null) return null;
  if (field.type === "date" || field.type === "instant") return writeInstant(Number(value), field);
  return typeof value === "bigint" && Number.isSafeInteger(Number(value)) ? Number(value) : value;
}

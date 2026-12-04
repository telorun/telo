import { celTimestampFromMillis, isCelTimestamp, timestampMillis, type CelTimestamp } from "@telorun/sdk";

/** An instant an operation answered, as RFC 3339 text. */
export function instantText(value: unknown): string {
  if (isCelTimestamp(value)) return new Date(timestampMillis(value)).toISOString();
  if (typeof value === "string") return new Date(Date.parse(value)).toISOString();
  if (typeof value === "number") return new Date(value).toISOString();
  throw new Error(`${String(value)} is not an instant`);
}

/** Milliseconds of an RFC 3339 text; undefined when it is none. */
export function parseInstant(text: unknown): number | undefined {
  if (typeof text !== "string" || !/^\d{4}-\d{2}-\d{2}T/.test(text)) return undefined;
  const ms = Date.parse(text);
  return Number.isNaN(ms) ? undefined : ms;
}

export function timestampOf(ms: number): CelTimestamp {
  const timestamp = celTimestampFromMillis(ms);
  if (!isCelTimestamp(timestamp)) throw new Error(`${ms} ms is outside the range of a timestamp`);
  return timestamp;
}

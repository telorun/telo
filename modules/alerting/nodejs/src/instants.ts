import { celTimestampFromMillis, durationNanos, durationNanosFromText, integerInput, isCelDuration, isCelTimestamp, timestampMillis, type CelTimestamp } from "@telorun/sdk";

/** A duration slot's value in milliseconds: a duration value, its text, or the integer milliseconds the slot also takes. */
export function durationMs(value: unknown, describe: string): number {
  if (isCelDuration(value)) return Number(durationNanos(value) / 1_000_000n);
  if (typeof value === "string") {
    const nanos = durationNanosFromText(value);
    if (typeof nanos !== "bigint") throw new Error(`${describe} is not a duration: ${nanos.message}`);
    return Number(nanos / 1_000_000n);
  }
  const ms = integerInput(value);
  if (ms === undefined) throw new Error(`${describe} is not a duration`);
  return ms;
}

/** An instant slot's value in milliseconds, or undefined when absent. */
export function instantMs(value: unknown): number | undefined {
  if (value === undefined || value === null) return undefined;
  if (isCelTimestamp(value)) return timestampMillis(value);
  if (typeof value === "string") return Date.parse(value);
  if (value instanceof Date) return value.getTime();
  return integerInput(value);
}

export function timestampOf(ms: number): CelTimestamp {
  const timestamp = celTimestampFromMillis(ms);
  if (!isCelTimestamp(timestamp)) throw new Error(`${ms} ms is outside the range of a timestamp`);
  return timestamp;
}

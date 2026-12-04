import { celTimestampFromMillis, durationNanos, integerInput, isCelDuration, isCelTimestamp, type CelTimestamp } from "@telorun/sdk";

/** A duration slot's value in milliseconds: a duration value, or the integer milliseconds the slot also takes. */
export function durationMs(value: unknown, describe: string): number {
  if (isCelDuration(value)) return Number(durationNanos(value) / 1_000_000n);
  const ms = integerInput(value);
  if (ms === undefined) throw new Error(`${describe} is not a duration`);
  return ms;
}

export function timestampOf(ms: number): CelTimestamp {
  const timestamp = celTimestampFromMillis(ms);
  if (!isCelTimestamp(timestamp)) throw new Error(`${ms} ms is outside the range of a timestamp`);
  return timestamp;
}

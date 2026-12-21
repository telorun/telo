import { durationMs, durationNanosFromText, RuntimeError } from "@telorun/sdk";

/** A duration a manifest wrote, as milliseconds. */
export function msOf(value: unknown, fallback: number): number;
export function msOf(value: unknown, fallback?: undefined): number | undefined;
export function msOf(value: unknown, fallback?: number): number | undefined {
  if (value === undefined || value === null) return fallback;
  if (typeof value === "string") {
    const nanos = durationNanosFromText(value);
    if (typeof nanos === "bigint") return Number(nanos / 1_000_000n);
  }
  const ms = durationMs(value);
  if (ms === undefined) throw new RuntimeError("ERR_INVALID_VALUE", `'${String(value)}' is not a duration.`);
  return ms;
}

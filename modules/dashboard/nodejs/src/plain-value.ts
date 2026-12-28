import { isCelTimestamp, isCelUint, timestampMillis } from "@telorun/sdk";

/** A value of a row as an address or JSON carries one: a time as text, a whole number as a number where that is exact. */
export function plainValue(value: unknown): unknown {
  if (isCelTimestamp(value)) return new Date(Math.floor(timestampMillis(value))).toISOString().replace(".000Z", "Z");
  const whole = isCelUint(value) ? value.value : value;
  return typeof whole === "bigint" && Number.isSafeInteger(Number(whole)) ? Number(whole) : whole;
}

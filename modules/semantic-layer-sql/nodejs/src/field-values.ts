import type { DatasetField, FieldValue } from "@telorun/semantic-layer";

const DAY_MS = 86_400_000;
const WHOLE = /^(-?\d+)(?:\.0+)?$/;
const WITH_EXPONENT = /^-?\d+(?:\.\d+)?[eE][+-]?\d+$/;

/** The whole number a statement answered, as text or as a double, exact whatever its size. */
export function readWhole(value: unknown, where: string): bigint {
  // A double is written with an exponent once it is large, and it is the number that text reads as.
  const double = typeof value === "number" ? value : WITH_EXPONENT.test(String(value)) ? Number(value) : NaN;
  if (Number.isInteger(double)) return BigInt(double);
  const digits = WHOLE.exec(String(value))?.[1];
  if (digits === undefined) throw new Error(`${where} holds ${describe(value)}, which is not a whole number.`);
  return BigInt(digits);
}

/** A value of the answer as a row of the dataset holds it. A time is its milliseconds. */
export function readField(value: unknown, field: DatasetField, where: string): FieldValue {
  if (value === null || value === undefined) return null;
  switch (field.type) {
    case "text":
      return String(value);
    case "boolean":
      return readWhole(value, where) !== 0n;
    case "integer": {
      const whole = readWhole(value, where);
      return Number.isSafeInteger(Number(whole)) ? Number(whole) : whole;
    }
    case "number": {
      const number = Number(value);
      if (Number.isFinite(number)) return number;
      throw new Error(`${where} holds ${describe(value)}, which is not a number.`);
    }
    case "date":
      return Math.floor(Number(readWhole(value, where)) / DAY_MS) * DAY_MS;
    case "instant":
      return Number(readWhole(value, where));
  }
}

const describe = (value: unknown): string => (typeof value === "string" ? `'${value.slice(0, 64)}'` : String(value));

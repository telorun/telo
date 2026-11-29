/**
 * The plain JSON form of a value leaving the evaluator.
 *
 * What a result is handed to — a component, a request, a schema validator — reads JSON, so
 * each CEL value with no JSON form of its own is written as the one text its type declares:
 * an instant as RFC 3339, a duration as CEL's duration text, bytes as unpadded base64url, a
 * map as an object keyed by each key's text (two keys with one text are refused, never one
 * dropped). An int or uint is exact: a JavaScript number when it is within the safe-integer
 * range and its decimal digits as a string beyond it, so no digit is ever rounded. NaN and
 * the infinities are the strings `"NaN"`, `"Infinity"`, `"-Infinity"`; a negative zero is 0.
 * A thrown refusal is a `TypeError` naming what cannot be written.
 */

import { isCelDuration, isCelError, isCelMap, isCelOptional, isCelRecord, isCelTimestamp, isCelTypeValue, isCelUint } from "./cel-value.js";
import { formatDuration } from "./duration-value.js";
import { formatTimestamp } from "./timestamp-value.js";

const SAFE_MIN = BigInt(Number.MIN_SAFE_INTEGER);
const SAFE_MAX = BigInt(Number.MAX_SAFE_INTEGER);

function integerForm(value: bigint): number | string {
  return value >= SAFE_MIN && value <= SAFE_MAX ? Number(value) : value.toString();
}

function bytesText(bytes: Uint8Array): string {
  let binary = "";
  for (let at = 0; at < bytes.length; at += 0x8000) binary += String.fromCharCode(...bytes.subarray(at, at + 0x8000));
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function keyText(key: unknown): string {
  if (typeof key === "string") return key;
  if (typeof key === "bigint" || typeof key === "boolean") return String(key);
  throw new TypeError("a map key written as plain JSON is a string, an int, a uint or a bool");
}

/** `value` as plain JSON — a tree any JSON writer writes as it is. */
export function celResultToPlainJson(value: unknown): unknown {
  return write(value, []);
}

function write(value: unknown, ancestors: object[]): unknown {
  if (value === null || typeof value === "string" || typeof value === "boolean") return value;
  if (typeof value === "bigint") return integerForm(value);
  if (typeof value === "number") {
    if (Number.isNaN(value)) return "NaN";
    if (value === Number.POSITIVE_INFINITY) return "Infinity";
    if (value === Number.NEGATIVE_INFINITY) return "-Infinity";
    return Object.is(value, -0) ? 0 : value;
  }
  if (typeof value !== "object") throw new TypeError(`a ${typeof value} has no plain JSON form`);
  if (isCelUint(value)) return integerForm(value.value);
  if (isCelTimestamp(value)) return formatTimestamp(value);
  if (isCelDuration(value)) return formatDuration(value);
  if (value instanceof Uint8Array) return bytesText(value);
  if (isCelError(value) || isCelTypeValue(value)) throw new TypeError("an error or a type has no plain JSON form");
  if (isCelOptional(value)) throw new TypeError("an optional has no plain JSON form; unwrap it with orValue");
  if (ancestors.includes(value)) throw new TypeError("a value that contains itself has no plain JSON form");
  ancestors.push(value);
  try {
    if (Array.isArray(value)) return value.map((item) => write(item, ancestors));
    const out: Record<string, unknown> = {};
    const put = (key: string, item: unknown): void => {
      if (Object.prototype.hasOwnProperty.call(out, key)) {
        throw new TypeError(`two keys of a map are written as '${key}', so it has no plain JSON form`);
      }
      Object.defineProperty(out, key, { value: write(item, ancestors), enumerable: true, writable: true, configurable: true });
    };
    if (isCelMap(value)) {
      for (const { key, value: item } of value.entries.values()) put(keyText(key), item);
      return out;
    }
    if (!isCelRecord(value)) throw new TypeError("a host value has no plain JSON form");
    for (const [key, item] of Object.entries(value)) put(key, item);
    return out;
  } finally {
    ancestors.pop();
  }
}

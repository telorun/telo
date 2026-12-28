/** A value as a copy to another thread keeps it: CEL's wrapped integers as numbers, since a copy loses their type. */
import { refusal, sdk } from "./application-side.js";

export function crossing(value: unknown, place: string, owner: string): unknown {
  const at = (inner: unknown, key: string): unknown => crossing(inner, key, owner);
  if (value === null || (typeof value !== "object" && typeof value !== "function" && typeof value !== "symbol")) return value;
  if (Array.isArray(value)) return value.map((item, index) => at(item, `${place}[${index}]`));
  if (value instanceof Uint8Array) return value;
  if (sdk.isCelUint(value)) return sdk.integerInput(value) ?? value.value;
  const plain = sdk.isCelMap(value) ? sdk.hostValueOf(value) : value;
  if (sdk.isCelRecord(plain)) {
    return Object.fromEntries(Object.entries(plain as object).map(([key, inner]) => [key, at(inner, place === "" ? key : `${place}.${key}`)]));
  }
  throw refusal("ERR_RENDER_FAILED", `${owner}: '${place}' holds a value a document cannot; write it as text or a number.`);
}

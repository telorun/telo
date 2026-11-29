import { isRecord } from "./utils";

/** Structural equality of two manifest values: plain data and tagged sentinels,
 *  which are plain objects. What a re-derived copy of a value is compared with,
 *  where identity says nothing — every parse makes new objects. */
export function sameManifestValue(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    return a.every((item, index) => sameManifestValue(item, b[index]));
  }
  if (!isRecord(a) || !isRecord(b)) return false;
  // A key holding `undefined` is a key not written.
  const keys = Object.keys(a).filter((key) => a[key] !== undefined);
  const others = Object.keys(b).filter((key) => b[key] !== undefined);
  if (keys.length !== others.length) return false;
  return keys.every((key) => sameManifestValue(a[key], b[key]));
}

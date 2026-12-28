import type { DatasetRow, FieldValue } from "./dataset-contract.js";

/** One key of an order; `property` is a dimension or measure asked for. */
export interface Sort {
  property: string;
  direction: "ascending" | "descending";
}

/** Text by code point. `<` compares UTF-16 units, which puts an emoji before `～`. */
function compareText(left: string, right: string): number {
  const length = Math.min(left.length, right.length);
  for (let at = 0; at < length; at++) {
    const a = left.charCodeAt(at);
    const b = right.charCodeAt(at);
    if (a === b) continue;
    // Surrogates stand for what lies beyond every other unit.
    const beyondA = a >= 0xd800 && a <= 0xdfff;
    const beyondB = b >= 0xd800 && b <= 0xdfff;
    if (beyondA !== beyondB) return beyondA ? 1 : -1;
    return a - b;
  }
  return left.length - right.length;
}

/**
 * How any two present values of one field compare, everywhere outside a database: numbers and
 * instants by size, text by code point, false before true.
 */
export function compareValues(left: NonNullable<FieldValue>, right: NonNullable<FieldValue>): number {
  if (typeof left === "string" && typeof right === "string") return compareText(left, right);
  return left < right ? -1 : left > right ? 1 : 0;
}

/** The order of rows: `sort` first to last, then the other `dimensions` ascending, a missing
 *  value after every other in both directions. */
export function rowOrder(
  sort: readonly Sort[],
  dimensions: readonly string[],
): (left: DatasetRow, right: DatasetRow) => number {
  const sorted = new Set(sort.map((key) => key.property));
  const keys = [
    ...sort,
    ...dimensions.filter((name) => !sorted.has(name)).map((property): Sort => ({ property, direction: "ascending" })),
  ];
  return (left, right) => {
    for (const { property, direction } of keys) {
      const a = left[property] ?? null;
      const b = right[property] ?? null;
      if (a === null || b === null) {
        if (a !== b) return a === null ? 1 : -1;
        continue;
      }
      const compared = compareValues(a, b);
      if (compared !== 0) return direction === "descending" ? -compared : compared;
    }
    return 0;
  };
}

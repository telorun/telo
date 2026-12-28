import type { CelTimestamp } from "@telorun/sdk";
import {
  bucketBoundaryNanos,
  COMPARISON_SQL,
  SqlFragments,
  storeTimestampNanos,
  type SqlComparisonOperator,
} from "@telorun/sql";
import type { SqliteDb } from "./sqlite-driver-interface.js";

/**
 * How SQLite places an instant in buckets. It has no timestamp type, so an
 * instant is text its date functions read — a date first, then optionally a
 * time and an offset, UTC without one — and is compared as integer milliseconds.
 */

const BUCKET_INDEX = "telo_bucket_index";
const UNREADABLE_INSTANT = "telo_unreadable_instant";

const NANOS_PER_MILLI = 1_000_000n;

/** Milliseconds since the epoch, toward the past. */
function millisOf(nanos: bigint): number {
  const whole = nanos / NANOS_PER_MILLI;
  return Number(nanos % NANOS_PER_MILLI < 0n ? whole - 1n : whole);
}

/**
 * The date functions answer NULL for text they cannot read, and take a bare
 * number for a Julian day and `now` for this moment; whatever does not begin with
 * a date is therefore unreadable. A null value reaches the second function too and
 * comes back null. The seconds and the first three digits after them are read apart,
 * since the date functions round what is finer than a millisecond.
 */
export function sqliteInstantMillis(expression: SqlFragments): SqlFragments {
  return new SqlFragments()
    .text("COALESCE(unixepoch(CASE WHEN ")
    .append(expression)
    .text(" GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]*' THEN ")
    .append(expression)
    .text(" END) * 1000 + CASE WHEN instr(")
    .append(expression)
    .text(", '.') > 0 THEN CAST(ROUND(CAST(substr(")
    .append(expression)
    .text(", instr(")
    .append(expression)
    .text(`, '.'), 4) AS REAL) * 1000) AS INTEGER) ELSE 0 END, ${UNREADABLE_INSTANT}(`)
    .append(expression)
    .text("))");
}

export function sqliteTimeBucket(
  expression: SqlFragments,
  boundaries: readonly CelTimestamp[],
): SqlFragments {
  return new SqlFragments()
    .text(`CAST(${BUCKET_INDEX}(`)
    .append(sqliteInstantMillis(expression))
    .text(", ")
    .value(JSON.stringify(bucketBoundaryNanos(boundaries).map(millisOf)))
    .text(") AS INTEGER)");
}

export function sqliteInstantComparison(
  expression: SqlFragments,
  operator: SqlComparisonOperator,
  instant: CelTimestamp,
): SqlFragments {
  return sqliteInstantMillis(expression)
    .text(` ${COMPARISON_SQL[operator]} `)
    .value(millisOf(storeTimestampNanos(instant, "renderInstantComparison")));
}

/** Register the functions the rendering above calls. */
export function defineTimeBucketFunctions(sqlite: SqliteDb): void {
  let boundariesText: string | undefined;
  let boundaries: number[] = [];
  sqlite.defineFunction(BUCKET_INDEX, (millis: unknown, text: unknown) => {
    if (millis === null) return null;
    if (text !== boundariesText) {
      boundaries = JSON.parse(text as string) as number[];
      boundariesText = text as string;
    }
    return bucketIndex(Number(millis), boundaries);
  });
  sqlite.defineFunction(UNREADABLE_INSTANT, (value: unknown) => {
    if (value === null) return null;
    const written = typeof value === "string" ? `'${value.slice(0, 64)}'` : `a ${typeof value} value`;
    throw new Error(
      `SQLite cannot read ${written} as an instant: it must be text beginning with a date, as ` +
        `'2026-03-29', '2026-03-29T01:30:00Z' or '2026-03-29T01:30:00+01:00'.`,
    );
  });
}

/** The last boundary at or before the instant, unless that is the final one. */
function bucketIndex(millis: number, boundaries: readonly number[]): number | null {
  let low = 0;
  let high = boundaries.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (boundaries[middle] <= millis) low = middle + 1;
    else high = middle;
  }
  return low === 0 || low === boundaries.length ? null : low - 1;
}

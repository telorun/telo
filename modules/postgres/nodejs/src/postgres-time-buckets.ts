import type { CelTimestamp } from "@telorun/sdk";
import {
  bucketBoundaryNanos,
  COMPARISON_SQL,
  SqlFragments,
  storeTimestampNanos,
  utcInstantText,
  type SqlComparisonOperator,
} from "@telorun/sql";

/**
 * How PostgreSQL places an instant in buckets. An instant is a `timestamptz`:
 * the cast changes nothing on such a column, so its index still serves, reads
 * text by PostgreSQL's own rules in the session's zone, and fails on text it
 * cannot read.
 */
function instantOf(expression: SqlFragments): SqlFragments {
  return new SqlFragments().text("CAST(").append(expression).text(" AS timestamptz)");
}

/** `width_bucket` counts from 1, answering 0 before the first boundary and the
 *  boundary count from the last one on. */
export function postgresTimeBucket(
  expression: SqlFragments,
  boundaries: readonly CelTimestamp[],
): SqlFragments {
  const texts = bucketBoundaryNanos(boundaries).map((nanos) => utcInstantText(nanos, 6));
  return new SqlFragments()
    .text("(NULLIF(NULLIF(width_bucket(")
    .append(instantOf(expression))
    .text(", CAST(")
    .value(texts)
    .text(` AS timestamptz[])), 0), ${texts.length}) - 1)`);
}

const NANOS_PER_MILLI = 1_000_000n;

/**
 * A column holds microseconds, and an instant is its millisecond: one is compared
 * with where the bound millisecond begins or with where it ends. Neither wraps the
 * column, so its index serves.
 */
export function postgresInstantComparison(
  expression: SqlFragments,
  operator: SqlComparisonOperator,
  instant: CelTimestamp,
): SqlFragments {
  const nanos = storeTimestampNanos(instant, "renderInstantComparison");
  const begins = nanos - (((nanos % NANOS_PER_MILLI) + NANOS_PER_MILLI) % NANOS_PER_MILLI);
  const against = (comparison: SqlComparisonOperator, end = false) =>
    instantOf(expression)
      .text(` ${COMPARISON_SQL[comparison]} (CAST(`)
      .value(utcInstantText(begins, 6))
      .text(end ? " AS timestamptz) + interval '1 millisecond')" : " AS timestamptz))");
  const both = (first: SqlFragments, joined: "AND" | "OR", second: SqlFragments) =>
    new SqlFragments().text("(").append(first).text(` ${joined} `).append(second).text(")");
  switch (operator) {
    case "eq":
      return both(against("gte"), "AND", against("lt", true));
    case "ne":
      return both(against("lt"), "OR", against("gte", true));
    case "gt":
      return against("gte", true);
    case "lte":
      return against("lt", true);
    default:
      return against(operator);
  }
}

/** Rounded toward the past, so an instant's milliseconds lie in its own bucket. */
export function postgresInstantMillis(expression: SqlFragments): SqlFragments {
  return new SqlFragments()
    .text("CAST(FLOOR(EXTRACT(EPOCH FROM ")
    .append(instantOf(expression))
    .text(") * 1000) AS BIGINT)");
}

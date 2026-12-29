import type { CelTimestamp } from "@telorun/sdk";
import type { SqlDialect } from "./sql-connection.js";
import type { SqlComparisonOperator, SqlFragments } from "./sql-fragments.js";
import { storeTimestampNanos } from "./schema/store-instant-values.js";

/**
 * A dialect that reads an expression as an instant. Differing spellings of one
 * instant are equal, a value the engine cannot read as an instant fails the
 * statement, and engines agree to the millisecond: an instant finer than that is
 * the millisecond it lies in, in a bucket, a comparison and an answer alike. An expression may hold bound
 * values and may appear more than once in what is rendered, so a statement
 * groups by an alias of the result, never by rendering it again.
 */
export interface SqlTimeBucketDialect extends SqlDialect {
  /** The zero-based index of the bucket holding the instant. `boundaries`
   *  ascend: each starts a bucket and the last ends the last one. `NULL` for a
   *  null value, one before the first boundary, and one at or after the last.
   *  However many boundaries there are, they are one bound value. */
  renderTimeBucket(expression: SqlFragments, boundaries: readonly CelTimestamp[]): SqlFragments;

  /** The comparison of the instant with a bound one; unknown for a null value. */
  renderInstantComparison(
    expression: SqlFragments,
    operator: SqlComparisonOperator,
    instant: CelTimestamp,
  ): SqlFragments;

  /** The instant as integer milliseconds since the Unix epoch, for
   *  `readInt64Column` to read. */
  renderInstantMillis(expression: SqlFragments): SqlFragments;
}

/** True for a dialect that places instants in buckets. */
export function rendersTimeBuckets(dialect: SqlDialect): dialect is SqlTimeBucketDialect {
  const candidate = dialect as Partial<SqlTimeBucketDialect>;
  return (
    typeof candidate.renderTimeBucket === "function" &&
    typeof candidate.renderInstantComparison === "function" &&
    typeof candidate.renderInstantMillis === "function"
  );
}

/** Bucket boundaries in nanoseconds since the epoch, for a backend implementing
 *  {@link SqlTimeBucketDialect}. Throws unless they ascend. */
export function bucketBoundaryNanos(boundaries: readonly CelTimestamp[]): bigint[] {
  const nanos = boundaries.map((boundary, index) =>
    storeTimestampNanos(boundary, `renderTimeBucket: boundary ${index}`),
  );
  const fault = nanos.findIndex((value, index) => index > 0 && value <= nanos[index - 1]);
  if (fault > 0) throw new RangeError(`renderTimeBucket: boundary ${fault} is not after the one before it.`);
  return nanos;
}

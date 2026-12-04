import type { AggregationTemporality, HistogramDataPoint, NumberDataPoint } from "@telorun/sdk";
import { OtlpDecodeError } from "./otlp-decode-error.js";

/** What both wire encodings are held to once decoded: the rules of OTLP's data model a store cannot recover from. */

/** `AggregationTemporality`: 1 delta, 2 cumulative; unspecified is refused, since a store cannot guess it. */
export function temporalityOf(code: number, name: string): AggregationTemporality {
  if (code === 1) return "delta";
  if (code === 2) return "cumulative";
  throw new OtlpDecodeError(`metric "${name}" has no aggregation temporality`);
}

/** A count as a number; one beyond 2^53 loses its low digits, as it would in any JSON reader. */
export const countOf = (value: bigint): number => Number(value);

/** The points left once those flagged as holding no recorded value are dropped. */
export const present = (points: (NumberDataPoint | undefined)[]): NumberDataPoint[] =>
  points.filter((point): point is NumberDataPoint => point !== undefined);

/** A histogram point whose buckets fit its bounds: one more than there are bounds, or none at all for a count-only point. */
export function checkHistogram(name: string, point: HistogramDataPoint): HistogramDataPoint {
  if (point.bucketCounts.length === 0 && point.explicitBounds.length === 0) return { ...point, bucketCounts: [point.count] };
  if (point.bucketCounts.length !== point.explicitBounds.length + 1) {
    throw new OtlpDecodeError(
      `a histogram point of "${name}" has ${point.bucketCounts.length} bucket counts for ${point.explicitBounds.length} bounds; it needs one more count than bounds`,
    );
  }
  return point;
}

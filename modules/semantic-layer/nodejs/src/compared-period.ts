import { FIRST_INSTANT } from "./supported-years.js";
import { grainEnd, movedEnd, movedStart, type Grain, type Offset } from "./calendar.js";

interface Period {
  from: number;
  until: number;
}

/** The buckets of the compared period: ascending instants as a read takes them, and for each start
 *  that stands beside a bucket of the asked period, where that bucket starts. */
export interface ComparedBuckets {
  boundaries: number[];
  currentStart: Map<number, number>;
}

/** The period compared with an asked one, both ends moved back. */
export const comparedPeriod = (asked: Period, offset: Offset, zone: string): Period => ({
  from: movedStart(asked.from, offset, zone),
  until: movedEnd(asked.until, offset, zone),
});

/**
 * The compared buckets of `starts`, the asked period's own. Each begins at its start moved back
 * and ends where the next begins or the period does; one of a week or less is never wider than
 * its grain, so that no bucket takes in the days a shorter month leaves over. Those lie in
 * buckets of their own, beside none, which a cumulative measure still adds up. None reaches back
 * before year 1.
 */
export function comparedBuckets(starts: readonly number[], grain: Grain, offset: Offset, zone: string, compared: Period): ComparedBuckets {
  const currentStart = new Map<number, number>();
  for (const start of starts) {
    const moved = movedStart(start, offset, zone);
    // Where two starts meet, the first keeps the place.
    if (moved < compared.until && !currentStart.has(moved)) currentStart.set(moved, start);
  }
  const begun = [...currentStart.keys()].sort((left, right) => left - right);
  const boundaries: number[] = [];
  begun.forEach((start, index) => {
    const next = Math.min(begun[index + 1] ?? Infinity, compared.until);
    const end = grain === "month" || grain === "quarter" || grain === "year" ? next : Math.min(next, grainEnd(start, grain, zone));
    if (start < FIRST_INSTANT) {
      const asked = currentStart.get(start)!;
      currentStart.delete(start);
      if (end <= FIRST_INSTANT) return;
      currentStart.set(FIRST_INSTANT, asked);
    }
    boundaries.push(Math.max(start, FIRST_INSTANT));
    if (end < next || index === begun.length - 1) boundaries.push(end);
  });
  return { boundaries, currentStart };
}

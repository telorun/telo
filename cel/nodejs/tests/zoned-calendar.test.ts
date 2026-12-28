import { describe, expect, it } from "vitest";
import { civilTimeIn, instantOfCivilTime } from "../src/index.js";
import zones from "../src/signatures/time-zone-names.json" with { type: "json" };

const DAY = 86_400_000;
const WEEK = 7 * DAY;

/** The day since the epoch an instant falls on in a zone. */
function dayOf(instant: number, zone: string): number {
  const { year, month, day } = civilTimeIn(instant, zone);
  return Date.UTC(year, month - 1, day) / DAY;
}

function offsetOf(instant: number, zone: string): number {
  const { year, month, day, hour, minute, second } = civilTimeIn(instant, zone);
  return Date.UTC(year, month - 1, day, hour, minute, second) - instant;
}

describe("the instant of a local midnight", () => {
  // Every day either side of each offset change from 1970 to the middle of 2026: the earlier
  // instant where midnight repeats, the gap's end where it is skipped.
  it("is the first instant of its day in every listed zone", () => {
    const differing: string[] = [];
    for (const zone of zones.names) {
      let before = offsetOf(0, zone);
      for (let week = 1; week <= 2_948; week += 1) {
        const after = offsetOf(week * WEEK, zone);
        if (after === before) continue;
        before = after;
        for (let day = (week - 1) * 7; day <= week * 7 + 1; day += 1) {
          const date = new Date(day * DAY);
          const midnight = instantOfCivilTime(
            {
              year: date.getUTCFullYear(),
              month: date.getUTCMonth() + 1,
              day: date.getUTCDate(),
              hour: 0,
              minute: 0,
              second: 0,
            },
            zone,
          );
          if (dayOf(midnight, zone) < day || dayOf(midnight - 1_000, zone) >= day) {
            differing.push(`${zone} ${date.toISOString().slice(0, 10)}`);
          }
        }
      }
    }
    expect(differing).toEqual([]);
  }, 120_000);
});

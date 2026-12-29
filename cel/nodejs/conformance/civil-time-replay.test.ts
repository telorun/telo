/**
 * Runs the civil-time vectors: the instant `instantOfCivilTime` answers for a wall clock in
 * a zone, which the Rust twin's `instant_of_civil_time` answers too.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { instantOfCivilTime } from "../src/index.js";

/** Pinned, so that a deleted row fails the run. */
const CIVIL_TIME_ROWS = 19;

interface CivilTimeRow {
  readonly id: string;
  readonly zone: string;
  readonly wall: string;
  readonly expect: { readonly instant: string };
}

const directory = process.env.CEL_CONFORMANCE_DIR;
if (!directory) {
  throw new Error("CEL_CONFORMANCE_DIR must name the directory holding the CEL conformance vectors");
}
const { rows } = JSON.parse(readFileSync(join(directory, "civil-time.json"), "utf8")) as {
  readonly rows: readonly CivilTimeRow[];
};

describe("CEL conformance — the instant a wall clock names", () => {
  it("holds the pinned number of rows", () => {
    expect(rows).toHaveLength(CIVIL_TIME_ROWS);
  });

  it.each(rows)("$id", ({ zone, wall, expect: expected }) => {
    const [year, month, day, hour, minute, second] = wall.split(/[-T:]/).map(Number) as number[];
    const instant = instantOfCivilTime(
      { year: year!, month: month!, day: day!, hour: hour!, minute: minute!, second: second! },
      zone,
    );
    expect(new Date(instant).toISOString()).toBe(expected.instant.replace("Z", ".000Z"));
  });
});

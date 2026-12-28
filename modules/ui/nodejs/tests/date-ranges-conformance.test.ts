import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  dayStartInstant,
  presetInstants,
  presetRange,
  presetUnavailable,
  readHeldRange,
  readKeptRange,
  stepRange,
  weekNumber,
  wholeWeekNumber,
  writeHeldRange,
  type DateRangePreset,
  type DayRange,
  type HeldRange,
  type InstantRange,
  type RangeLength,
  type RequiredEnds,
  type WeekStart,
} from "../src/date-ranges.js";

type Clocked = { now: string; timeZone: string; weekStart: WeekStart };
type Row = { name: string } & (
  | ({ kind: "resolve"; preset: string; range: DayRange } & Clocked)
  | ({ kind: "unavailable"; preset: string; maximumLength?: RangeLength; requires?: RequiredEnds; unavailable: string | null } & Clocked)
  | { kind: "weekNumber"; day: string; weekStart: WeekStart; week: number }
  | { kind: "weekLabel"; range: DayRange; weekStart: WeekStart; week: number | null }
  | ({ kind: "step"; held: HeldRange; direction: "previous" | "next"; maximumLength?: RangeLength; result: DayRange | InstantRange | null } & Clocked)
  | ({ kind: "instants"; preset: string; range: InstantRange } & Clocked)
  | { kind: "dayStart"; day: string; timeZone: string; instant: string }
  | { kind: "write"; held: HeldRange; text: string }
  | { kind: "read"; text: string; names: string[]; instants?: boolean; read: object }
  | { kind: "kept"; kept: unknown; names: string[]; read: object }
);

const { presets, rows } = JSON.parse(readFileSync(new URL("../../conformance/date-ranges.json", import.meta.url), "utf8")) as {
  presets: DateRangePreset[];
  rows: Row[];
};
const preset = (name: string) => presets.find((candidate) => candidate.name === name)!;

/** What a row answers through the functions `@telorun/ui` exports. */
function answer(row: Row): unknown {
  switch (row.kind) {
    case "resolve":
      return presetRange(preset(row.preset), row, row.weekStart);
    case "instants":
      return presetInstants(preset(row.preset), row, row.weekStart);
    case "unavailable":
      return presetUnavailable(preset(row.preset), {
        now: row.now,
        timeZone: row.timeZone,
        weekStart: row.weekStart,
        maximumLength: row.maximumLength,
        requires: row.requires,
      });
    case "weekNumber":
      return weekNumber(row.day, row.weekStart);
    case "weekLabel":
      return wholeWeekNumber(row.range, row.weekStart);
    case "step":
      return stepRange(row.held, row.direction, {
        presets,
        now: row.now,
        timeZone: row.timeZone,
        weekStart: row.weekStart,
        maximumLength: row.maximumLength,
      });
    case "dayStart":
      return dayStartInstant(row.day, row.timeZone);
    case "write":
      return writeHeldRange(row.held);
    case "read":
      return readHeldRange(row.text, row.names, row.instants);
    case "kept": {
      const held = readKeptRange(row.kept, row.names);
      return held === undefined ? { dropped: true } : { held };
    }
  }
}

const expected = (row: Row): unknown => {
  switch (row.kind) {
    case "resolve":
    case "instants":
      return row.range;
    case "unavailable":
      return row.unavailable;
    case "weekNumber":
    case "weekLabel":
      return row.week;
    case "step":
      return row.result;
    case "dayStart":
      return row.instant;
    case "write":
      return row.text;
    case "read":
    case "kept":
      return row.read;
  }
};

describe("date-ranges.json", () => {
  it.each(rows)("$kind: $name", (row) => {
    expect(answer(row)).toEqual(expected(row));
  });
});

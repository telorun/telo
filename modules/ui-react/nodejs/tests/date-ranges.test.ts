import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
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
} from "../src/browser/date-ranges.js";

type Clocked = { now: string; timeZone: string; weekStart: WeekStart; device?: { now: string; timeZone: string } };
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

/** `ui`'s date range vectors: the renderer's arithmetic answers each row as `ui`'s reference does. */
const { presets, rows } = JSON.parse(readFileSync(new URL("../../../ui/conformance/date-ranges.json", import.meta.url), "utf8")) as {
  presets: DateRangePreset[];
  rows: Row[];
};
const preset = (name: string) => presets.find((candidate) => candidate.name === name)!;

function answer(row: Row): { answer: unknown; expected: unknown } {
  switch (row.kind) {
    case "resolve":
      return { answer: presetRange(preset(row.preset), row, row.weekStart), expected: row.range };
    case "instants":
      return { answer: presetInstants(preset(row.preset), row, row.weekStart), expected: row.range };
    case "unavailable":
      return {
        answer: presetUnavailable(preset(row.preset), { now: row.now, timeZone: row.timeZone, weekStart: row.weekStart, maximumLength: row.maximumLength, requires: row.requires }),
        expected: row.unavailable,
      };
    case "weekNumber":
      return { answer: weekNumber(row.day, row.weekStart), expected: row.week };
    case "weekLabel":
      return { answer: wholeWeekNumber(row.range, row.weekStart), expected: row.week };
    case "step":
      return {
        answer: stepRange(row.held, row.direction, { presets, now: row.now, timeZone: row.timeZone, weekStart: row.weekStart, maximumLength: row.maximumLength }),
        expected: row.result,
      };
    case "dayStart":
      return { answer: dayStartInstant(row.day, row.timeZone), expected: row.instant };
    case "write":
      return { answer: writeHeldRange(row.held), expected: row.text };
    case "read":
      return { answer: readHeldRange(row.text, row.names, row.instants), expected: row.read };
    case "kept": {
      const held = readKeptRange(row.kept, row.names);
      return { answer: held === undefined ? { dropped: true } : { held }, expected: row.read };
    }
  }
}

describe("the date range vectors", () => {
  it.each(rows)("$kind: $name", (row) => {
    // The device's clock and zone are set, so an answer reading them fails the row.
    const zone = process.env.TZ;
    const device = "device" in row ? row.device : undefined;
    if (device) {
      vi.useFakeTimers({ now: Date.parse(device.now), toFake: ["Date"] });
      process.env.TZ = device.timeZone;
    }
    try {
      const { answer: answered, expected } = answer(row);
      expect(answered).toEqual(expected);
    } finally {
      vi.useRealTimers();
      if (zone === undefined) delete process.env.TZ;
      else process.env.TZ = zone;
    }
  });
});

import { describe, expect, it } from "vitest";
import { bucketBoundaries, finestGrain, movedEnd, movedStart, type Grain, type WeekStart } from "../src/calendar.js";

const at = (text: string) => Date.parse(text);

const cut = (from: string, until: string, grain: Grain, timeZone: string, weekStart: WeekStart = "monday") =>
  bucketBoundaries({ from: at(from), until: at(until) }, grain, { timeZone, weekStart }, 1000)?.map((instant) =>
    new Date(instant).toISOString().replace(":00.000Z", "Z"),
  );

describe("where buckets begin", () => {
  it.each([
    ["a day of 23 hours", "2026-03-28T23:00Z", "2026-03-30T22:00Z", "Europe/Warsaw", ["2026-03-28T23:00Z", "2026-03-29T22:00Z", "2026-03-30T22:00Z"]],
    ["a skipped midnight", "2025-03-08T12:00Z", "2025-03-10T12:00Z", "America/Havana", ["2025-03-08T05:00Z", "2025-03-09T05:00Z", "2025-03-10T04:00Z", "2025-03-11T04:00Z"]],
    ["a midnight west of UTC that comes twice", "2025-11-02T04:00Z", "2025-11-03T06:00Z", "America/Havana", ["2025-11-02T04:00Z", "2025-11-03T05:00Z", "2025-11-04T05:00Z"]],
    ["a midnight east of UTC that comes twice", "2021-10-28T21:00Z", "2021-10-29T23:00Z", "Asia/Amman", ["2021-10-28T21:00Z", "2021-10-29T22:00Z", "2021-10-30T22:00Z"]],
    ["a midnight left again for an hour", "2010-11-07T02:30Z", "2010-11-08T04:00Z", "America/St_Johns", ["2010-11-07T02:30Z", "2010-11-08T03:30Z", "2010-11-09T03:30Z"]],
    ["a day the zone never had", "2011-12-29T12:00Z", "2011-12-31T12:00Z", "Pacific/Apia", ["2011-12-29T10:00Z", "2011-12-30T10:00Z", "2011-12-31T10:00Z", "2012-01-01T10:00Z"]],
  ])("days: %s", (_, from, until, zone, boundaries) => {
    expect(cut(from, until, "day", zone)).toEqual(boundaries);
  });

  it.each([
    ["one that comes twice is two", "2025-10-25T23:30Z", "2025-10-26T02:00Z", "Europe/Warsaw", ["2025-10-25T23:00Z", "2025-10-26T00:00Z", "2025-10-26T01:00Z", "2025-10-26T02:00Z"]],
    ["one that is skipped is none", "2026-03-29T00:30Z", "2026-03-29T02:00Z", "Europe/Warsaw", ["2026-03-29T00:00Z", "2026-03-29T01:00Z", "2026-03-29T02:00Z"]],
    ["the clock goes back half of one", "2025-04-05T13:15Z", "2025-04-05T16:00Z", "Australia/Lord_Howe", ["2025-04-05T13:00Z", "2025-04-05T14:00Z", "2025-04-05T15:30Z", "2025-04-05T16:30Z"]],
    ["an offset of quarters", "2026-01-01T00:00Z", "2026-01-01T01:00Z", "Asia/Kathmandu", ["2025-12-31T23:15Z", "2026-01-01T00:15Z", "2026-01-01T01:15Z"]],
  ])("hours: %s", (_, from, until, zone, boundaries) => {
    expect(cut(from, until, "hour", zone)).toEqual(boundaries);
  });

  it.each([
    ["monday", "2026-03-02T00:00Z"],
    ["saturday", "2026-02-28T00:00Z"],
    ["sunday", "2026-03-01T00:00Z"],
  ] as const)("a week from %s", (weekStart, first) => {
    expect(cut("2026-03-04T00:00Z", "2026-03-05T00:00Z", "week", "UTC", weekStart)![0]).toBe(first);
  });

  it("a quarter and a year begin with their first month", () => {
    expect(cut("2026-05-20T00:00Z", "2026-07-02T00:00Z", "quarter", "UTC")).toEqual(["2026-04-01T00:00Z", "2026-07-01T00:00Z", "2026-10-01T00:00Z"]);
    expect(cut("2026-05-20T00:00Z", "2026-07-02T00:00Z", "year", "Europe/Warsaw")).toEqual(["2025-12-31T23:00Z", "2026-12-31T23:00Z"]);
  });

  it("an empty period has none, and one past the most is refused", () => {
    expect(cut("2026-01-01T00:00Z", "2026-01-01T00:00Z", "day", "UTC")).toEqual([]);
    const day = { from: 0, until: 86_400_000 };
    const calendar = { timeZone: "UTC", weekStart: "monday" } as const;
    expect(bucketBoundaries(day, "hour", calendar, 24)).toHaveLength(25);
    expect(bucketBoundaries(day, "hour", calendar, 23)).toBeUndefined();
  });
});

it("the finest grain within the most buckets, a day never cut finer", () => {
  const calendar = { timeZone: "Europe/Warsaw", weekStart: "monday" } as const;
  const day = { from: at("2026-03-28T23:00Z"), until: at("2026-03-29T22:00Z") };
  expect(finestGrain(day, calendar, 300, false)).toBe("hour");
  expect(finestGrain(day, calendar, 22, false)).toBe("day");
  expect(finestGrain(day, calendar, 300, true)).toBe("day");
  expect(finestGrain({ from: 0, until: at("2026-01-01T00:00Z") }, calendar, 3, false)).toBe("year");
});

describe("a period moved back", () => {
  const month = { unit: "month", count: 1 } as const;

  it("a start on a day the month lacks becomes its last, an end the month's end", () => {
    expect(movedStart(at("2026-03-30T00:00Z"), month, "UTC")).toBe(at("2026-02-28T00:00Z"));
    expect(movedEnd(at("2026-03-31T00:00Z"), month, "UTC")).toBe(at("2026-03-01T00:00Z"));
    expect(movedStart(at("2024-02-29T00:00Z"), { unit: "year", count: 1 }, "UTC")).toBe(at("2023-02-28T00:00Z"));
  });

  it("keeps the wall clock, and elapsed time for an hour", () => {
    const noonInWarsaw = at("2026-04-05T10:30Z");
    expect(movedStart(noonInWarsaw, month, "Europe/Warsaw")).toBe(at("2026-03-05T11:30Z"));
    expect(movedStart(noonInWarsaw, { unit: "hour", count: 24 }, "Europe/Warsaw")).toBe(at("2026-04-04T10:30Z"));
  });
});

import { describe, expect, it } from "vitest";
import { intervalContains } from "../src/time-interval.js";

const at = (iso: string) => Date.parse(iso);

describe("intervalContains", () => {
  it("reads the window in its location", () => {
    const window = { times: [{ start: "09:00", end: "17:00" }], location: "America/New_York" };
    expect(intervalContains(window, at("2026-01-05T14:00:00Z"))).toBe(true); // 09:00 EST
    expect(intervalContains(window, at("2026-01-05T13:59:00Z"))).toBe(false);
    expect(intervalContains(window, at("2026-07-06T13:00:00Z"))).toBe(true); // 09:00 EDT
  });

  it("wraps a time range past midnight and ends 24:00 at the day's end", () => {
    expect(intervalContains({ times: [{ start: "22:00", end: "06:00" }] }, at("2026-01-05T03:00:00Z"))).toBe(true);
    expect(intervalContains({ times: [{ start: "22:00", end: "06:00" }] }, at("2026-01-05T06:00:00Z"))).toBe(false);
    expect(intervalContains({ times: [{ start: "18:00", end: "24:00" }] }, at("2026-01-05T23:59:00Z"))).toBe(true);
  });

  it("wraps a weekday range past Sunday", () => {
    const weekend = { weekdays: ["friday:monday"] };
    expect(intervalContains(weekend, at("2026-01-04T12:00:00Z"))).toBe(true); // Sunday
    expect(intervalContains(weekend, at("2026-01-06T12:00:00Z"))).toBe(false); // Tuesday
  });

  it("counts a negative day of the month from its end, and reads months by name", () => {
    expect(intervalContains({ daysOfMonth: ["-1"] }, at("2026-02-28T12:00:00Z"))).toBe(true);
    expect(intervalContains({ daysOfMonth: ["-1"] }, at("2026-03-28T12:00:00Z"))).toBe(false);
    expect(intervalContains({ months: ["june:august"], years: ["2026"] }, at("2026-07-01T00:00:00Z"))).toBe(true);
    expect(intervalContains({ months: ["june:august"], years: ["2027"] }, at("2026-07-01T00:00:00Z"))).toBe(false);
  });
});

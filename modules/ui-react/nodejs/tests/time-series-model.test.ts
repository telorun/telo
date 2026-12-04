import { describe, expect, it } from "vitest";
import { extentOf, finiteValue, formatValue, hasValues, instantsIn, nearestInstant, niceTicks, rangeBetween, readSeries, runsOf, scaledAround, stacked } from "../src/browser/time-series-model.js";

const at = (minute: number) => Date.UTC(2026, 10, 5, 10, minute);
const series = (values: unknown[]) => readSeries([{ labels: { host: "a" }, points: values.map((value, index) => ({ time: new Date(at(index)).toISOString(), value })) }]);

describe("the values of a time series", () => {
  it("holds NaN, either infinity, null and text that is no number as gaps, and a number or the text of one as a value", () => {
    expect([1, "2.5", "NaN", "+Inf", "-Inf", Number.NaN, Infinity, null, "", "x", undefined].map(finiteValue)).toEqual([1, 2.5, null, null, null, null, null, null, null, null, null]);
  });

  it("is split into runs by its gaps, so a gap is never drawn across", () => {
    expect(runsOf(series([1, 2, "NaN", 4, "+Inf", 6, 7])[0].points).map((run) => run.map((point) => point.v))).toEqual([[1, 2], [4], [6, 7]]);
    expect(runsOf(series(["NaN", "-Inf"])[0].points)).toEqual([]);
  });

  it("leaves out a point whose time is unreadable and puts the rest in time order", () => {
    const read = readSeries([{ labels: {}, points: [{ time: new Date(at(2)).toISOString(), value: 2 }, { time: "yesterday", value: 9 }, { time: new Date(at(1)).toISOString(), value: 1 }] }]);
    expect(read[0].points).toEqual([{ t: at(1), v: 1 }, { t: at(2), v: 2 }]);
  });

  it("has no value to draw when every point is a gap or lies outside the range", () => {
    expect(hasValues(series(["NaN", "+Inf"]), { from: at(0), to: at(1) })).toBe(false);
    expect(hasValues(series([1, 2]), { from: at(5), to: at(6) })).toBe(false);
    expect(hasValues(series([1, 2]), { from: at(1), to: at(6) })).toBe(true);
    expect(extentOf([])).toBeUndefined();
  });
});

describe("the readout's instant", () => {
  it("is the nearest instant a shown series holds a point at, the earlier one on a tie", () => {
    const instants = instantsIn(series([1, 2, 3, 4]), { from: at(0), to: at(3) });
    expect(nearestInstant(instants, at(2) + 20_000)).toBe(at(2));
    expect(nearestInstant(instants, at(2) + 40_000)).toBe(at(3));
    expect(nearestInstant(instants, at(1) + 30_000)).toBe(at(1));
    expect(nearestInstant(instants, at(-9))).toBe(at(0));
  });
});

describe("a stacked chart", () => {
  it("adds each series to those before it at the instants they share, and a gap stays one", () => {
    const [a, b] = [series([1, 2, 3])[0], series([10, "NaN", 30])[0]];
    expect(stacked([a, b]).map((each) => each.points.map((point) => point.v))).toEqual([[1, 2, 3], [11, null, 33]]);
  });
});

describe("zooming", () => {
  it("takes the span between two fractions of the range in order, and nothing for an empty span", () => {
    const range = { from: 0, to: 1000 };
    expect(rangeBetween(range, 0.75, 0.25)).toEqual({ from: 250, to: 750 });
    expect(rangeBetween(range, 0.5, 0.5)).toBeUndefined();
  });

  it("halves the range around a centre inside the whole, and returns the whole when it doubles past it", () => {
    const whole = { from: 0, to: 1000 };
    expect(scaledAround(whole, 500, 0.5, whole)).toEqual({ from: 250, to: 750 });
    expect(scaledAround({ from: 0, to: 1000 }, 0, 0.5, whole)).toEqual({ from: 0, to: 500 });
    expect(scaledAround({ from: 250, to: 750 }, 500, 2, whole)).toEqual(whole);
  });
});

describe("the axis", () => {
  it("has round ticks covering the data, and a span for a flat one", () => {
    expect(niceTicks(0, 97)).toEqual([0, 25, 50, 75, 100]);
    const flat = niceTicks(5, 5);
    expect(flat[0]).toBeLessThan(5);
    expect(flat[flat.length - 1]).toBeGreaterThan(5);
  });

  it("writes a value in its format, every tick of an axis in one unit", () => {
    expect(formatValue(0.256, "percent", "en")).toBe("25.6%");
    expect(formatValue(1536, "bytes", "en")).toBe("1.5 KiB");
    expect(formatValue(512, "bytes", "en", 5 * 1024 ** 2)).toBe("0 MiB");
    expect(formatValue(90, "duration", "en")).toBe("1.5m");
    expect(formatValue(1234.5, "number", "de")).toBe("1.234,5");
  });
});

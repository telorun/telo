import { celTimestampFromMillis } from "@telorun/sdk";
import { describe, expect, it } from "vitest";
import type { DatasetSettings, FieldType, WrittenFilter } from "../src/dataset-contract.js";
import { filteredPeriod, readFilters } from "../src/filter-values.js";

const at = (text: string) => Date.parse(text);

const settings: DatasetSettings = {
  name: "sales",
  dimensions: Object.fromEntries((["text", "integer", "number", "boolean", "date", "instant"] as const).map((type: FieldType) => [type, { type }])),
  measures: {},
  limits: { rows: 1, timeBuckets: 1, dimensions: 1, measures: 1, durationMs: 1 },
};

const read = (dimension: FieldType, operator: WrittenFilter["operator"], value?: unknown) =>
  readFilters([{ dimension, operator, value }], settings, "Europe/Warsaw", "filter").map((filter) => {
    const { dimension: name, ...compared } = filter;
    return compared;
  });

describe("a time compared", () => {
  it("a day beside an instant is its start in the zone asked for", () => {
    expect(read("instant", "gte", "2026-03-29")).toEqual([{ operator: "gte", value: at("2026-03-28T23:00Z") }]);
    expect(read("instant", "lt", celTimestampFromMillis(at("2026-03-29T12:00Z")))).toEqual([{ operator: "lt", value: at("2026-03-29T12:00Z") }]);
  });

  // A dashboard's period arrives as instants: midnights of the viewer's zone, whatever holds the days.
  it("an instant beside a day keeps the days that began by then", () => {
    const [midnight, noon] = ["2026-03-28T23:00Z", "2026-03-29T10:00Z"];
    const [day, next] = [at("2026-03-29"), at("2026-03-30")];
    expect(read("date", "gte", midnight)).toEqual([{ operator: "gte", value: day }]);
    expect(read("date", "lt", midnight)).toEqual([{ operator: "lt", value: day }]);
    expect(read("date", "gte", noon)).toEqual([{ operator: "gte", value: next }]);
    expect(read("date", "lt", noon)).toEqual([{ operator: "lt", value: next }]);
    expect(read("date", "eq", noon)).toEqual([{ operator: "in", value: [] }]);
  });

  it("the period of the filters on it, an inclusive end read as the exclusive one after it", () => {
    const period = (dimension: FieldType, ...filters: [WrittenFilter["operator"], unknown][]) =>
      filteredPeriod(readFilters(filters.map(([operator, value]) => ({ dimension, operator, value })), settings, "UTC", "filter"), dimension, dimension === "date");
    expect(period("instant", ["gt", "2026-01-01"], ["lte", "2026-02-01"], ["lt", "2026-03-01"])).toEqual({ from: at("2026-01-01") + 1, until: at("2026-02-01") + 1 });
    expect(period("date", ["gte", "2026-01-01"], ["lte", "2026-01-31"])).toEqual({ from: at("2026-01-01"), until: at("2026-02-01") });
    expect(period("date", ["eq", "2026-01-31"])).toEqual({ from: at("2026-01-31"), until: at("2026-02-01") });
    expect(period("instant", ["lt", "2026-03-01"])).toEqual({ until: at("2026-03-01") });
  });
});

it("a whole number compared with a fraction keeps the same records", () => {
  expect(read("integer", "gt", 1.5)).toEqual([{ operator: "gte", value: 2 }]);
  expect(read("integer", "lte", 1.5)).toEqual([{ operator: "lte", value: 1 }]);
  expect(read("integer", "in", [1, 1.5, 9007199254740993n])).toEqual([{ operator: "in", value: [1, 9007199254740993n] }]);
});

it("a number beyond every int64 is passed by every whole number or by none", () => {
  const [none, least, greatest] = [[{ operator: "in", value: [] }], [{ operator: "gte", value: -(2n ** 63n) }], [{ operator: "lte", value: 2n ** 63n - 1n }]];
  expect((["lt", "lte", "gt", "gte", "eq"] as const).map((operator) => read("integer", operator, 1e30))).toEqual([greatest, greatest, none, none, none]);
  expect((["lt", "gt"] as const).map((operator) => read("integer", operator, -1e30))).toEqual([none, least]);
  expect(read("integer", "gte", 2 ** 63)).toEqual(none);
  expect(read("integer", "lte", -(2n ** 63n))).toEqual([{ operator: "lte", value: -(2n ** 63n) }]);
  expect(read("integer", "in", [1, 1e30])).toEqual([{ operator: "in", value: [1] }]);
});

it("no record passes a comparison with nothing", () => {
  expect(read("text", "eq", null)).toEqual([{ operator: "in", value: [] }]);
});

describe("refuses, naming the filter", () => {
  it.each([
    ["integer", "eq", "five", "filter 1: 'integer' holds whole numbers, and is compared with the text 'five'."],
    ["instant", "gte", "2026-02-30", "filter 1: 'instant' holds times, and is compared with the text '2026-02-30'."],
    ["boolean", "in", true, "filter 1: 'in' takes a list, and 'boolean' is given a boolean."],
    ["number", "contains", "1", "filter 1: 'number' holds no text, and 'contains' looks for one."],
    ["text", "eq", undefined, "filter 1: 'text' is compared with no value."],
  ] as const)("%s %s %s", (dimension, operator, value, message) => {
    expect(() => read(dimension, operator, value)).toThrow(expect.objectContaining({ code: "ERR_INPUT_INVALID", message }));
  });

  it("a name the dataset lacks", () => {
    expect(() => readFilters([{ dimension: "toString", operator: "absent" }], settings, "UTC", "filter")).toThrow("filter 1: 'toString' is no dimension of sales.");
  });
});

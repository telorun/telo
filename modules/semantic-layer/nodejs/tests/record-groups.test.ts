import { expect, it } from "vitest";
import type { Aggregate } from "../src/measure-declaration.js";
import type { FieldType, FieldValue } from "../src/dataset-contract.js";
import { groupRecords } from "../src/record-groups.js";

const figure = (aggregate: Aggregate, type: FieldType, values: FieldValue[]) =>
  groupRecords(values, { dimensions: [], measures: ["figure"], filters: [], sort: [] }, () => null, {
    figure: { aggregate, field: { type }, value: (value) => value },
  })[0].figure;

it("adds fractions without losing the small ones, and whole numbers exactly", () => {
  expect(figure("sum", "number", [0.1, 0.2, 0.3])).toBe(0.6);
  expect(figure("sum", "number", [1e16, 1.5, -1e16])).toBe(1.5);
  expect(figure("sum", "integer", [2 ** 53, 1n, 0])).toBe(9007199254740993n);
});

it("an average, a smallest and a largest pass over what holds nothing", () => {
  expect(figure("avg", "number", [1, null, 2])).toBe(1.5);
  expect(figure("min", "integer", [null, 3n, 2])).toBe(2);
  expect(figure("max", "text", ["～", null, "😀"])).toBe("😀");
  expect(figure("sum", "number", [null])).toBeNull();
  expect(figure("count", "integer", [null, 1, 2])).toBe(2);
});

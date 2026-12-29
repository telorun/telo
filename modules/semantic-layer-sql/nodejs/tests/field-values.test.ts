import { expect, it } from "vitest";
import { readField } from "../src/field-values.js";

it("reads what engines answer for one value alike", () => {
  expect(readField("12.00", { type: "integer" }, "total")).toBe(12);
  expect(readField("9007199254740993", { type: "integer" }, "total")).toBe(9007199254740993n);
  // A large double is written with an exponent, or answered as the number it is.
  expect(readField("1e+15", { type: "integer" }, "total")).toBe(1e15);
  expect(readField("1.2676506002282294e+30", { type: "integer" }, "total")).toBe(2n ** 100n);
  expect(readField(2 ** 100, { type: "integer" }, "total")).toBe(2n ** 100n);
  expect(readField("12.50", { type: "number" }, "total")).toBe(12.5);
  expect(readField("-1", { type: "date" }, "day")).toBe(-86_400_000);
  expect(readField(null, { type: "text" }, "region")).toBeNull();
});

it("refuses a value its type cannot hold, naming where", () => {
  expect(() => readField("12.5", { type: "integer" }, "the measure 'total'")).toThrow("the measure 'total' holds '12.5', which is not a whole number.");
  expect(() => readField("1.5e-3", { type: "integer" }, "the measure 'total'")).toThrow("the measure 'total' holds '1.5e-3', which is not a whole number.");
  expect(() => readField("north", { type: "number" }, "the measure 'total'")).toThrow("the measure 'total' holds 'north', which is not a number.");
});

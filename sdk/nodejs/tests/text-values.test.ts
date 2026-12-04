import { describe, expect, it } from "vitest";
import { textValuesFromSources } from "../src/text-values.js";

describe("textValuesFromSources", () => {
  const bindings = { sample: { labels: { service: "api", region: "eu" }, value: 0.75 } };

  it("merges an object's members and a scalar named by its last segment, in order", () => {
    expect(textValuesFromSources(["sample/labels", "sample/value"], bindings)).toEqual({
      service: "api",
      region: "eu",
      value: 0.75,
    });
  });

  it("lets a later source replace an earlier name", () => {
    const shadowing = { a: { value: 1, kept: "x" }, b: { value: 2 } };
    expect(textValuesFromSources(["a", "b"], shadowing)).toEqual({ value: 2, kept: "x" });
  });

  it("reads a relative pointer through the caller and skips a source naming nothing", () => {
    const relative = (pointer: string) => (pointer === "0/data" ? { code: "E1" } : undefined);
    expect(textValuesFromSources(["0/data", "nothing/here", "sample/value"], bindings, relative)).toEqual({
      code: "E1",
      value: 0.75,
    });
  });
});

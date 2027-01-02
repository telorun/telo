import { describe, expect, it } from "vitest";
import { create } from "../src/equals.js";

// The controller is driven directly: no manifest can produce a host `Date` or `Map`.
describe("Assert.Equals over instances that are not plain objects", () => {
  it.each([
    ["dates", new Date(2024, 0, 1), new Date(2024, 5, 15)],
    ["maps", new Map([["k", 1]]), new Map([["k", 2]])],
  ])("refuses distinct %s", async (_, actual, expected) => {
    const quiet = { write: () => true };
    const equals = await create({ metadata: { name: "equals" } }, {
      env: {},
      stdout: quiet,
      stderr: quiet,
    } as never);
    expect(() => equals.invoke({ actual, expected })).toThrow(
      expect.objectContaining({ code: "ERR_ASSERTION_FAILED" }),
    );
  });
});

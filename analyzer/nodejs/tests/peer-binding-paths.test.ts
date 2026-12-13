import { describe, expect, it } from "vitest";
import { entryBoundary, navigatePath } from "../src/index.js";

// A map key holding a dot is one key of the entry a rule binds, never two.
describe("a peer entry under a key holding a dot", () => {
  it("is navigated to as one key", () => {
    const value = { tables: { "a.b": { ref: "x" }, a: { b: { ref: "y" } } } };
    expect(navigatePath(value, 'tables["a.b"].ref')).toBe("x");
    expect(navigatePath(value, "tables.a.b.ref")).toBe("y");
  });

  it("bounds its entry at that key", () => {
    expect(entryBoundary('tables["a.b"].columns[0].ref', "tables.{}.columns[].ref")).toBe('tables["a.b"]');
  });
});

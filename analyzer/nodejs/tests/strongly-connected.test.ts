import { describe, expect, it } from "vitest";
import { stronglyConnected } from "../src/strongly-connected.js";

describe("stronglyConnected", () => {
  it("numbers a component after every one it leads to", () => {
    expect(stronglyConnected([[1], [2], [1, 3], [], [0]])).toEqual([2, 1, 1, 0, 3]);
  });

  it("walks a chain of 20,000 nodes into 20,000 components", () => {
    const length = 20_000;
    const chain = Array.from({ length }, (_, node) => (node + 1 < length ? [node + 1] : []));
    expect(new Set(stronglyConnected(chain)).size).toBe(length);
  });
});

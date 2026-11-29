import { describe, expect, it } from "vitest";
import { movePointer, relocatePointer } from "./json-pointer";

describe("moving an item of a list", () => {
  it("lands at the index, past the end last, and leaves an index that is not there alone", () => {
    expect(movePointer({ l: ["a", "b", "c"] }, "/l/0", 2)).toEqual({ l: ["b", "c", "a"] });
    expect(movePointer({ l: ["a", "b", "c"] }, "/l/2", 0)).toEqual({ l: ["c", "a", "b"] });
    expect(movePointer({ l: ["a", "b"] }, "/l/0", 9)).toEqual({ l: ["b", "a"] });
    expect(movePointer({ l: ["a"] }, "/l/3", 0)).toEqual({ l: ["a"] });
  });
});

describe("relocating an item into another list", () => {
  const steps = { steps: [{ name: "a" }, { name: "b", then: [{ name: "c" }] }] };

  it("is written against the document before the move", () => {
    expect(relocatePointer(steps, "/steps/0", "/steps/1/then", 1)).toEqual({
      steps: [{ name: "b", then: [{ name: "c" }, { name: "a" }] }],
    });
    expect(relocatePointer(steps, "/steps/1/then/0", "/steps", 0)).toEqual({
      steps: [{ name: "c" }, { name: "a" }, { name: "b", then: [] }],
    });
  });

  it("is nothing into the item itself or a list that is not there", () => {
    expect(relocatePointer(steps, "/steps/1", "/steps/1/then", 0)).toEqual(steps);
    expect(relocatePointer(steps, "/steps/0", "/steps/1/else", 0)).toEqual(steps);
  });
});

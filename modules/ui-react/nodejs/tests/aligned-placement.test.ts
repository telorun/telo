import { describe, expect, it } from "vitest";
import { alignedBox } from "../src/browser/controls/aligned-placement.js";

/** A list of entries 28 high with a padding of 4, opened on the one at `index`. */
const listOf = (count: number, index: number) => ({ height: count * 28 + 8, entryMiddle: 4 + index * 28 + 14, entryHeight: 28 });

/** Where the entry opened on is drawn. */
const middleOf = (list: { entryMiddle: number }, box: { top: number; scroll: number }) => box.top + list.entryMiddle - box.scroll;

describe("a list placed over its trigger", () => {
  it("shows whole, its entry on the trigger", () => {
    for (const index of [0, 1, 3]) {
      const list = listOf(4, index);
      const box = alignedBox(400, list, 800)!;
      expect([box.height, box.scroll, middleOf(list, box)]).toEqual([120, 0, 400]);
    }
  });

  it("is cut at either edge of the viewport, scrolled so its entry stays on the trigger", () => {
    for (const index of [0, 25, 49]) {
      const list = listOf(50, index);
      const box = alignedBox(400, list, 800)!;
      expect([box.top >= 8, box.top + box.height <= 792, middleOf(list, box)]).toEqual([true, true, 400]);
      expect(box.scroll).toBeLessThanOrEqual(list.height - box.height);
    }
  });

  it("is not placed where a short list would not show whole, or too little of a long one", () => {
    expect(alignedBox(780, listOf(4, 3), 800)).toBeNull();
    expect(alignedBox(770, listOf(4, 0), 800)).toBeNull();
    expect(alignedBox(30, listOf(4, 3), 800)).toBeNull();
    expect(alignedBox(760, listOf(50, 0), 800)).toBeNull();
    expect(alignedBox(760, listOf(50, 49), 800)).not.toBeNull();
  });

  it("is not placed where its trigger is out of the viewport", () => {
    expect(alignedBox(-10, listOf(50, 25), 800)).toBeNull();
    expect(alignedBox(900, listOf(50, 25), 800)).toBeNull();
  });
});

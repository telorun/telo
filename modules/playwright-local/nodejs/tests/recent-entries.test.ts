import { expect, it } from "vitest";
import { RecentEntries } from "../src/recent-entries.js";

it("keeps the latest entries under the ordinals they were added with", () => {
  const entries = new RecentEntries<string>(3);
  for (const value of ["a", "b", "c", "d", "e"]) entries.add(value);

  expect(entries.get(2)).toBeUndefined();
  expect(entries.get(3)).toBe("c");
  expect(entries.page(0, 2, () => true)).toEqual({ entries: [{ index: 3, value: "c" }, { index: 4, value: "d" }], next: 4 });
  expect(entries.page(4, 2, () => true)).toEqual({ entries: [{ index: 5, value: "e" }], next: null });
});

import { expect, it } from "vitest";
import { patternMatcher, searchSnapshot, textMatcher } from "../src/snapshot-search.js";

const SNAPSHOT = `- main [ref=e1]:
  - list [ref=e2]:
    - listitem: one
    - listitem: two
    - listitem: three
    - listitem: four
    - listitem: five
    - listitem: six
  - button "Buy" [ref=e9]
  - text: a
  - text: b
  - text: c
  - text: d
  - link "Help" [ref=e14]`;

it("shows a match under its ancestors with the lines around it", () => {
  expect(searchSnapshot(SNAPSHOT, textMatcher("SIX"))).toEqual({
    total: 1,
    excerpt: `- main [ref=e1]:
  - list [ref=e2]:
    ...
    - listitem: three
    - listitem: four
    - listitem: five
    - listitem: six
  - button "Buy" [ref=e9]
  - text: a
  - text: b
...`,
  });
});

it("counts every match and shows no more than asked for", () => {
  const { total, excerpt } = searchSnapshot(SNAPSHOT, patternMatcher("/^\\s*- (LISTITEM|link)/i"), 1);
  expect(total).toBe(7);
  expect(excerpt).not.toContain("Help");
});

it("reads a pattern that would hold a backtracking engine", () => {
  expect(patternMatcher("(a+)+$")(`${"a".repeat(50_000)}!`)).toBe(false);
});

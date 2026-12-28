/**
 * A reader of the finished PDF gives back text that ran off the paper too, and a table long enough to
 * matter takes a minute to set, so the lines are judged here, a character being ten points wide.
 */
import { describe, expect, it } from "vitest";
import { tableBlock } from "../src/table-blocks.js";
import { halved, lined, type Run } from "../src/text-pieces.js";

const measuring = { size: 10, width: (text: string) => 10 * text.length };
const written = (runs: readonly Run[]) => runs.map(({ text }) => text).join("");

describe("text without a space", () => {
  it.each([
    ["very long", [{ text: "see " }, { text: "x".repeat(20_000), bold: true }]],
    ["in several styles", Array.from({ length: 40 }, (_, at) => ({ text: "abcd", bold: at % 2 === 0 }))],
  ])("%s is broken into lines of the room it has, and none of it is lost", (_, runs: Run[]) => {
    const text = lined(runs, 300, measuring);
    expect(written(text).replaceAll("\n", "")).toBe(written(runs));
    expect(Math.max(...written(text).split(/\s/).map((line) => line.length))).toBe(30);
    expect(text.map(({ bold }) => bold)).toEqual(runs.map(({ bold }) => bold));
  });

  it("keeps an accent with its letter, and an emoji whole", () => {
    const letters = "e\u0301👩‍💻".repeat(200);
    const lines = written(lined([{ text: letters }], 105, measuring)).split("\n");
    expect(lines.join("")).toBe(letters);
    for (const line of lines) expect(line).toMatch(/^(?:e\u0301|👩‍💻)/u);
  });

  it("is cut in its middle where a page ends, each half one run", () => {
    expect(halved([{ text: "x".repeat(300) }])).toEqual([[{ text: "x".repeat(150) }], [{ text: "x".repeat(150) }]]);
  });
});

it("a table of ten thousand lines of words has a width for each column", () => {
  const cell = (text: string) => ({ runs: [{ text }] });
  const body = Array.from({ length: 10_000 }, () => [cell("a customer wrote a comment of some fifteen words here for us to read and answer")]);
  expect(tableBlock({ head: [[cell("Comment")]], body, aligns: ["left"], headings: 0 }, 0, 500, measuring)).toMatchObject({ type: "table", rows: { length: 10_000 } });
});

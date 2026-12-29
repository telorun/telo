/** Which heights meet the end of a page is chosen here; a real report shows a page too full by a point only by chance. */
import { expect, it } from "vitest";
import { keep, paginate, pieceBlock, stack, type Block, type Piece } from "../src/pagination.js";

const PAGE = 100;
/** A text of so many points, cut in two where it must be. */
const text = (name: string, height: number): Piece => ({ x: 0, width: 10, height, node: { name }, split: () => (height < 2 ? undefined : [text(name, height / 2), text(name, height / 2)]) });
const chart = (name: string, height: number): Piece => ({ x: 0, width: 10, height, node: { name } });
const title = (name: string, height: number) => pieceBlock(text(name, height), true);
const row = (...cells: Block[]) => keep({ type: "columns", cells });
/** The names on each page, in the order placed. */
const pagesOf = async (block: Block) => {
  const pages: string[][] = [];
  for (const { page, piece } of await paginate(block, PAGE, async () => {})) (pages[page] ??= []).push((piece.node as { name: string }).name);
  return pages;
};

it.each<[string, Block, string[][]]>([
  ["a text almost a page high", pieceBlock(text("note", 95)), [["report", "panel", "note"], ["note"]]],
  ["a table whose first line is", { type: "table", header: [pieceBlock(chart("head", 5))], rows: [pieceBlock(text("line", 94)), pieceBlock(text("next", 5))] }, [["report", "panel", "head", "line"], ["head", "line", "next"]]],
  ["charts that fill a page without the titles", stack(5, [row(pieceBlock(chart("one", 40))), row(pieceBlock(chart("two", 40)))]), [["report", "panel", "one"], ["two"]]],
])("%s stands under its titles, not on a page after them", async (_, content, pages) => {
  expect(await pagesOf(stack(2, [title("report", 10), stack(2, [row(keep(stack(2, [title("panel", 6), content])))])]))).toEqual(pages);
});

it("a chart the titles leave too little room is drawn lower under them", async () => {
  const drawn = (height: number): Piece => ({ ...chart("chart", height), lowered: drawn });
  const placed = await paginate(stack(2, [title("report", 10), row(keep(stack(2, [title("panel", 6), pieceBlock(drawn(90))])))]), PAGE, async () => {});
  expect(placed.map(({ page, y, piece }) => [page, y, piece.height])).toEqual([[0, 0, 10], [0, 12, 6], [0, 20, 80]]);
});

it("header lines that take most of a page stand once, and the lines under them have whole pages", async () => {
  const table: Block = { type: "table", header: [pieceBlock(text("head", 95))], rows: [40, 40, 40].map((height, at) => pieceBlock(text(`line ${at}`, height))) };
  expect(await pagesOf(table)).toEqual([["head"], ["line 0", "line 1"], ["line 2"]]);
});

it("a row that fits beneath the titles stays whole, and so does one after the first page", async () => {
  const rows = [30, 50, 95].map((height, at) => row(keep(stack(0, [title(`title ${at}`, 5), pieceBlock(text(`note ${at}`, height - 5))]))));
  expect(await pagesOf(stack(0, [title("report", 10), stack(0, rows)]))).toEqual([["report", "title 0", "note 0", "title 1", "note 1"], ["title 2", "note 2"]]);
});

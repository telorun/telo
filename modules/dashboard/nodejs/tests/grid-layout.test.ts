import { expect, it } from "vitest";
import { gridRows } from "../src/grid-layout.js";

it("starts a row where a cell no longer fits, and gives one without columns the whole of it", () => {
  const cells = [{ columns: 6 }, { columns: 4n }, { columns: 3 }, {}, { columns: 12 }];
  const rows = gridRows(cells).map((row) => row.map(({ column, columns }) => [column, columns]));
  expect(rows).toEqual([[[1, 6], [7, 4]], [[1, 3]], [[1, 12]], [[1, 12]]]);
});

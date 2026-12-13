import { describe, expect, it } from "vitest";

import { findUrls, joinCells, type OutputCell } from "./terminal-links";

/** A row of cells for `text`, each character one column except those in `wide`, which take two. */
function row(text: string, wide = ""): OutputCell[] {
  return [...text].flatMap((ch): OutputCell[] =>
    wide.includes(ch) ? [{ chars: ch, width: 2 }, { chars: "", width: 0 }] : [{ chars: ch, width: 1 }],
  );
}

describe("findUrls", () => {
  it("drops trailing punctuation the sentence added", () => {
    expect(findUrls("see http://x:3000/a).")).toEqual([{ url: "http://x:3000/a", index: 4 }]);
  });

  it("finds every URL of a line, quotes ending each", () => {
    expect(findUrls(`a "http://one.test/" b https://two.test/p?q=1`).map((m) => m.url)).toEqual([
      "http://one.test/",
      "https://two.test/p?q=1",
    ]);
  });
});

describe("joinCells", () => {
  it("joins wrapped rows into one text, so a URL split by the terminal width is found whole", () => {
    const { text, positions } = joinCells([row("go http://x.te"), row("st/path now")]);
    const [found] = findUrls(text);
    expect(found?.url).toBe("http://x.test/path");
    expect(positions[found!.index]).toEqual({ row: 0, column: 4, width: 1 });
    expect(positions[found!.index + found!.url.length - 1]).toEqual({ row: 1, column: 7, width: 1 });
  });

  it("counts a wide character as two columns, so what follows it is not shifted", () => {
    const { text, positions } = joinCells([row("✅ http://x.test", "✅")]);
    const [found] = findUrls(text);
    expect(positions[found!.index]).toEqual({ row: 0, column: 4, width: 1 });
  });

  it("reads a blank cell as a space", () => {
    expect(joinCells([[{ chars: "", width: 1 }, { chars: "a", width: 1 }]]).text).toBe(" a");
  });
});

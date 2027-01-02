import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { foldForSearch } from "../src/index.js";

const rows = JSON.parse(
  readFileSync(fileURLToPath(new URL("../../tests/__fixtures__/search-fold-rows.json", import.meta.url)), "utf8"),
) as Array<{ name: string; input: string; expected: string }>;

describe("foldForSearch", () => {
  it.each(rows)("$name", ({ input, expected }) => {
    expect(foldForSearch(input)).toBe(expected);
  });

  // Over a million code points, three folds each.
  it("is idempotent and blind to case on every code point", { timeout: 60_000 }, () => {
    const broken: string[] = [];
    for (let code = 0; code <= 0x10ffff; code++) {
      if (code >= 0xd800 && code <= 0xdfff) continue;
      const character = String.fromCodePoint(code);
      const folded = foldForSearch(character);
      const agrees = [folded, character.toUpperCase(), character.toLowerCase()].every(
        (other) => foldForSearch(other) === folded,
      );
      if (!agrees) broken.push(`U+${code.toString(16).toUpperCase()}`);
    }
    expect(broken).toEqual([]);
  });
});

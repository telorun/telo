import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { LIMITS } from "../src/declared-dataset.js";

const manifest = readFileSync(new URL("../../telo.yaml", import.meta.url), "utf8");

/** The default a limit's schema writes. */
const defaultOf = (limit: string) => Number(new RegExp(`^        ${limit}: \\{.*default: (\\d+) \\}$`, "m").exec(manifest)?.[1]);

it("a limit left out is one number: in the schema, in the reader and in the rules judging a question", () => {
  expect(Object.fromEntries(Object.keys(LIMITS).map((limit) => [limit, defaultOf(limit)]))).toEqual(LIMITS);
  const judged = [...manifest.matchAll(/has\(self\.dataset\.limits\.(\w+)\) \? self\.dataset\.limits\.\1 : (\d+)\)/g)];
  expect(judged.map(([, limit, most]) => [limit, Number(most)])).toEqual([
    ["dimensions", LIMITS.dimensions],
    ["measures", LIMITS.measures],
    ["dimensions", LIMITS.dimensions],
  ]);
});

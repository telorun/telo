import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { COMMON_PERIODS } from "../src/period-presets.js";

// Internal: the rules cannot read the controller's list, so they repeat it, and a name only one of
// them knows would pass `telo check` and be refused on opening, or the reverse.
it("offers the periods the rules name, and the guide lists", () => {
  const read = (file: string) => readFileSync(new URL(`../../${file}`, import.meta.url), "utf8");
  const names = COMMON_PERIODS.map(({ name }) => name);
  const written = [...read("telo.yaml").matchAll(/\['last60Minutes'[^\]]*\]/g)].map(([list]) => [...list.matchAll(/'(\w+)'/g)].map(([, name]) => name));
  expect(written).toEqual([names, names, names]);
  const [, listed] = /Without them it offers (.*?)\./.exec(read("docs/writing-a-dashboard.md"))!;
  expect([...listed!.matchAll(/`(\w+)`/g)].map(([, name]) => name)).toEqual(names);
});

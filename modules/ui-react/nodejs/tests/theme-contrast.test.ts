import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { look, shortOfContrast, type Pair, type Source } from "./theme-colours.js";

const css = readFileSync(new URL("../../themes/default/default-theme.css", import.meta.url), "utf8");

const rule = (selector: string, property = "background"): Source => ({ rule: selector, property });
const part = (name: string) => `[data-telo-part="${name}"]`;
const token = (name: string) => `var(--telo-color-${name})`;
const derived = (name: string) => `var(--ui-react-derived-${name})`;

const background = token("background");
const surface = token("surface");
const fill = [surface, derived("fill")];
const soft = [derived("accent-soft")];
const tableHead = [surface, rule(part("table-head"))];
const badge = (style: string) => rule(`${part("badge")}[data-style~="${style}"]`);
const hovered = rule(`${part("submit")}:hover`);

const text = (drawn: Source, ...grounds: Source[][]): Pair[] => grounds.map((on) => ({ drawn, on, atLeast: 4.5 }));
const marks = (drawn: Source, ...grounds: Source[][]): Pair[] => grounds.map((on) => ({ drawn, on, atLeast: 3 }));

const pairs: Pair[] = [
  ...text(token("text"), [background], [surface], fill, soft, tableHead),
  ...text(token("muted"), [background], [surface], tableHead),
  // Secondary text on a tinted fill, a selected record among them.
  ...text(derived("muted-on-fill"), fill, soft, [background, derived("fill")], [rule(part("aside"))]),
  ...text(token("accent"), [background], [surface], soft),
  ...text(token("danger"), [background], [surface], [surface, derived("danger-fill")], [surface, derived("danger-fill-hover")], [background, badge("danger")]),
  ...text(token("warning"), [background], [surface], [background, badge("warning")]),
  ...text(token("success"), [background], [surface], [background, badge("success")]),
  ...text(token("accent-text"), [token("accent")], [surface, hovered]),
  ...text(token("background"), [token("text")]),
  // What tells a control from the page: its border, its ring, its track.
  ...marks(derived("control-border"), [background], [surface]),
  ...marks(derived("ring"), [background], [surface]),
  ...[1, 2, 3, 4, 5, 6, 7, 8].flatMap((series) => marks(token(`chart-${series}`), [background], [surface])),
];

describe("the default theme's contrast", () => {
  it("is 4.5:1 for text and 3:1 for control borders and chart series, light and dark", () => {
    expect(shortOfContrast(look(css), pairs)).toEqual([]);
  });

  it("is judged from the values in force: a lighter muted fails", () => {
    const failures = shortOfContrast(look(css, { brand: { "color.muted": "oklch(0.70 0.02 264)" } }), pairs);
    expect(failures).toContainEqual(expect.stringMatching(/^light: var\(--telo-color-muted\) on var\(--telo-color-surface\) is/));
  });
});

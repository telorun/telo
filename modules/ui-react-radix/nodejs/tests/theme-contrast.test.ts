import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { look, shortOfContrast, type Pair, type Source } from "../../../ui-react/nodejs/tests/theme-colours.js";

const css = readFileSync(new URL("../../themes/radix-theme.css", import.meta.url), "utf8");
// The theme's light colours are its token set in the manifest.
const manifest = readFileSync(new URL("../../telo.yaml", import.meta.url), "utf8");
const tokens = Object.fromEntries([...manifest.matchAll(/^ {2}(color\.[a-z0-9-]+): "?([^"\n]+)"?$/gm)].map(([, name, value]) => [name, value]));

const rule = (selector: string, property = "background"): Source => ({ rule: selector, property });
const part = (name: string) => `[data-telo-part="${name}"]`;
const token = (name: string) => `var(--telo-color-${name})`;
const derived = (name: string) => `var(--ui-react-radix-${name})`;

const background = token("background");
const surface = token("surface");
const fill = [surface, derived("fill")];
const soft = [derived("accent-soft")];
const chrome = [derived("chrome")];
const badge = (style: string) => rule(`${part("badge")}[data-style~="${style}"]`);
const hovered = rule(`${part("submit")}:hover`);

const text = (drawn: Source, ...grounds: Source[][]): Pair[] => grounds.map((on) => ({ drawn, on, atLeast: 4.5 }));
const marks = (drawn: Source, ...grounds: Source[][]): Pair[] => grounds.map((on) => ({ drawn, on, atLeast: 3 }));

const pairs: Pair[] = [
  ...text(token("text"), [background], [surface], fill, soft, chrome),
  ...text(token("muted"), [background], [surface], fill, soft, chrome),
  ...text(token("accent"), [background], [surface], soft),
  ...text(token("danger"), [background], [surface], [surface, derived("danger-soft")], [background, badge("danger")]),
  ...text(token("warning"), [background], [surface], [background, badge("warning")]),
  ...text(token("success"), [background], [surface], [background, badge("success")]),
  ...text(token("accent-text"), [token("accent")], [surface, hovered], [token("danger")]),
  ...text(token("background"), [token("text")]),
  ...marks(derived("control-border"), [background], [surface]),
  ...marks(derived("ring"), [background], [surface]),
  ...[1, 2, 3, 4, 5, 6, 7, 8].flatMap((series) => marks(token(`chart-${series}`), [background], [surface])),
];

describe("the Radix theme's contrast", () => {
  it("is 4.5:1 for text and 3:1 for control borders and chart series, light and dark", () => {
    expect(shortOfContrast(look(css, { tokens }), pairs)).toEqual([]);
  });
});

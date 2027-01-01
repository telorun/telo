import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { CONTROL_MECHANICS } from "../src/browser/controls/mechanics.js";
import { SPACING_CSS } from "../src/browser/spacing.js";

const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");
const base = read("../src/browser/base.css");
const theme = read("../../themes/default/default-theme.css");
const radixTheme = read("../../../ui-react-radix/themes/radix-theme.css");
const radixControls = read("../../../ui-react-radix/nodejs/src/controls/controls.css");
const mechanics = Object.values(CONTROL_MECHANICS).join("\n");

/** The rules of a stylesheet that read a custom property, by their selector. */
const readers = (css: string, property: string) =>
  [...css.matchAll(/^\s*([^{}\n][^{}]*)\{([^{}]*)\}/gm)].filter(([, , body]) => body.includes(`var(${property}`)).map(([, selector]) => selector.trim());

describe("the width scale", () => {
  it("is read by nothing but page composition from width.page and space.page", () => {
    for (const sheet of [SPACING_CSS, mechanics, theme, radixTheme, radixControls]) expect(sheet).not.toMatch(/var\(--telo-(width|space)-page/);
    expect(readers(base, "--telo-width-page").map((selector) => selector.replace(/\/\*.*?\*\//gs, "").replace(/\s+/g, " ").trim())).toEqual([
      '[data-telo-part="header"][data-width="contained"] > [data-telo-part="header-content"], [data-telo-part="footer"][data-width="contained"] > [data-telo-part="footer-content"]',
      '[data-telo-part="page"][data-width="contained"]',
    ]);
  });

  it("is what a dialog, a drawer, a panel and an aside of each step measure, and what a card, a board column and an aside's filter bar take a ratio of", () => {
    expect(mechanics).toContain('[data-surface="dialog"][data-size="sm"] { width: min(var(--telo-width-sm)');
    expect(mechanics).toContain('[data-surface="dialog"][data-size="lg"] { width: min(var(--telo-width-lg)');
    expect(mechanics).toContain('[data-surface="drawer"][data-size="sm"]:is([data-side="start"], [data-side="end"]) { width: var(--telo-width-sm); }');
    expect(mechanics).toContain('[data-surface="popover"] { z-index: 50; width: min(var(--telo-width-sm)');
    expect(mechanics).toContain('[data-telo-part="toaster"] { position: fixed; z-index: 60; box-sizing: border-box; display: flex; flex-direction: column; width: min(var(--telo-width-sm)');
    expect(base).toContain('[data-telo-part="surface"][data-surface="panel"][data-size="lg"] { width: var(--telo-width-lg); }');
    expect(base).toContain('[data-telo-part="aside"][data-size="sm"] { width: var(--telo-width-sm); }');
    expect(base).toContain('[data-telo-part="cards-layout"] { display: grid; grid-template-columns: repeat(auto-fill, minmax(calc(var(--telo-width-md) * 0.6), 1fr)); }');
    expect(base).toContain("flex: 0 0 calc(var(--telo-width-sm) * 0.9)");
    expect(base).toContain("width: calc(var(--telo-width-sm) * 0.8)");
  });

  it("has a default in both themes", () => {
    for (const [step, width] of [["sm", "20rem"], ["md", "26rem"], ["lg", "36rem"]]) expect(theme).toContain(`--telo-width-${step}: ${width};`);
    expect(radixTheme).not.toContain("--telo-width-sm:");
  });
});

describe("a measure counted in controls", () => {
  it("is a multiple of the control height of the step in force, which each control step's data-size sets and a width's does not", () => {
    expect(base).toContain(":root { --ui-react-control-height: var(--telo-control-height-md); }");
    for (const step of ["xs", "sm", "md", "lg", "xl"]) {
      expect(base).toContain(`[data-size="${step}"]:not([data-telo-part="surface"], [data-telo-part="aside"], [data-telo-part="cards-layout"], [data-surface]) { --ui-react-control-height: var(--telo-control-height-${step}); }`);
    }
    expect(CONTROL_MECHANICS.Menu).toContain("min-width: max(calc(var(--ui-react-control-height) * 4.5), var(--ui-react-control-anchor-width, 0px))");
    expect(CONTROL_MECHANICS.Combobox).toContain("min-width: max(calc(var(--ui-react-control-height) * 6), var(--ui-react-control-anchor-width, 0px))");
    expect(CONTROL_MECHANICS.Listbox).toContain("max-height: min(calc(var(--ui-react-control-height) * 10), 60vh)");
    expect(base).toContain("min-height: calc(var(--ui-react-control-height) * 12)");
    expect(mechanics).not.toMatch(/--telo-control-height/);
  });
});

describe("the height of a bar", () => {
  it("is one control and two medium spaces, read by a bar, an aside's bar and a chat's header, in both themes", () => {
    for (const sheet of [theme, radixTheme]) {
      expect(sheet).toContain("--ui-react-bar-height: calc(var(--telo-control-height-md) + 2 * var(--telo-space-md));");
      expect(readers(sheet, "--ui-react-bar-height")).toEqual(['[data-telo-part="bar"]:not([data-fill="true"])', '[data-telo-part="aside-bar"]', '[data-telo-part="chat-header"]']);
    }
  });

  it("and the header's, once, is read by the navbar and the aside beneath the header", () => {
    expect(theme).toContain("--ui-react-header-h:");
    expect(readers(theme, "--ui-react-header-h").filter((selector) => selector.includes("navbar") || selector.includes("aside"))).toHaveLength(2);
  });
});

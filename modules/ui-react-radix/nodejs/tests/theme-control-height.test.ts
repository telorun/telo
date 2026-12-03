import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const css = readFileSync(new URL("../../themes/radix-theme.css", import.meta.url), "utf8");
const controls = readFileSync(new URL("../src/controls/controls.css", import.meta.url), "utf8");

describe("the Radix theme's control height", () => {
  it("is the control-height token of the step an entry or a button is drawn at", () => {
    expect(css).toMatch(/:root\s*\{[^}]*--ui-react-h:\s*var\(--telo-control-height-md\)/);
    for (const step of ["xs", "sm", "md", "lg", "xl"]) {
      expect(css).toMatch(new RegExp(`\\[data-size="${step}"\\][^{]*\\{[^}]*--ui-react-h:\\s*var\\(--telo-control-height-${step}\\)`));
    }
    expect(css).toMatch(/button\[data-telo-part="button"\]:not\(\[data-fill="true"\]\)\s*\{\s*height:\s*var\(--ui-react-h\)/);
    expect(css).toMatch(/\[data-telo-part="input"\][^{]*\{\s*height:\s*(calc\()?var\(--ui-react-h\)/);
  });
});

describe("the Radix controls' measures", () => {
  it("are the width scale's and multiples of the control height of the step in force, never width.page's", () => {
    expect(controls).not.toContain("--telo-width-page");
    expect(controls).toContain(":root { --ui-react-radix-control-height: var(--telo-control-height-md); }");
    for (const step of ["xs", "sm", "md", "lg", "xl"]) expect(controls).toContain(`[data-size="${step}"]:not([data-telo-part="surface"], [data-telo-part="aside"], [data-telo-part="cards-layout"], [data-surface]) { --ui-react-radix-control-height: var(--telo-control-height-${step}); }`);
    expect(controls).toContain('[data-surface="dialog"][data-size="lg"] { width: min(var(--telo-width-lg)');
    expect(controls).toContain('[data-telo-part="menu"] { box-sizing: border-box; z-index: 50; overflow-x: hidden; overflow-y: auto; min-width: max(calc(var(--ui-react-radix-control-height) * 4.5)');
    expect(controls).toContain("min-width: max(calc(var(--ui-react-radix-control-height) * 6), var(--radix-popper-anchor-width, 0px)); max-height: min(calc(var(--ui-react-radix-control-height) * 10)");
  });
});

import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const css = readFileSync(new URL("../../themes/default/default-theme.css", import.meta.url), "utf8");

describe("the default theme's control height", () => {
  it("is the control-height token of the step an entry or a button is drawn at", () => {
    expect(css).toMatch(/:root\s*\{[^}]*--ui-react-h:\s*var\(--telo-control-height-md\)/);
    for (const step of ["xs", "sm", "md", "lg", "xl"]) {
      expect(css).toContain(`[data-size="${step}"]`);
      expect(css).toMatch(new RegExp(`\\[data-size="${step}"\\][^{]*\\{[^}]*--ui-react-h:\\s*var\\(--telo-control-height-${step}\\)`));
    }
    expect(css).toMatch(/button\[data-telo-part="button"\]:not\(\[data-fill="true"\]\)\s*\{\s*height:\s*var\(--ui-react-h\)/);
    expect(css).toMatch(/\[data-telo-part="input"\][^{]*\{\s*height:\s*var\(--ui-react-h\)/);
  });

  it("gives each step its own height, the medium one 2rem", () => {
    const heights = Object.fromEntries([...css.matchAll(/--telo-control-height-(xs|sm|md|lg|xl):\s*([^;]+);/g)].map(([, step, value]) => [step, value]));
    expect(heights).toEqual({ xs: "1.5rem", sm: "1.75rem", md: "2rem", lg: "2.5rem", xl: "3rem" });
  });
});

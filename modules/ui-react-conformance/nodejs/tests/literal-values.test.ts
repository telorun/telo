import { describe, expect, it } from "vitest";
import { tokenProperty } from "../../../ui-react/nodejs/src/contract/token-property.js";
import { literalProblems } from "../src/literal-problems.js";
import { sizeProblems } from "../src/size-steps.js";
import { readStylesheet } from "../src/stylesheet-rules.js";

function read(css: string) {
  const result = readStylesheet(css);
  if (!result.ok) throw new Error(result.message);
  return [{ path: "/theme.css", reading: result.reading }];
}

const tokens = new Set(["space.sm", "width.page", "color.scrim", "color.accent"].map(tokenProperty));

const subjects = (css: string, check: string) =>
  literalProblems(read(css), tokens)
    .filter((problem) => problem.check === check)
    .map((problem) => problem.subject);

describe("the literal rules", () => {
  it("report an absolute length outside a token's value, in a private property or nested", () => {
    expect(subjects(`a { height: 2rem; padding: 0 var(--telo-space-sm); gap: 2px; --private: 4px; &:hover { margin: calc(100% - 0.5rem) } }`, "length-literal")).toEqual([
      "height: 2rem",
      "gap: 2px",
      "--private: 4px",
      "margin: 0.5rem",
    ]);
  });

  it("allow zero, a token's own value, relative units, lines, shadows and text decoration", () => {
    expect(
      subjects(
        `:root { --telo-space-sm: 0.5rem; --telo-width-page: 64rem } a { margin: 0; width: 50vw; border: 1px solid var(--telo-color-border); outline-offset: 2px; box-shadow: 0 0 0 3px var(--x); text-underline-offset: 3px; letter-spacing: 0.02em }`,
        "length-literal",
      ),
    ).toEqual([]);
  });

  it("allow a hairline in any property", () => {
    expect(subjects(`a { gap: 1px; margin: -1px; width: 1px; clip: rect(0 1px 1px 0) }`, "length-literal")).toEqual([]);
  });

  it("allow a design token's default in a root rule, and report any other --telo-* declaration", () => {
    expect(
      subjects(`:root { --telo-space-sm: 0.5rem; --telo-color-accent: oklch(0.5 0.2 260) } @media (prefers-color-scheme: dark) { :root { --telo-width-page: 70rem } } a { --telo-width-page: 70rem } :root { --telo-made-up: 3rem } :root, a { --telo-space-sm: 4rem }`, "length-literal"),
    ).toEqual(["--telo-width-page: 70rem", "--telo-made-up: 3rem", "--telo-space-sm: 4rem"]);
  });

  it("allow a colour written relative to another, and report one holding a variable only in its channels", () => {
    expect(subjects(`a { color: rgb(from var(--telo-color-accent) r g b / 50%); background: rgb(0 0 0 / var(--a)) }`, "color-literal")).toEqual(["background: rgb(0 0 0/var(--a))"]);
  });

  it("report a system colour", () => {
    expect(subjects(`a { background: Canvas; color: CanvasText; border-color: ButtonFace; outline-color: highlight; fill: currentColor }`, "color-literal")).toEqual([
      "background: Canvas",
      "color: CanvasText",
      "border-color: ButtonFace",
      "outline-color: highlight",
    ]);
  });

  it("report a colour other than the allowed keywords, in any spelling, outside a token's value", () => {
    expect(
      subjects(`:root { --telo-color-scrim: rgb(0 0 0 / 25%) } a { background: rgb(0 0 0 / 25%); color: #fff; border-color: red; fill: transparent; stroke: currentColor; outline-color: inherit; box-shadow: 0 0 0 1px hsl(0 0% 0%); background-image: linear-gradient(var(--telo-color-accent), rgb(from var(--telo-color-accent) r g b / 50%)) }`, "color-literal"),
    ).toEqual(["background: rgb(0 0 0/25%)", "color: #fff", "border-color: red", "box-shadow: hsl(0 0% 0%)"]);
  });
});

describe("the size rule", () => {
  it("reports each step no rule selects through data-size, a negation and another matcher aside", () => {
    const css = `[data-size="sm"] { --h: var(--telo-control-height-sm) } :where([data-size="xl"]) { --h: 1 } a:not([data-size="md"]) { color: red } [data-size~="lg"] { color: red }`;
    expect(sizeProblems(read(css)).map((problem) => problem.subject)).toEqual(["xs", "md", "lg"]);
  });
});

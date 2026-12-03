import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { CONTROL_MECHANICS } from "../../../ui-react/nodejs/src/browser/controls/mechanics.js";
import { literalProblems } from "../src/literal-problems.js";
import { readStylesheet } from "../src/stylesheet-rules.js";

// ui-react cannot depend on this package, which imports the renderer, so the
// rules the themes are held to are applied to the renderer's own mechanics here.
const mechanics = {
  "base.css": readFileSync(new URL("../../../ui-react/nodejs/src/browser/base.css", import.meta.url), "utf8"),
  ...Object.fromEntries(Object.entries(CONTROL_MECHANICS).map(([control, css]) => [`${control} mechanics`, css as string])),
};

describe("the renderer's mechanics stylesheets", () => {
  it.each(Object.entries(mechanics))("%s hold no literal length or colour", (name, css) => {
    const result = readStylesheet(css);
    if (!result.ok) throw new Error(`${name}: ${result.message}`);
    expect(literalProblems([{ path: name, reading: result.reading }]).map((problem) => problem.subject)).toEqual([]);
  });
});

import * as vm from "node:vm";
import { describe, expect, it } from "vitest";

import { shippedJavaScript, shippedJavaScriptFaults } from "../src/controller-loaders/shipped-javascript.js";

/** What a script answers, run as written and as shipped. */
function answers(source: string): { written: unknown; shipped: unknown; text: string } {
  const text = shippedJavaScript(source, "commonjs");
  expect(text).toMatch(/^[\0-\x7f]*$/);
  expect(shippedJavaScript(text, "commonjs")).toBe(text);
  return { written: vm.runInThisContext(source), shipped: vm.runInThisContext(text), text };
}

describe("shippedJavaScript", () => {
  it.each([
    ["a block comment within a line", "a = 1 /* — */+ 2;\n", "a = 1  + 2;\n"],
    ["a comment between two words", "typeof/* — */a;\n", "typeof a;\n"],
    ["a line comment, and the space before it", "a = 1; // —\nb();\n", "a = 1;\nb();\n"],
    ["a block's lines, which stay", "/**\n * —\n */\n  a();", "\n\n\n  a();"],
    ["Windows line ends", "/*\r\n*/a(); // x\r\n", "\r\na();\r\n"],
    ["a source map's name", "a();\n//# sourceMappingURL=a.js.map", "a();\n"],
  ])("cuts %s", (_, source, shipped) => {
    expect(shippedJavaScript(source)).toBe(shipped);
  });

  it("keeps a #! line and what only looks like a comment", () => {
    const source = "#!/usr/bin/env node\nconst a = '// —'.length + `/* ${1} */`.length + /[/*]\\/\\//.source.length;\n";
    expect(shippedJavaScript(source)).toBe(source.replace("—", "\\u2014"));
  });

  it("ends a statement where a cut comment's line end did", () => {
    const { written, shipped } = answers("(() => { let a = 1; let b = a/*\n*/a = 5; return [a, b]; })()");
    expect(written).toEqual([5, 1]);
    expect(shipped).toEqual(written);
  });

  it.each([
    ["a string", `"é — 😀 \u2028 ."`],
    ["an escaped character, whose backslash would join the escape", `"\\é \\\\é \\\\\\é \\😀"`],
    ["a joined line", `"a\\\u2028b"`],
    ["a template around its expressions", "`é${`—${1}`}\\é\u2029😀`"],
    ["an object's names", `JSON.stringify({ é: 1, "—": 2 })`],
    ["identifiers, one beyond the basic plane", "(() => { const é = 1, 𠮷 = 2; class A { #ñ = 3; get() { return this.#ñ; } } return é + 𠮷 + new A().get(); })()"],
    ["a function's name", "(function é() {}).name"],
    ["whitespace beyond ASCII", "[1,\u00a02,\u30003]"],
    ["a regular expression", `["é", "x"].map((s) => /^[à-ÿ]$/.test(s))`],
    ["one with a needless backslash", `/^\\é$/.test("é")`],
    ["one reading halves of a character", `"😀".match(/[😀]/)[0].length`],
    ["one reading whole characters", `["😀", "😁", "a"].map((s) => /^[😀-😂]$/u.test(s))`],
    ["one with sets", `["😀", "a"].map((s) => /^[\\q{😀}--[a]]$/v.test(s))`],
    ["a named group", `"ab".replace(/(?<é>a)(?<𠮷>b)/, "$<𠮷>$<é>")`],
  ])("escapes %s without changing what it is", (_, source) => {
    const { written, shipped } = answers(source);
    expect(shipped).toEqual(written);
  });

  it("leaves a tagged template's text, which its tag reads raw, and nothing around it", () => {
    const source = 'tag`— ${"—" /* — */}\\u0041 é`;';
    const text = shippedJavaScript(source);
    expect(text).toBe('tag`— ${"\\u2014"  }\\u0041 é`;');
    expect(shippedJavaScriptFaults(text)).toEqual([
      { line: 1, column: 5, fault: "non-ascii" },
      { line: 1, column: 27, fault: "non-ascii" },
    ]);
  });

  it("throws at every line a trace named before", () => {
    const source = "/* one\n   two */\nvar a = `\u2028\n`, b = '\u2028'; // —\n\n/**\n */ throw new Error('here');";
    const thrownAt = (text: string): string | undefined => {
      try {
        vm.runInThisContext(text, { filename: "shipped.js" });
      } catch (err) {
        return /shipped\.js:\d+/.exec((err as Error).stack!)?.[0];
      }
      return undefined;
    };
    expect(thrownAt(source)).toBe("shipped.js:9");
    expect(thrownAt(shippedJavaScript(source, "commonjs"))).toBe("shipped.js:9");
  });

  it("names where a text holds a comment or a character beyond ASCII", () => {
    expect(shippedJavaScriptFaults("a();\nb(); // x\nc('é');\n")).toEqual([
      { line: 2, column: 6, fault: "comment" },
      { line: 3, column: 4, fault: "non-ascii" },
    ]);
    expect(shippedJavaScriptFaults("#!/usr/bin/env node\na();\n")).toEqual([]);
  });

  it("refuses a text that is no JavaScript, naming the line", () => {
    expect(() => shippedJavaScript("a();\nlet = ;")).toThrow(/2:/);
  });
});

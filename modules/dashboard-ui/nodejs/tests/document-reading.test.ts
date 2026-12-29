import { MAX_VALUE_DEPTH, PREPARED_LIMITS, readDeclaration } from "@telorun/analyzer";
import { describe, expect, it } from "vitest";
import { isAlias, isCollection, isScalar, visit } from "yaml";
import { readInterpolationHoles } from "../../../../templating/nodejs/src/cel/interpolation-holes.js";
import { DashboardDocument, DocumentError } from "../src/editor/dashboard-document.js";
import { onlyDocument, READ_LIMITS, valueOf } from "../src/editor/document-reading.js";
import { Expression } from "../src/editor/document-writer.js";
import { holesIn } from "../src/editor/interpolation-holes.js";

/** A value as the runtime answers what a stored text holds. */
const asRuntime = (value: unknown): unknown =>
  value instanceof Expression
    ? { __tagged: true, engine: value.tag, source: value.source }
    : Array.isArray(value)
      ? value.map(asRuntime)
      : typeof value === "object" && value !== null
        ? Object.fromEntries(Object.entries(value).map(([key, member]) => [key, asRuntime(member)]))
        : value;

/** Why a text is refused: `true` for being more than is followed, `false` for a mistake, its value for one that is read. */
const refused = (text: string): unknown => {
  try {
    return DashboardDocument.parse(text).value;
  } catch (error) {
    return error instanceof DocumentError ? error.tooMuch : error;
  }
};
const doubled = (first: string, next: (before: string) => string, levels = 40) => `x0: &x0 ${first}\n${Array.from({ length: levels }, (_, level) => `x${level + 1}: &x${level + 1} ${next(`*x${level}`)}\n`).join("")}`;
const list = (count: number, item: string) => `a: [${Array(count).fill(item).join(", ")}]\n`;

/** Pairs of an anchor and an alias to it, each asking for the latest of so many names. */
const pairs = (count: number, last = "") => `b: [${Array.from({ length: count }, (_, at) => `&a${at} 1, *a${at}`).join(", ")}${last}]\n`;

/** How often reading a text looks at a node of it. */
function visits(text: string): number {
  const document = onlyDocument(text, "one document")!;
  let looked = 0;
  visit(document, {
    Node(...[, node]) {
      const members = isAlias(node) ? ["source"] : isScalar(node) ? ["anchor", "value"] : isCollection(node) ? ["anchor", "items"] : [];
      for (const member of members) {
        const value = (node as unknown as Record<string, unknown>)[member];
        Object.defineProperty(node, member, { get: () => ((looked += 1), value), configurable: true });
      }
    },
  });
  try {
    valueOf(document, text);
  } catch (error) {
    if (!(error instanceof DocumentError)) throw error;
  }
  return looked;
}

describe("a text", () => {
  it("is read as the runtime reads one, whatever version, merging or repetition it writes", () => {
    const texts = [
      "%YAML 1.1\n---\na: &a { said: yes }\nmany: 012\nat: 1:30\nheld: { <<: *a }\n",
      'x: &x 1\nfirst: *x\nagain: &x { y: &x [!cel "a.b"] , z: *x }\nlast: *x\n',
      'text: !interpolate "In ${{ x }}"\nas: !literal "${{ x }}"\nbare:\nnone: ~\n"": empty\n1: one\ntrue: flag\nwhen: 2026-01-01\n__proto__: { kept: true }\n',
      "&k key: 1\nby: { *k : 2, ? [a, { b: c }] : 3 }\nsame: *k\n",
      `a: &a { x: 1 }\nmany: [${Array(90).fill("*a").join(", ")}]\n`,
      `deep: ${"[".repeat(98)}${"]".repeat(98)}\n`,
    ];
    expect(texts.map((text) => asRuntime(DashboardDocument.parse(text).value))).toEqual(texts.map((text) => readDeclaration(text).document));
  });

  it("is refused past what a server follows of a stored one, an alias counting at each place it stands", () => {
    const { bytes, values, expressions } = PREPARED_LIMITS;
    expect(READ_LIMITS).toEqual({ bytes, values, expressions, levels: MAX_VALUE_DEPTH });
    const cel = '!cel "x"';
    const tooMuch = {
      text: `note: ${"é".repeat(140_000)}\n`,
      "text repeated": `note: &n ${"x".repeat(60_000)}\nmore: [*n, *n, *n, *n]\n`,
      "a list doubled": doubled("[1]", (before) => `[${before}, ${before}]`),
      "a mapping merged": `%YAML 1.1\n---\n${doubled("{ k: 1 }", (before) => `{ <<: [${before}, ${before}] }`)}`,
      expressions: list(5_001, cel),
      "an expression repeated": `e: &e [${Array(50).fill(cel).join(", ")}]\n${list(100, "*e")}`,
      holes: `t: !interpolate "${"${{ x }}".repeat(5_001)}"\n`,
      "levels written": `deep: ${"[".repeat(5_000)}`,
      "levels repeated": doubled("[1]", (before) => `[${before}]`, 101),
    };
    expect(Object.entries(tooMuch).filter(([, text]) => refused(text) !== true).map(([name]) => name)).toEqual([]);
    expect([list(5_000, cel), `t: !interpolate "${"${{ x }}".repeat(5_000)}"\n`, list(29_999, "1")].filter((text) => typeof refused(text) === "boolean")).toEqual([]);
  });

  it("says where a mistake of its aliases and keys stands", () => {
    const mistake = (text: string) => {
      try {
        return DashboardDocument.parse(text).value;
      } catch (error) {
        return [(error as DocumentError).message, (error as DocumentError).line];
      }
    };
    expect(["a: 1\nb: *nope\n", "a: 1\nb: &b [1, *b]\n", "a: 1\nb: { c: 1,\n  c: 2 }\n"].map(mistake)).toEqual([
      ["Unresolved alias (the anchor must be set before the alias): nope", 2],
      ["an alias stands within the value it names", 2],
      ['the key "c" is written twice', 3],
    ]);
  });

  it("takes as much work as it is long, however many anchors it has", () => {
    for (const last of ["", ", *nope"]) expect(visits(pairs(4_000, last)) / visits(pairs(2_000, last))).toBeLessThanOrEqual(2.2);
    expect((DashboardDocument.parse(pairs(14_000)).value.b as unknown[]).length).toBe(28_000);
    expect(refused(pairs(4_000, ", *nope"))).toBe(false);
  });

  it("holds as many expressions as the runtime finds holes, one that never closes being a single one", () => {
    const texts = ["", "none", "${{ a }} and ${{ b }}", "${{ {'a': {'b': 1}} }}${{ c }}", "${{ '}}' }}${{ \"${{\" }}", "${{ `a}}b` }}", "${{ '''a'\n}}''' }}${{ x }}", "${{ r'\\' }}", "${{ r'\\'' }}${{ b }}", "${{ 'it\\'s }}' }}", "${{ open", "${{ a }} ${{ 'x }}", "${{ a } }}", "${{ 'a\nb' }}", "${{ bR\"\\\"}}\" }}", "${{ xr'\\\\' }}"];
    expect(texts.map(holesIn)).toEqual(texts.map((text) => { const read = readInterpolationHoles(text); return read.ok ? read.holes.length : 1; }));
  });
});

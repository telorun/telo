import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parsePromql } from "../src/promql/parser.js";
import { printPromql } from "../src/promql/printer.js";
import type { ExpressionNode } from "../src/promql/expression.js";

const conformance = new URL("../../conformance/", import.meta.url);
const read = <T>(name: string): T => JSON.parse(readFileSync(new URL(name, conformance), "utf8")) as T;
const skips = read<{ parse: Record<string, string>; print: Record<string, string> }>("skips.json");

describe("Prometheus parser vectors", () => {
  for (const { input, fail } of read<{ input: string; fail: boolean }[]>("parse.json")) {
    const skip = skips.parse[input];
    it.skipIf(skip !== undefined)(`${fail ? "refuses" : "parses"} ${JSON.stringify(input)}`, () => {
      if (fail) {
        expect(() => parsePromql(input)).toThrow();
        return;
      }
      const tree = parsePromql(input);
      expect(parsePromql(printPromql(tree))).toEqual(tree);
    });
  }
});

describe("Prometheus printer vectors", () => {
  for (const { in: input, out } of read<{ in: string; out: string }[]>("print.json")) {
    it.skipIf(skips.print[input] !== undefined)(`prints ${JSON.stringify(input)} as ${JSON.stringify(out)}`, () => {
      expect(printPromql(parsePromql(input))).toBe(out);
    });
  }
});

describe("tree vectors", () => {
  for (const { text, tree, printed } of read<{ text: string; tree: ExpressionNode; printed?: string }[]>("tree.json")) {
    it(`${JSON.stringify(text)} is its tree and back`, () => {
      expect(parsePromql(text)).toEqual(tree);
      expect(printPromql(tree)).toBe(printed ?? text);
    });
  }
});

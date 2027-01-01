import { describe, expect, it } from "vitest";
import { celUnknown, CelEnvironment, celMapFromEntries, type CelActivation, type CelValue } from "../src/index.js";

const environment = new CelEnvironment({ unlistedVariablesAreDyn: true, enableOptionalTypes: true, homogeneousAggregateLiterals: false });

/** `expression`'s value, or the sources it depends on. */
function answer(expression: string, activation: CelActivation) {
  const found = environment.compilePartial(expression).evaluate(activation);
  return "unknown" in found ? { unknown: [...found.unknown].sort() } : found.value;
}

const UNKNOWN = { x: celUnknown(["x"]), y: celUnknown(["y"]), m: { u: celUnknown(["u"]), k: 1n }, t: true, f: false };

describe("an evaluation whose values are not all known", () => {
  it.each<[string, CelValue]>([
    ["f && x", false],
    ["x && f", false],
    ["x || t", true],
    ["t ? 1 : x", 1n],
    ["[x, 2].exists(e, e == 2) || t", true],
    ["[1, 2].exists(e, e == 1 || x)", true],
    ["[1, 2].all(e, e == 1 && x)", false],
    ["{'a': 1, 'b': 2}.all(k, v, v == 1 && x)", false],
    ["cel.bind(b, x, f && b)", false],
    ["m.k == 1", true],
    ["size(m) == 2", true],
    ["m == null", false],
    ["has(m.nope)", false],
    ["m.?nope.orValue(3)", 3n],
    ["'k' in m", true],
    ["'nope' in m", false],
  ])("answers '%s', which does not depend on them", (expression, value) => {
    expect(answer(expression, UNKNOWN)).toEqual(value);
  });

  it.each<[string, string[]]>([
    ["x", ["x"]],
    ["t && x", ["x"]],
    ["x && y", ["x", "y"]],
    ["x || (y && x)", ["x", "y"]],
    ["x ? y : 1", ["x"]],
    ["t ? y : x", ["y"]],
    ["x + y + x", ["x", "y"]],
    ["!x", ["x"]],
    ["x == null", ["x"]],
    ["string(x)", ["x"]],
    ["[x, y]", ["x", "y"]],
    ["{'a': x, 'b': {'c': y}}", ["x", "y"]],
    ["has(m.u)", ["u"]],
    ["has(x.a.b)", ["x"]],
    ["m.?u.orValue(false)", ["u"]],
    ["m[?'u'].hasValue()", ["u"]],
    ["m['u']", ["u"]],
    ["m[x]", ["x"]],
    ["m", ["u"]],
    ["m == {'k': 1}", ["u"]],
    ["'u' in m", ["u"]],
    ["1 in [2, x]", ["x"]],
    ["x in m", ["u", "x"]],
    ["[1, 2].map(e, e == 1 ? x : y)", ["x", "y"]],
    ["[1, 2].filter(e, x && y)", ["x", "y"]],
    ["[1, 2].exists_one(e, x)", ["x"]],
    ["[1, 2].exists(e, e == 3 || x)", ["x"]],
    ["[1, 2].transformMapEntry(i, e, {e: x})", ["x"]],
    ["m.exists(k, k == 'u' && m[k])", ["u"]],
    ["cel.bind(b, x, b || f)", ["x"]],
    ["optional.of(x).hasValue()", ["x"]],
  ])("names what '%s' depends on", (expression, unknown) => {
    expect(answer(expression, UNKNOWN)).toEqual({ unknown });
  });

  it("decides a comparison with null of a value known only to be one", () => {
    const activation = { x: celUnknown(["x"], { notNull: true }) };
    expect([answer("x == null", activation), answer("null != x", activation)]).toEqual([false, true]);
    expect(answer("x == 1", activation)).toEqual({ unknown: ["x"] });
  });

  it("keeps the error of an operand no unknown can make up for, and no other", () => {
    for (const expression of ["1 / 0 == x", "x == 1 / 0", "[1, 0].map(e, x ? 1 / e : 1 / 0)[0] + 1 / 0"]) {
      expect(() => answer(expression, UNKNOWN), expression).toThrowError(expect.objectContaining({ code: "division_by_zero" }));
    }
    expect(answer("1 / 0 == 1 && x", UNKNOWN)).toEqual({ unknown: ["x"] });
    expect(answer("[0, 1].all(e, x && 1 / e == 1)", UNKNOWN)).toEqual({ unknown: ["x"] });
  });

  it("holds a map keyed by something else than text", () => {
    expect(answer("n[1]", { n: celMapFromEntries([1n, celUnknown(["n1"]), 2n, 5n], [0, 0]) as CelValue })).toEqual({ unknown: ["n1"] });
  });

  it("never answers what some value of the unknowns would not", () => {
    const atoms = ["a", "b", "k", "!a", "has(r.a)", "r.?a.orValue(false)", "[a, k].exists(e, e)", "[b].all(e, e || a)", "(a ? b : k)"];
    const expressions = atoms.flatMap((l) => atoms.flatMap((r) => [`${l} && ${r}`, `${l} || ${r}`, `${l} == ${r}`, `(${l} ? ${r} : k)`]));
    const bools = [true, false];
    let decided = 0;
    for (const expression of expressions) {
      for (const k of bools) {
        const found = environment.compilePartial(expression).evaluate({ a: celUnknown(["a"]), b: celUnknown(["b"]), r: { a: celUnknown(["a"]) }, k });
        if ("unknown" in found) continue;
        decided++;
        for (const a of bools) {
          for (const b of bools) {
            for (const r of [{ a }, {}]) expect(environment.evaluate(expression, { a, b, r, k }), `${expression} at ${JSON.stringify({ a, b, r, k })}`).toBe(found.value);
          }
        }
      }
    }
    expect(decided).toBe(48);
  });
});

it("is the error of a value not held in an evaluation that knows every value", () => {
  expect(() => environment.evaluate("x == 1", UNKNOWN)).toThrowError(expect.objectContaining({ code: "no_such_variable" }));
});

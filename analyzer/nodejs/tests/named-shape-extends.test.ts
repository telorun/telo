import { describe, expect, it } from "vitest";
import { foldedNamedShapes } from "../src/named-shape-extends.js";

/** The orders `names` can be read in. */
function orders(names: readonly string[]): string[][] {
  if (names.length === 0) return [[]];
  return names.flatMap((first, at) => orders(names.filter((_, i) => i !== at)).map((rest) => [first, ...rest]));
}

/** Shapes of `Acme`, each requiring its own name and conjoined with a constraint
 *  of its own. */
function extending(parents: Record<string, string[]>) {
  return Object.entries(parents).map(([name, extended]) => ({
    module: "Acme",
    name,
    schema: { required: [name], allOf: [name] },
    extends: extended,
  }));
}

// Twins in `../../rust/src/named_shape_extends.rs`.
describe("a cycle of `extends`", () => {
  // A fold lists the shapes it is merged from, each once, the one that wins last.
  it.each([
    { parents: { A: ["B"], B: ["A"] }, expected: { A: ["B", "A"], B: ["A", "B"] } },
    {
      parents: { A: ["B"], B: ["C"], C: ["A"] },
      expected: { A: ["C", "B", "A"], B: ["A", "C", "B"], C: ["B", "A", "C"] },
    },
    {
      parents: { A: ["B", "C"], B: ["C"], C: ["A"] },
      expected: { A: ["B", "C", "A"], B: ["A", "C", "B"], C: ["B", "A", "C"] },
    },
    {
      parents: { A: ["B", "Base"], B: ["A"], Base: [], Child: ["A"] },
      expected: { A: ["B", "Base", "A"], B: ["Base", "A", "B"], Base: ["Base"], Child: ["B", "Base", "A", "Child"] },
    },
  ] as { parents: Record<string, string[]>; expected: Record<string, string[]> }[])(
    "folds each shape of $parents alike whichever is read first",
    ({ parents, expected }) => {
      for (const order of orders(Object.keys(expected))) {
        const fold = foldedNamedShapes(extending(parents));
        const read = order.map((name) => [name, fold("Acme", name)] as const);
        for (const [name, schema] of read) expect(schema).toMatchObject({ required: expected[name], allOf: expected[name] });
      }
    },
  );

  it("folds one shape of it in one walk", () => {
    let before: number | undefined;
    // Each shape extends every other, so the written entries a little more than double at each size.
    for (const shapes of [6, 9, 13, 19]) {
      const names = Array.from({ length: shapes }, (_, at) => `S${at}`);
      let read = 0;
      const declarations = names.map((name) => ({
        module: "Acme",
        name,
        schema: { allOf: [name] },
        get extends() {
          read += shapes - 1;
          return names.filter((other) => other !== name);
        },
      }));
      expect(foldedNamedShapes(declarations)("Acme", "S0")!.allOf).toHaveLength(shapes);
      if (before !== undefined) expect(read).toBeLessThanOrEqual(2.5 * before);
      before = read;
    }
  });
});

it("folds a long chain of `extends`", () => {
  const links = 10_000;
  const shapes = Array.from({ length: links }, (_, i) => ({
    module: "Acme",
    name: `S${i}`,
    schema: i === links - 1 ? { properties: { end: { type: "string" } } } : {},
    extends: `S${i + 1}`,
  }));
  expect(foldedNamedShapes(shapes)("Acme", "S0")).toEqual({ type: "object", properties: { end: { type: "string" } } });
});

import type { ResourceManifest } from "@telorun/sdk";
import { describe, expect, it } from "vitest";
import { listRequests } from "../src/declaration-requests.js";
import { linkedDefKey, SchemaLinker } from "../src/linked-schemas.js";
import { foldedNamedShapes } from "../src/named-shape-extends.js";
import { resolveTypeFieldToSchema } from "../src/type-field-schema.js";

interface Shape {
  readonly name: string;
  readonly schema: Record<string, any>;
  readonly extends?: unknown;
}

const manifestOf = (shape: Shape): ResourceManifest =>
  Object.defineProperties(
    { kind: "Telo.JsonSchema", metadata: { name: shape.name, module: "Acme" }, schema: shape.schema },
    { extends: { enumerable: true, get: () => shape.extends } },
  ) as unknown as ResourceManifest;

/** Each fold of `extends`, over shapes of the module `Acme`; the library-migration
 *  stage's answers no caller, so its is pinned by what it migrates. */
const FOLDS: Record<string, (shapes: readonly Shape[]) => (name: string) => Record<string, any> | undefined> = {
  "the shapes a run registers": (shapes) => {
    const fold = foldedNamedShapes(
      shapes.map((shape) => ({
        module: "Acme",
        name: shape.name,
        schema: shape.schema,
        get extends() {
          return shape.extends;
        },
      })),
    );
    return (name) => fold("Acme", name);
  },
  "a type field": (shapes) => {
    const requests = listRequests(shapes.map(manifestOf));
    return (name) => resolveTypeFieldToSchema(name, requests);
  },
  "a linked schema": (shapes) => {
    const declared = new Map(shapes.map((shape) => [shape.name, manifestOf(shape)]));
    const module = { id: "acme.yaml", name: "Acme", imports: new Map(), declaration: (name: string) => declared.get(name) };
    const linker = new SchemaLinker();
    return (name) => linker.link({ $ref: `telo:Acme/${name}` }, module).$defs[linkedDefKey(`Acme.${name}`)];
  },
};

/** The orders `names` can be read in. */
function orders(names: readonly string[]): string[][] {
  if (names.length === 0) return [[]];
  return names.flatMap((first, at) => orders(names.filter((_, i) => i !== at)).map((rest) => [first, ...rest]));
}

/** Each shape requiring its own name and conjoined with a constraint of its own. */
const extending = (parents: Record<string, string[]>): Shape[] =>
  Object.entries(parents).map(([name, extended]) => ({ name, schema: { required: [name], allOf: [{ title: name }] }, extends: extended }));

describe.each(Object.entries(FOLDS))("%s", (_, foldOf) => {
  // Twins in `../../rust/src/named_shape_extends.rs`. A fold lists the shapes it is
  // merged from, the one that wins last.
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
    "folds each shape of the cycle $parents alike whichever is read first",
    ({ parents, expected }) => {
      for (const order of orders(Object.keys(expected))) {
        const fold = foldOf(extending(parents));
        for (const name of order) {
          expect(fold(name)).toMatchObject({ required: expected[name], allOf: expected[name]!.map((title) => ({ title })) });
        }
      }
    },
  );

  it("folds a shape several ways lead to once per way", () => {
    const fold = foldOf(extending({ Base: [], Left: ["Base"], Right: ["Base"], Both: ["Left", "Right"] }));
    expect(fold("Both")!.allOf.map((part: { title: string }) => part.title)).toEqual(["Base", "Left", "Base", "Right", "Both"]);
  });

  it("folds a long chain", () => {
    const links = 10_000;
    const shapes = Array.from({ length: links }, (_, i) => ({
      name: `S${i}`,
      schema: { properties: { same: { const: i }, ...(i === links - 1 ? { end: { type: "string" } } : {}) } },
      extends: `S${i + 1}`,
    }));
    expect(foldOf(shapes)("S0")).toEqual({ type: "object", properties: { same: { const: 0 }, end: { type: "string" } } });
  });

  it("reads each `extends` a bounded number of times, however many ways lead to it", () => {
    /** The reads one fold makes of `levels` levels of two shapes, each extending both of the next. */
    const readsOf = (levels: number): number => {
      let read = 0;
      const shapes = Array.from({ length: levels }, (_, i) =>
        ["L", "R"].map((side) => ({
          name: `${side}${i}`,
          schema: { properties: { same: { const: i } } },
          get extends() {
            read++;
            return i === levels - 1 ? undefined : [`L${i + 1}`, `R${i + 1}`];
          },
        })),
      ).flat();
      expect(foldOf(shapes)("L0")!.properties).toEqual({ same: { const: 0 } });
      return read;
    };
    // Twice as many are read before the next size is, so a fold reading once per way never reaches the long ones.
    for (const sizes of [[8, 16], [250, 500, 1_000]]) {
      let before: number | undefined;
      for (const levels of sizes) {
        const read = readsOf(levels);
        if (before !== undefined) expect(read).toBeLessThanOrEqual(2.5 * before);
        before = read;
      }
    }
  });

  it("folds one shape of a cycle in one walk", () => {
    let before: number | undefined;
    // Each shape extends every other, so the written entries a little more than double at each size.
    for (const size of [6, 9, 13, 19]) {
      const names = Array.from({ length: size }, (_, at) => `S${at}`);
      let read = 0;
      const shapes = names.map((name) => ({
        name,
        schema: { allOf: [{ title: name }] },
        get extends() {
          read += size - 1;
          return names.filter((other) => other !== name);
        },
      }));
      expect(foldOf(shapes)("S0")!.allOf).toHaveLength(size);
      if (before !== undefined) expect(read).toBeLessThanOrEqual(2.5 * before);
      before = read;
    }
  });
});

it("knows a shape by its declaration, in whichever spelling a parent names it", () => {
  const id = { $ref: "telo:Acme/A" };
  const bound = { __ref: true, kind: "Telo.JsonSchema", name: "A", bound: { module: "Acme" } };
  for (const back of [id, bound]) {
    const requests = listRequests(
      extending({ A: [], B: [] }).map((shape) => manifestOf({ ...shape, extends: shape.name === "A" ? ["B"] : [back] })),
    );
    for (const start of ["A", id, bound]) {
      expect(resolveTypeFieldToSchema(start, requests)!.required).toEqual(["B", "A"]);
      expect(resolveTypeFieldToSchema(start, requests)!.allOf).toHaveLength(2);
    }
  }
});

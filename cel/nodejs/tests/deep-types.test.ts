import { describe, expect, it } from "vitest";
import {
  assignable,
  BOOL,
  type CelType,
  DYN,
  formatType,
  INT,
  keptPairAnswers,
  listOf,
  mapOf,
  NULL,
  optionalOf,
  parameterOf,
  recordOf,
  STRING,
  TYPE_TEXT_NODE_LIMIT,
  tupleOf,
  typesEqual,
  unify,
  unionOf,
  withoutParameters,
} from "../src/cel-type.js";
import { CelEnvironment } from "../src/environment.js";
import { typeVisits } from "../src/type-visits.js";

/**
 * A type of any depth is compared, joined, rewritten, matched and printed without the native
 * stack, with the answer its three-deep instance has. The depth is one every walk here
 * overflowed at while it recursed; a deep answer is read by a loop, since `toEqual` recurses.
 */
const DEPTH = 10_000;

/** One way of nesting a type in another, as each walk treats it apart. */
interface Shape {
  readonly nest: (beneath: CelType) => CelType;
  /** What a type of the shape holds beneath; nothing where it is not of the shape. */
  readonly beneath: (type: CelType) => CelType | undefined;
  /** What the join of two differing types of the shape holds beneath, where it is another shape. */
  readonly joined?: (type: CelType) => CelType | undefined;
  /** The text around the type beneath, as it is written whole. */
  readonly text: readonly [string, string];
}

const mapValue = (type: CelType) => (type.kind === "map" && typesEqual(type.key, STRING) ? type.value : undefined);

const SHAPES: Readonly<Record<string, Shape>> = {
  list: { nest: listOf, beneath: (type) => (type.kind === "list" ? type.element : undefined), text: ["list<", ">"] },
  map: { nest: (type) => mapOf(STRING, type), beneath: mapValue, text: ["map<string, ", ">"] },
  optional: { nest: optionalOf, beneath: (type) => (type.kind === "optional" ? type.value : undefined), text: ["optional<", ">"] },
  tuple: {
    nest: (type) => tupleOf([type], BOOL),
    beneath: (type) => (type.kind === "list" && type.additionalElements === BOOL && type.prefixElements?.length === 1 ? type.prefixElements[0] : undefined),
    text: ["list<", "|bool>"],
  },
  record: {
    nest: (type) => recordOf(new Map([["a", type]])),
    beneath: (type) => (type.kind === "record" ? type.fields.get("a") : undefined),
    joined: mapValue,
    text: ["map", ""],
  },
  "record of a pattern": {
    nest: (type) => recordOf(new Map(), undefined, undefined, undefined, [{ fields: [{ pattern: "^a", type }] }]),
    beneath: (type) => (type.kind === "record" ? type.patternParts?.[0]?.fields[0]?.type : undefined),
    joined: mapValue,
    text: ["map", ""],
  },
  union: {
    nest: (type) => unionOf([listOf(type), NULL]),
    beneath: (type) =>
      type.kind === "union" && type.members.length === 2 && type.members[1] === NULL && type.members[0]!.kind === "list"
        ? type.members[0]!.element
        : undefined,
    text: ["list<", ">|null"],
  },
  "named type": {
    nest: (type) => ({ kind: "nominal", name: "Box", base: STRING, args: [type] }),
    beneath: (type) => (type.kind === "nominal" && type.name === "Box" ? type.args[0] : undefined),
    text: ["Box<", ">"],
  },
};

function nested(shape: Shape, leaf: CelType, depth = DEPTH): CelType {
  let type = leaf;
  for (let level = 0; level < depth; level += 1) type = shape.nest(type);
  return type;
}

/** The type at the bottom of a chain `beneath` reads, which is exactly `DEPTH` levels long. */
function bottomOf(type: CelType, beneath: Shape["beneath"]): CelType {
  let at = type;
  for (let level = 0; level < DEPTH; level += 1) {
    const held = beneath(at);
    if (held === undefined) throw new Error(`level ${level} is a ${at.kind} of another shape`);
    at = held;
  }
  return at;
}

const returning = (name: string, returns: CelType, parameters: readonly CelType[] = []) => ({ name, form: "global" as const, parameters, returns });

describe("a type nested ten thousand deep", () => {
  for (const [name, shape] of Object.entries(SHAPES)) {
    describe(name, () => {
      it("is equal to one built apart, and to none differing at the bottom", () => {
        const type = nested(shape, INT);
        expect(typesEqual(type, nested(shape, INT))).toBe(true);
        expect(typesEqual(type, nested(shape, STRING))).toBe(false);
      });

      it("stands where its equal is wanted, and not where the bottom differs", () => {
        const type = nested(shape, INT);
        expect(assignable(type, nested(shape, INT))).toBe(true);
        expect(assignable(type, nested(shape, STRING))).toBe(false);
      });

      it("is reported with the parameter at its bottom replaced", () => {
        expect(bottomOf(withoutParameters(nested(shape, parameterOf("T"))), shape.beneath)).toBe(DYN);
      });

      // Two named types of differing arguments have no join.
      if (name !== "named type") {
        it("joins level by level with one differing at the bottom", () => {
          const joined = unify(nested(shape, INT), nested(shape, STRING));
          expect(bottomOf(joined, shape.joined ?? shape.beneath)).toBe(DYN);
        });
      }

      if (!name.startsWith("record")) {
        it("is written whole in a listing, and cut in a message", () => {
          const [before, after] = shape.text;
          const type = nested(shape, INT);
          const listed = new CelEnvironment().registerFunction(returning("deep", type)).definitions();
          const written = listed.functions.find((held) => held.name === "deep")!.returns;
          expect(written === `${before.repeat(DEPTH)}int${after.repeat(DEPTH)}`).toBe(true);
          const [cut, closing] = formatType(type).split("...");
          expect(cut!.match(/list|map|string|optional|Box/g)!.length).toBe(TYPE_TEXT_NODE_LIMIT);
          expect(before.repeat(TYPE_TEXT_NODE_LIMIT).startsWith(cut!)).toBe(true);
          expect(closing).toMatch(/^>+$/);
        });
      }
    });
  }

  it("stands as a map where a record of records does", () => {
    const records = nested(SHAPES.record!, INT);
    expect(assignable(records, nested(SHAPES.map!, INT))).toBe(true);
    expect(assignable(records, nested(SHAPES.map!, STRING))).toBe(false);
    expect(bottomOf(unify(records, nested(SHAPES.map!, INT)), mapValue)).toBe(INT);
  });

  it("widens a union by the members of another it has a join with", () => {
    const union = (leaf: CelType) => nested({ ...SHAPES.list!, nest: (type) => unionOf([listOf(type), STRING]) }, leaf);
    const [left, right] = [union(INT), union(BOOL)];
    const joined = unify(left, right);
    if (joined.kind !== "union" || left.kind !== "union" || right.kind !== "union") throw new Error("not a union");
    expect(joined.members.length).toBe(3);
    expect([left.members[0], left.members[1], right.members[0]].every((member, at) => member === joined.members[at])).toBe(true);
  });

  it("matches a parameter of its depth, binding and substituting what is at the bottom", () => {
    for (const name of ["list", "map", "optional", "named type"]) {
      const shape = SHAPES[name]!;
      const environment = new CelEnvironment()
        .registerVariable("deep", nested(shape, INT))
        .registerVariable("other", nested(shape, STRING))
        .registerFunction(returning("same", nested(shape, parameterOf("A")), [nested(shape, parameterOf("A"))]))
        .registerFunction(returning("ints", BOOL, [nested(shape, INT)]));
      const checked = environment.check("same(deep)");
      expect(checked.diagnostics, name).toEqual([]);
      expect(bottomOf(checked.type!, shape.beneath), name).toBe(INT);
      expect(environment.check("ints(deep)").valid, name).toBe(true);
      expect(environment.check("ints(other)").diagnostics.length, name).toBe(1);
    }
  });

  it("is compared with null taken out at every level", () => {
    // `==` over a list and a map is this registration's alone, and it admits no null in either.
    const nullable = (shape: Shape): Shape => ({ ...shape, nest: (type) => shape.nest(unionOf([type, NULL])) });
    const [lists, maps] = [SHAPES.list!, SHAPES.map!];
    const environment = new CelEnvironment()
      .registerFunction(returning("==", STRING, [nested(lists, INT), nested(maps, INT)]))
      .registerVariable("lists", nested(nullable(lists), INT))
      .registerVariable("maps", nested(nullable(maps), INT));
    const checked = environment.check("lists == maps");
    expect(checked.diagnostics).toEqual([]);
    expect(checked.type).toBe(STRING);
  });

  it("is read from text", () => {
    // The recursive reader failed first between 4,000 and 16,000 levels, by how warm it ran.
    const depth = 40_000;
    let type = new CelEnvironment().typeExpression(`${"map<string, optional<".repeat(depth / 2)}int${">>".repeat(depth / 2)}`);
    for (let level = 0; level < depth / 2; level += 1) {
      type = SHAPES.optional!.beneath(mapValue(type)!)!;
    }
    expect(type).toBe(INT);
  });
});

/**
 * A walk that builds a union at every level compares its members through the one memo of the
 * walk; compared afresh, each level would be walked to the bottom again. Counted, as the
 * gates of `checker-cost.test.ts` are, which is why this reaches the count.
 */
describe("the cost of building a union at every level", () => {
  /** Each level a union of two lists that differ at the bottom alone, built over the two levels below. */
  function twoChains(depth: number, bottom: CelType): CelType {
    let [left, right]: [CelType, CelType] = [INT, bottom];
    for (let level = 0; level < depth; level += 1) {
      [left, right] = [unionPair(left, right), unionPair(right, left)];
    }
    return left;
  }
  const unionPair = (one: CelType, other: CelType): CelType => ({ kind: "union", members: [listOf(one), listOf(other), NULL] });

  const walks: Readonly<Record<string, (depth: number) => () => unknown>> = {
    "a join of two unions": (depth) => {
      const shape = { ...SHAPES.list!, nest: (type: CelType) => unionOf([listOf(type), STRING]) };
      const [left, right] = [nested(shape, INT, depth), nested(shape, BOOL, depth)];
      return () => unify(left, right);
    },
    "a join taking null apart": (depth) => {
      const [left, right] = [twoChains(depth, STRING), nested(SHAPES.union!, BOOL, depth)];
      return () => unify(left, right);
    },
    "a parameter's removal": (depth) => {
      const type = twoChains(depth, parameterOf("T"));
      return () => withoutParameters(type);
    },
    "null's removal": (depth) => {
      const environment = new CelEnvironment().registerVariable("lists", twoChains(depth, STRING)).registerVariable("map", "map<string, int>");
      return () => environment.check("lists == map");
    },
  };

  for (const [name, walk] of Object.entries(walks)) {
    it(`grows linearly with the depth in ${name}`, () => {
      const visits = (depth: number) => {
        const run = walk(depth);
        const before = typeVisits();
        run();
        return typeVisits() - before;
      };
      // Each pair is judged before the next size runs, so a quadratic walk fails at the smallest.
      const smallest = visits(250);
      const middle = visits(500);
      expect(middle).toBeLessThanOrEqual(2.5 * smallest);
      expect(visits(1000)).toBeLessThanOrEqual(2.5 * middle);
    });
  }

  it("keeps no answer per pair of members where two wide unions join", () => {
    const kept = (width: number) => {
      const wide = (name: string, leaf: CelType): CelType =>
        unionOf(Array.from({ length: width }, (_, at) => recordOf(new Map([[`${name}${at}`, leaf]]))));
      const [left, right] = [wide("a", INT), wide("b", STRING)];
      const before = keptPairAnswers();
      const joined = unify(left, right);
      expect(joined.kind === "union" && joined.members.length).toBe(2 * width);
      return keptPairAnswers() - before;
    };
    const narrow = kept(50);
    expect(narrow).toBeGreaterThan(0);
    expect(kept(100)).toBeLessThanOrEqual(2.5 * narrow);
  });
});

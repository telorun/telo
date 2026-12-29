import { describe, expect, it } from "vitest";
import {
  CelEnvironment,
  type CelType,
  DOUBLE,
  DYN,
  fieldMapType,
  type FieldDeclaration,
  INT,
  type JsonSchemaNode,
  listOf,
  NULL,
  optionalOf,
  recordOf,
  schemaType,
  STRING,
  typesEqual,
  unionOf,
} from "../src/index.js";
// The meet is no export, and no schema writes an optional: a host's type alone reaches that walk.
import { meetTypes } from "../src/json-schema-type.js";

/**
 * A schema of any depth is read, and two types of any depth met, without the native stack, with
 * the type and the reports its three-deep instance has. The depth is one every case here
 * overflowed at while the reader recursed; a deep answer is read by a loop, since `toEqual`
 * recurses.
 */
const DEPTH = 10_000;

/** `DEPTH` definitions, each reaching the next as `link` writes it, the last one `last`. */
function chain(link: (next: JsonSchemaNode) => JsonSchemaNode, last: JsonSchemaNode): JsonSchemaNode {
  const $defs: Record<string, JsonSchemaNode> = { [`D${DEPTH}`]: last };
  for (let at = 0; at < DEPTH; at += 1) $defs[`D${at}`] = link({ $ref: `#/$defs/D${at + 1}` });
  return { $ref: "#/$defs/D0", $defs };
}

/** What a container of one shape holds beneath; nothing where the type is of another shape. */
type Beneath = (type: CelType) => CelType | undefined;

const fieldA: Beneath = (type) =>
  type.kind === "record" && type.fields.size === 1 && Object.keys(type).join() === "kind,fields" ? type.fields.get("a") : undefined;
const element: Beneath = (type) => (type.kind === "list" && !type.prefixElements ? type.element : undefined);
const mapValue: Beneath = (type) => (type.kind === "map" && type.key === STRING ? type.value : undefined);

/** What is at the bottom of a type exactly `DEPTH` containers of one shape deep. */
function bottomOf(type: CelType, beneath: Beneath): CelType {
  let at = type;
  for (let level = 0; level < DEPTH; level += 1) {
    const held = beneath(at);
    if (held === undefined) throw new Error(`level ${level} is a ${at.kind} of another shape`);
    at = held;
  }
  return at;
}

/** Each way one node reaches the next, and what the chain's type is over an integer at its end. */
const FORMS: Readonly<Record<string, { link: (next: JsonSchemaNode) => JsonSchemaNode; expectType: (type: CelType) => void }>> = {
  "a bare reference": { link: (next) => next, expectType: (type) => expect(type).toBe(INT) },
  "an allOf": { link: (next) => ({ allOf: [next] }), expectType: (type) => expect(type).toBe(INT) },
  "a property": {
    link: (next) => ({ type: "object", properties: { a: next } }),
    expectType: (type) => expect(bottomOf(type, fieldA)).toBe(INT),
  },
  items: { link: (next) => ({ type: "array", items: next }), expectType: (type) => expect(bottomOf(type, element)).toBe(INT) },
  "an anyOf": {
    link: (next) => ({ anyOf: [next, { type: "string" }] }),
    expectType: (type) => expect(type).toEqual({ kind: "union", members: [INT, STRING] }),
  },
  additionalProperties: {
    link: (next) => ({ type: "object", additionalProperties: next }),
    expectType: (type) => expect(bottomOf(type, mapValue)).toBe(INT),
  },
  "an if": {
    link: (next) => ({ if: {}, then: next, else: { type: "string" } }),
    expectType: (type) => expect(type).toEqual({ kind: "union", members: [INT, STRING] }),
  },
  "a property two allOf halves declare": {
    link: (next) => ({ type: "object", allOf: [{ properties: { a: next } }, { properties: { a: next } }] }),
    expectType: (type) => expect(bottomOf(type, fieldA)).toBe(INT),
  },
};

describe("a schema ten thousand references deep", () => {
  for (const [name, { link, expectType }] of Object.entries(FORMS)) {
    it(`is typed to its end through ${name}, what cannot be judged there reported`, () => {
      const { type, unjudged, recursive } = schemaType({ node: chain(link, { type: "integer", unevaluatedProperties: {} }) });
      expectType(type);
      expect(unjudged).toEqual([{ pointer: `/$defs/D${DEPTH}`, keywords: ["unevaluatedProperties"], reason: "keyword-not-read" }]);
      expect(recursive).toEqual([]);
    });
  }

  it("ends where it comes back to its start, declared recursive", () => {
    const { type, unjudged, recursive } = schemaType({ node: chain(FORMS["a property"]!.link, { $ref: "#/$defs/D0" }) });
    expect(bottomOf(type, fieldA)).toBe(DYN);
    expect(unjudged).toEqual([]);
    expect(recursive).toEqual([{ pointer: "/$defs/D0", reference: "#/$defs/D0" }]);
  });

  it("is checked against, every node read listed and the result located", () => {
    const schema = chain(FORMS["a property"]!.link, { type: "integer" });
    const checked = new CelEnvironment().registerVariable("x", { schema }).check("x", { schemaDependencies: true, schemaNodes: true });
    expect(checked.diagnostics).toEqual([]);
    expect(bottomOf(checked.type!, fieldA)).toBe(INT);
    expect(checked.resultOrigins!.map((origin) => origin.schemaNode?.pointer)).toEqual(["/$defs/D0"]);
    const pointers = [""];
    for (let at = 0; at < DEPTH; at += 1) pointers.push(`/$defs/D${at}`, `/$defs/D${at}/properties/a`);
    pointers.push(`/$defs/D${DEPTH}`);
    expect(checked.schemaDependencies!.every((node) => node.document === schema)).toBe(true);
    expect(checked.schemaDependencies!.map((node) => node.pointer)).toEqual(pointers);
  });

  it("is digested, a difference at its end told", () => {
    const digest = (last: string) =>
      new CelEnvironment().registerVariable("x", { schema: chain(FORMS["a property"]!.link, { type: last }) }).digest();
    expect(digest("integer")).toBe(digest("integer"));
    expect(digest("integer")).not.toBe(digest("string"));
  });
});

describe("two types ten thousand deep", () => {
  const listOrNull: Beneath = (type) =>
    type.kind === "union" && type.members.length === 2 && type.members[1] === NULL ? element(type.members[0]!) : undefined;
  const shapes: Readonly<Record<string, readonly [nest: (type: CelType) => CelType, beneath: Beneath]>> = {
    lists: [listOf, element],
    records: [(type) => recordOf(new Map([["a", type]])), fieldA],
    optionals: [optionalOf, (type) => (type.kind === "optional" ? type.value : undefined)],
    unions: [(type) => unionOf([listOf(type), NULL]), listOrNull],
  };
  const nested = (nest: (type: CelType) => CelType, leaf: CelType) => {
    let type = leaf;
    for (let level = 0; level < DEPTH; level += 1) type = nest(type);
    return type;
  };

  for (const [name, [nest, beneath]] of Object.entries(shapes)) {
    it(`meet as ${name}, the narrower bottom kept`, () => {
      expect(bottomOf(meetTypes(nested(nest, INT), nested(nest, DOUBLE))!, beneath)).toBe(INT);
    });
  }

  it("meet member by member where they are equal unions", () => {
    const [nest, beneath] = shapes.unions!;
    const [left, right] = [nested(nest, INT), nested(nest, INT)];
    const met = meetTypes(left, right)!;
    expect(bottomOf(met, beneath)).toBe(INT);
    expect(met !== left && met !== right && typesEqual(met, left)).toBe(true);
  });
});

it("a field map ten thousand deep is typed", () => {
  let fields: Readonly<Record<string, FieldDeclaration>> = { a: "int" };
  for (let level = 1; level < DEPTH; level += 1) fields = { a: { fields } };
  expect(bottomOf(fieldMapType(fields, (text) => new CelEnvironment().typeExpression(text)), fieldA)).toBe(INT);
});

it("a field map holding itself is refused, and one shared by two fields is not", () => {
  const readType = (text: string) => new CelEnvironment().typeExpression(text);
  const ring: Record<string, FieldDeclaration> = { a: "int" };
  ring.next = { fields: ring };
  // The whole error, since an exhausted stack is a `RangeError` too.
  expect(() => fieldMapType(ring, readType)).toThrow(new RangeError("fieldMapType: the declaration holds itself"));
  const shared: FieldDeclaration = { fields: { a: "int" } };
  const held = recordOf(new Map([["a", INT]]));
  expect(typesEqual(fieldMapType({ left: shared, right: shared }, readType), recordOf(new Map([["left", held], ["right", held]])))).toBe(true);
});

describe("schemas a host's resolver answers", () => {
  const refused = new RangeError(
    "resolveSchemaType: 100000 documents are open inside one another; a recursive schema must be answered by the same node object every time",
  );
  const linked = (): JsonSchemaNode => ({ properties: { next: { $ref: "Node" } } });
  /** A schema leading to the node `answered` gives each time the host is asked for `Node`. */
  const crossing = (answered: () => JsonSchemaNode) =>
    schemaType(
      { node: { $ref: "Node" } },
      { resolveSchemaType: ({ node }) => (node.$ref === "Node" ? { document: { node: answered() } } : undefined) },
    );

  it("refuses a recursive shape answered by a fresh document every time", () => {
    expect(() => crossing(linked)).toThrow(refused);
  });

  it("ends the same shape answered by one node, declared recursive", () => {
    const node = linked();
    const { type, unjudged, recursive } = crossing(() => node);
    expect(type).toEqual(recordOf(new Map([["next", DYN]])));
    expect(unjudged).toEqual([]);
    expect(recursive).toEqual([{ pointer: "", throughReference: "" }]);
  });

  it("types a finite chain of ten thousand documents, each its own", () => {
    let left = DEPTH;
    const { type } = crossing(() => (left-- === 0 ? { type: "integer" } : linked()));
    expect(bottomOf(type, (held) => (held.kind === "record" ? held.fields.get("next") : undefined))).toBe(INT);
  });

  it("counts no document it has finished reading", () => {
    const properties: Record<string, JsonSchemaNode> = {};
    for (let at = 0; at <= 100_000; at += 1) properties[`p${at}`] = { $ref: "Leaf" };
    const { type } = schemaType(
      { node: { properties } },
      { resolveSchemaType: ({ node }) => (node.$ref === "Leaf" ? { document: { node: { type: "integer" } } } : undefined) },
    );
    expect(type.kind === "record" && type.fields.size).toBe(100_001);
  });
});

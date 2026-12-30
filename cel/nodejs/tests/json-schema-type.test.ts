import { describe, expect, it } from "vitest";
import { assignable, typesEqual } from "../src/cel-type.js";
import { CelEnvironment } from "../src/environment.js";
import { schemaType, type JsonSchemaNode } from "../src/json-schema-type.js";

const REQUEST: JsonSchemaNode = {
  type: "object",
  properties: {
    query: {
      type: "object",
      properties: {
        limit: { type: "integer" },
        tags: { type: "array", items: { type: "string" } },
      },
    },
    headers: { type: "object", additionalProperties: { type: "string" } },
    body: { type: ["object", "null"], properties: { id: { type: "string" } } },
    anything: { type: "object", additionalProperties: true, properties: { known: { type: "integer" } } },
    either: { anyOf: [{ type: "string" }, { type: "integer" }] },
  },
};

function environment(): CelEnvironment {
  return new CelEnvironment().registerVariable("request", { schema: REQUEST });
}

describe("a variable typed from a schema", () => {
  it("is typed to full depth, unions carried as unions", () => {
    const check = (source: string) => environment().check(source).typeName;
    expect(check("request")).toBe("map");
    expect(check("request.query")).toBe("map");
    expect(check("request.query.limit")).toBe("int");
    expect(check("request.query.tags")).toBe("list<string>");
    expect(check("request.query.tags[0]")).toBe("string");
    expect(check("request.headers")).toBe("map<string, string>");
    expect(check("request.headers['accept']")).toBe("string");
    expect(check("request.either")).toBe("string|int");
  });

  it("makes a typo two levels in a ranged error naming what is declared", () => {
    const result = environment().check("request.query.limti");
    expect(result.diagnostics).toEqual([
      {
        code: "CEL_UNKNOWN_FIELD",
        message: '"limti" is not declared here (declared: limit, tags)',
        range: [14, 19],
      },
    ]);
  });

  it("reaches a host's own property name because it is undeclared, not because of its name", () => {
    const result = environment().check("request.__proto__");
    expect(result.diagnostics[0]?.code).toBe("CEL_UNKNOWN_FIELD");
    expect(result.diagnostics[0]?.range).toEqual([8, 17]);
    // The same verdict, from the same rule, for a name with nothing special about it.
    expect(environment().check("request.whatever").diagnostics[0]?.code).toBe("CEL_UNKNOWN_FIELD");
  });

  it("judges nothing below a schema that says a name may be anything", () => {
    const check = (source: string) => environment().check(source);
    expect(check("request.anything.known").typeName).toBe("int");
    expect(check("request.anything.unknown").valid).toBe(true);
    expect(check("request.anything.unknown.deeper").typeName).toBe("dyn");
  });

  it("reports a dereference of a nullable field, and takes the guard it is given", () => {
    const unguarded = environment().check("request.body.id");
    expect(unguarded.diagnostics).toEqual([
      {
        code: "CEL_NULLABLE_ACCESS",
        message:
          '"request.body" may be null — guard it (e.g. \'request.body != null && …\' or \'request.body == null ? … : request.body.id\') before reading .id',
        range: [13, 15],
      },
    ]);
    for (const guarded of [
      "request.body != null && request.body.id == 'x'",
      "request.body == null || request.body.id == 'x'",
      "request.body != null ? request.body.id : 'x'",
      "request.body == null ? 'x' : request.body.id",
      "!(request.body == null) && request.body.id == 'x'",
    ]) {
      expect(environment().check(guarded).diagnostics, guarded).toEqual([]);
    }
    // Exactly three constructs prove it: a guard written as a call proves nothing.
    const byCall = environment()
      .clone()
      .registerFunction("present(dyn): bool")
      .check("present(request.body) && request.body.id == 'x'");
    expect(byCall.diagnostics.map((diagnostic) => diagnostic.code)).toEqual(["CEL_NULLABLE_ACCESS"]);
  });

  it("still accepts a flat field map, so a host can type exactly as shallowly as it must", () => {
    const shallow = new CelEnvironment().registerVariable("self", {
      fields: { columns: "map", name: "string" },
    });
    expect(shallow.check("self.columns.anything.at.all").typeName).toBe("dyn");
    expect(shallow.check("self.name").typeName).toBe("string");
    expect(shallow.check("self.nmae").diagnostics[0]?.code).toBe("CEL_UNKNOWN_FIELD");
    const nested = new CelEnvironment().registerVariable("self", {
      fields: { columns: { fields: { id: "string" } } },
    });
    expect(nested.check("self.columns.id").typeName).toBe("string");
    expect(nested.check("self.columns.di").diagnostics[0]?.code).toBe("CEL_UNKNOWN_FIELD");
  });

  it("asks the host's resolver at every node, before the structure is read", () => {
    const seen: string[] = [];
    const environment = new CelEnvironment({
      resolveSchemaType: ({ node }) => {
        const marker = (node as { brand?: string }).brand;
        if (marker) seen.push(marker);
        return marker ? { name: marker } : undefined;
      },
    })
      .registerType({ name: "Port", base: "int" })
      .registerVariable("config", {
        schema: {
          type: "object",
          properties: {
            // The resolver wins over `type: "object"`, which is what "before the
            // structural rules" means.
            port: { type: "object", properties: { ignored: { type: "string" } }, brand: "Port" },
            name: { type: "string" },
          },
        },
      });
    expect(seen).toEqual(["Port"]);
    expect(environment.check("config.port").typeName).toBe("Port");
    expect(environment.check("config.port.ignored").diagnostics[0]?.code).toBe("CEL_TYPE_ERROR");
    expect(environment.check("config.name").typeName).toBe("string");
  });
});

describe("a reference", () => {
  const WITH_LOCAL_REF: JsonSchemaNode = {
    type: "object",
    properties: { user: { $ref: "#/$defs/User" } },
    $defs: {
      User: { type: "object", properties: { name: { type: "string" }, email: { type: "string" } } },
    },
  };

  it("is followed inside its own document, so a typo two levels in is a ranged error", () => {
    const typed = new CelEnvironment().registerVariable("subject", { schema: WITH_LOCAL_REF });
    expect(typed.check("subject.user.name").typeName).toBe("string");
    expect(typed.check("subject.user.nmae").diagnostics).toEqual([
      {
        code: "CEL_UNKNOWN_FIELD",
        message: '"nmae" is not declared here (declared: name, email)',
        range: [13, 17],
      },
    ]);
    expect(typed.schemaReports()).toEqual([]);
  });

  it("is read against the document a node belongs to, not against the node registered", () => {
    const typed = new CelEnvironment().registerVariable("subject", {
      schema: WITH_LOCAL_REF.properties!.user!,
      document: WITH_LOCAL_REF,
    });
    expect(typed.check("subject.email").typeName).toBe("string");
  });

  it("leaving the document is answered by the host, with the document to read instead", () => {
    const shared: JsonSchemaNode = {
      $defs: { Id: { type: "object", properties: { value: { type: "string" }, note: { unevaluatedProperties: {} } } } },
    };
    const typed = new CelEnvironment({
      resolveSchemaType: ({ node }) =>
        node.$ref === "shared.json#/$defs/Id"
          ? { document: { node: (shared.$defs as Record<string, JsonSchemaNode>).Id!, root: shared } }
          : undefined,
    }).registerVariable("subject", {
      schema: { type: "object", properties: { id: { $ref: "shared.json#/$defs/Id" } } },
    });
    expect(typed.check("subject.id.value").typeName).toBe("string");
    expect(typed.check("subject.id.vlaue").diagnostics[0]?.code).toBe("CEL_UNKNOWN_FIELD");
    // A node beyond the document the conversion was given reports where the reference
    // that led out of it stands, so a consumer can anchor a diagnostic at a line it has.
    expect(typed.schemaReports()).toEqual([
      {
        name: "subject",
        unjudged: [
          {
            pointer: "/properties/note",
            throughReference: "/properties/id",
            keywords: ["unevaluatedProperties"],
            reason: "keyword-not-read",
          },
        ],
        recursive: [],
      },
    ]);
  });

  it("the host does not answer is reported by pointer, never typed dyn in silence", () => {
    const typed = new CelEnvironment().registerVariable("subject", {
      schema: { type: "object", properties: { id: { $ref: "shared.json#/$defs/Id" } } },
    });
    expect(typed.check("subject.id.anything").typeName).toBe("dyn");
    expect(typed.schemaReports()).toEqual([
      {
        name: "subject",
        unjudged: [{ pointer: "/properties/id", keywords: ["$ref"], reason: "reference-unresolved" }],
        recursive: [],
      },
    ]);
  });

  it("naming nothing in its own document is reported the same way", () => {
    const typed = new CelEnvironment().registerVariable("subject", {
      schema: { type: "object", properties: { id: { $ref: "#/$defs/Missing" } } },
    });
    expect(typed.schemaReports()[0]?.unjudged).toEqual([
      { pointer: "/properties/id", keywords: ["$ref"], reason: "reference-unresolved" },
    ]);
  });

  it("re-entered on the descent terminates, declared as recursive rather than reported", () => {
    const typed = new CelEnvironment().registerVariable("subject", {
      schema: {
        $ref: "#/$defs/Node",
        $defs: {
          Node: {
            type: "object",
            properties: { name: { type: "string" }, child: { $ref: "#/$defs/Node" } },
          },
        },
      },
    });
    expect(typed.check("subject.name").typeName).toBe("string");
    expect(typed.check("subject.child.child.name").typeName).toBe("dyn");
    expect(typed.schemaReports()).toEqual([
      {
        name: "subject",
        unjudged: [],
        recursive: [{ pointer: "/$defs/Node", reference: "#/$defs/Node" }],
      },
    ]);
  });
});

describe("what a node says about its own type", () => {
  it("composes with allOf: a field of each half is read, a third is not declared", () => {
    const typed = new CelEnvironment().registerVariable("subject", {
      schema: {
        allOf: [
          { type: "object", properties: { left: { type: "string" } } },
          { type: "object", properties: { right: { type: "integer" } } },
        ],
      },
    });
    expect(typed.check("subject.left").typeName).toBe("string");
    expect(typed.check("subject.right").typeName).toBe("int");
    expect(typed.check("subject.absent").diagnostics[0]?.code).toBe("CEL_UNKNOWN_FIELD");
    expect(typed.schemaReports()).toEqual([]);
  });

  it("intersects a reference with what the node says beside it", () => {
    const typed = new CelEnvironment().registerVariable("subject", {
      schema: {
        $ref: "#/$defs/Named",
        type: "object",
        properties: { count: { type: "integer" } },
        $defs: { Named: { type: "object", properties: { name: { type: "string" } } } },
      },
    });
    expect(typed.check("subject.name").typeName).toBe("string");
    expect(typed.check("subject.count").typeName).toBe("int");
  });

  it("reports two things it says that cannot both hold", () => {
    const typed = new CelEnvironment().registerVariable("subject", {
      schema: { allOf: [{ type: "string" }, { type: "integer" }] },
    });
    expect(typed.check("subject").typeName).toBe("dyn");
    expect(typed.schemaReports()[0]?.unjudged).toEqual([
      { pointer: "", keywords: ["allOf"], reason: "intersection-empty" },
    ]);
  });

  it("types a constant and an enumeration from their values, beside a host-typed branch", () => {
    const typed = new CelEnvironment({
      resolveSchemaType: ({ node }) => ((node as { brand?: string }).brand ? { name: "Path" } : undefined),
    })
      .registerType({ name: "Path", base: "string" })
      .registerVariable("file", {
        schema: { anyOf: [{ const: ":memory:" }, { brand: "Path" }] },
      })
      .registerVariable("mode", { schema: { enum: ["read", 1, null] } });
    expect(typed.check("file").typeName).toBe("string|Path");
    expect(typed.check("mode").typeName).toBe("string|int|null");
    expect(typed.schemaReports()).toEqual([]);
  });

  it("reports a keyword it has no rule for, beside the type it did produce", () => {
    const typed = new CelEnvironment().registerVariable("subject", {
      schema: {
        type: "object",
        properties: {
          name: { type: "string", not: { properties: { a: { type: "string" } } } },
          pair: { type: "array", prefixItems: [{ type: "string" }], additionalItems: false },
          keyed: { type: "object", unevaluatedProperties: { type: "string" } },
        },
      },
    });
    // What it could read, it still read.
    expect(typed.check("subject.name").typeName).toBe("string");
    expect(typed.check("subject.pair").typeName).toBe("list");
    expect(typed.schemaReports()[0]?.unjudged).toEqual([
      { pointer: "/properties/name", keywords: ["not"], reason: "shape-not-read" },
      { pointer: "/properties/pair", keywords: ["prefixItems", "additionalItems"], reason: "shape-not-read" },
      { pointer: "/properties/keyed", keywords: ["unevaluatedProperties"], reason: "keyword-not-read" },
    ]);
  });

  it("reads a type name that is an object property of JavaScript as no type, and reports it", () => {
    const typed = new CelEnvironment().registerVariable("subject", {
      schema: { type: "object", properties: { a: { type: "constructor" } } },
    });
    expect(typed.check("subject.a").typeName).toBe("dyn");
    expect(typed.schemaReports()[0]?.unjudged).toEqual([
      { pointer: "/properties/a", keywords: ["type"], reason: "shape-not-read" },
    ]);
  });

  it("reports a type name the host answered and nothing registered", () => {
    const typed = new CelEnvironment({
      resolveSchemaType: ({ node }) => ((node as { brand?: string }).brand ? { name: "Port" } : undefined),
    }).registerVariable("subject", {
      // Nothing registers `Port`, so the host is disagreeing with itself: the structural
      // reading still stands, and the disagreement is reported beside it rather than lost.
      schema: { type: "object", properties: { port: { type: "integer", brand: "Port" } } },
    });
    expect(typed.check("subject.port").typeName).toBe("int");
    expect(typed.schemaReports()[0]?.unjudged).toEqual([
      {
        pointer: "/properties/port",
        keywords: [],
        typeName: "Port",
        reason: "named-type-unregistered",
      },
    ]);
  });

  it("says nothing about a node that constrains no type, and reports nothing either", () => {
    const typed = new CelEnvironment().registerVariable("subject", {
      schema: { type: "object", properties: { free: { description: "anything", minLength: 2 } } },
    });
    expect(typed.check("subject.free.whatever").typeName).toBe("dyn");
    expect(typed.schemaReports()).toEqual([]);
  });
});

/** Reading a list by a member's name is refused without reading its element; by an index it reads it. */
describe("a list read by a member's name", () => {
  // Written anew at each place, since one object read twice is located where it was read first.
  const list = (): JsonSchemaNode => ({ type: "array", items: { type: "string" } });
  const environment = new CelEnvironment({ enableOptionalTypes: true })
    .registerVariable("x", { schema: { properties: { l: list(), u: { anyOf: [list(), { properties: { a: { type: "integer" } } }] } } } })
    .registerVariable("a.b", { schema: list() });

  for (const [form, source, origins, judged] of [
    ["beside a record in a union", "x.u.a", [undefined, "/properties/u/anyOf/1/properties/a"], ["/properties/u/anyOf/0"]],
    ["through an optional", "x.?l.a + 1", [undefined], ["/properties/l", undefined]],
    ["of a dotted declaration", "a.b.c", [undefined], [""]],
    ["as an index", "x.l['a']", ["/properties/l/items"], [undefined]],
  ] as const) {
    it(`names only a node it read, ${form}`, () => {
      const checked = environment.check(source, { schemaNodes: true });
      expect(checked.resultOrigins!.map((origin) => origin.schemaNode?.pointer)).toEqual(origins);
      expect(checked.diagnostics.map((diagnostic) => diagnostic.schemaNode?.pointer)).toEqual(judged);
    });
  }
});

/**
 * A part of the one normal form stands on every source it was met from, so a member two parts
 * of the composition type is read from neither's node alone.
 */
describe("a member of pattern parts a record met with a map was grouped into", () => {
  const environment = new CelEnvironment().registerVariable("x", {
    schema: {
      allOf: [
        { patternProperties: { "^a": { type: "integer" } }, additionalProperties: { type: "string" } },
        { patternProperties: { "^b": { type: "integer" } } },
        { additionalProperties: { type: "integer" } },
      ],
    },
  });

  for (const [source, judged] of [
    ["x.b1", []],
    ["x.b1 + 'a'", [undefined]],
  ] as const) {
    it(`names no node for ${source}`, () => {
      const checked = environment.check(source, { schemaNodes: true });
      expect(checked.diagnostics.map((diagnostic) => diagnostic.schemaNode?.pointer)).toEqual(judged);
      if (judged.length === 0) expect(checked.resultOrigins!.map((origin) => origin.schemaNode?.pointer)).toEqual([undefined]);
    });
  }
});

/**
 * A conversion joins the same types once and hands every place asking the one answer, while a
 * node is told by the identity of the type read there: each place holds a copy of its own.
 */
describe("two nodes meeting the same types past the expansion limit", () => {
  const wide = (name: string): JsonSchemaNode => ({
    anyOf: [...Array.from({ length: 9 }, (_, at): JsonSchemaNode => ({ properties: { [`${name}${at}`]: { type: "string" } } })), { type: "null" }],
  });
  // The first two pass the limit, so no meet has answered the join of all three.
  const three: JsonSchemaNode = { allOf: [{ $ref: "#/$defs/w" }, { $ref: "#/$defs/y" }, { $ref: "#/$defs/z" }] };
  const checked = (source: string, properties: Record<string, JsonSchemaNode>) =>
    new CelEnvironment()
      .registerVariable("x", { schema: { properties, $defs: { w: wide("w"), y: wide("y"), z: wide("z") } } })
      .check(source, { schemaNodes: true, schemaDependencies: true });

  it("each locate a member of the union they are read as at their own node", () => {
    for (const name of ["a", "b"]) {
      const { type, resultOrigins } = checked(`x.${name} != null ? x.${name} : {'k': 'v'}`, { a: three, b: { ...three } });
      expect(type!.kind).toBe("map");
      expect(resultOrigins!.map((origin) => origin.schemaNode?.pointer)).toEqual([`/properties/${name}`, undefined]);
    }
  });

  it("are two branches of a union, the second read whole where it is dropped as equal", () => {
    const { schemaDependencies } = checked("x.k", { k: { anyOf: [three, { ...three }] } });
    const pointers = schemaDependencies!.map((node) => node.pointer).filter((pointer) => !/^\/\$defs\/.\/anyOf/.test(pointer));
    const first = ["/properties/k/anyOf/0", "/properties/k/anyOf/0/allOf/0", "/properties/k/anyOf/0/allOf/1", "/properties/k/anyOf/0/allOf/2"];
    expect(pointers).toEqual(["", "/properties/k", ...first, "/$defs/w", "/$defs/y", "/$defs/z", "/properties/k/anyOf/1"]);
  });
});

/**
 * Two unions of nine shapes met past the expansion limit stand as the map their eighteen members
 * join as. A union its value was joined from is one operand of eighteen, so no node gave the
 * value; a container handed in whole keeps the nodes its members were read from.
 */
describe("a union beneath the container a join past the expansion limit built", () => {
  const either: JsonSchemaNode = { type: ["string", "integer"] };
  const wider: JsonSchemaNode = { type: ["string", "integer", "boolean"] };
  const listOf = (items: JsonSchemaNode): JsonSchemaNode => ({ type: "array", items });
  const nine = (name: string, held: JsonSchemaNode, last = held): JsonSchemaNode => ({
    anyOf: Array.from({ length: 9 }, (_, at): JsonSchemaNode => ({ properties: { [`${name}${at}`]: structuredClone(at === 8 ? last : held) } })),
  });

  // The last of the eighteen is the one the join answers where all hold one type.
  for (const [form, held, last, source, pointer] of [
    ["is read from no node as a map's value", either, either, "x.l.a + 1", undefined],
    ["is read from no node as an element of a list the join built", listOf(either), listOf(wider), "x.l.a[0] + 1", undefined],
    ["keeps its node, listed, in a list handed in whole", listOf(either), listOf(either), "x.l.a[0] + 1", "/properties/l/allOf/1/anyOf/8/properties/b8/items"],
  ] as const) {
    it(form, () => {
      const { diagnostics, schemaDependencies } = new CelEnvironment()
        .registerVariable("x", { schema: { properties: { l: { allOf: [nine("a", held), nine("b", held, last)] } } } })
        .check(source, { schemaNodes: true, schemaDependencies: true });
      expect(diagnostics.map(({ code, schemaNode }) => [code, schemaNode?.pointer])).toEqual([["CEL_TYPE_ERROR", pointer]]);
      if (pointer !== undefined) expect(schemaDependencies!.map((node) => node.pointer)).toContain(pointer);
    });
  }
});

/**
 * Twice-per-level work on a shape nested `depth` deep is 2^depth: at the depths below a
 * second, a regression to it takes several seconds, so a one-second bound tells the two
 * apart on any machine.
 */
describe("the cost of a deep schema", () => {
  const BOUND_MS = 1000;

  /** A record `depth` deep through its undeclared members, each level declaring `b`. */
  function undeclaredChain(depth: number): JsonSchemaNode {
    let node: JsonSchemaNode = { type: "object", properties: { b: { type: "string" } } };
    for (let at = 0; at < depth; at += 1) node = { type: "object", properties: { b: { type: "string" } }, additionalProperties: node };
    return node;
  }

  /** A one-position tuple nested `depth` deep. */
  function tupleChain(depth: number): JsonSchemaNode {
    let node: JsonSchemaNode = { type: "string" };
    for (let at = 0; at < depth; at += 1) node = { type: "array", prefixItems: [node], items: false };
    return node;
  }

  it("meets two records with typed undeclared members once per level", () => {
    const schema = undeclaredChain(22);
    const started = performance.now();
    const typed = new CelEnvironment().registerVariable("x", { schema: { allOf: [schema, structuredClone(schema)] } });
    expect(performance.now() - started).toBeLessThan(BOUND_MS);
    expect(typed.check("x.k.k.b").typeName).toBe("string");
  });

  it("compares and assigns two nested tuples once per level", () => {
    const [left, right] = [schemaType({ node: tupleChain(28) }).type, schemaType({ node: tupleChain(28) }).type];
    const started = performance.now();
    expect(typesEqual(left, right)).toBe(true);
    expect(assignable(left, right)).toBe(true);
    expect(performance.now() - started).toBeLessThan(BOUND_MS);
  });
});

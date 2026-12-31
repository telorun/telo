import { mergeTypeSchemas, type ResourceDefinition } from "@telorun/sdk";
import { describe, expect, it } from "vitest";
import { listRequests } from "../src/declaration-requests.js";
import { DefinitionRegistry } from "../src/definition-registry.js";
import { droppedInputsOf, takesInput } from "../src/dropped-inputs.js";
import { fillReadingAt } from "../src/fill-reading.js";
import { contractDeclaresMember } from "../src/holder-members.js";
import {
  declaredScalarPaths,
  defaultBearingPaths,
  normalizeDeclaredScalars,
  reachesMembersSlot,
  sensitivePaths,
  withContractDefaults,
  withLiveValuesSkipped,
} from "../src/invocation-contract.js";
import { matchOverlap, schemaNodesAt } from "../src/library-migrations/disjointness.js";
import { MergePatchSchema } from "../src/merge-patch-schema.js";
import { plainFormSchema, unspelledValueType } from "../src/plain-form-schema.js";
import { shapeNamedBy } from "../src/referenced-shape.js";
import { spanAttributePaths } from "../src/span-attribute.js";
import { schemaAtTypePath } from "../src/type-path.js";

// Each reader is called directly: what it costs is counted by an accessor on the test's
// own schema, which no analysis keeps, and the whole analysis reads the same schema by
// other walks as well.

type Schema = Record<string, any>;
type Lookup = (id: string) => Schema | undefined;

/** What one shape of a chain writes to lead to the next. */
type Form = "$ref" | "allOf" | "allOf twice";

/** `links` shapes, each leading to the next, the last being `end`; `followed` is told of each read of a `$ref`. */
function chain(links: number, form: Form, end: Schema, followed?: () => void): { schema: Schema; lookup: Lookup } {
  const to = (next: number): Schema =>
    Object.defineProperty({}, "$ref", {
      enumerable: true,
      get: () => {
        followed?.();
        return `telo:Acme/S${next}`;
      },
    });
  const shapes = new Map<string, Schema>();
  for (let i = 1; i < links; i++) {
    const next = form === "$ref" ? to(i + 1) : { allOf: form === "allOf" ? [to(i + 1)] : [to(i + 1), to(i + 1)] };
    shapes.set(`telo:Acme/S${i}`, next);
  }
  shapes.set(`telo:Acme/S${links}`, end);
  return { schema: { type: "object", allOf: [to(1)] }, lookup: (id) => shapes.get(id) };
}

/** `schema` descended through the first of each `allOf`: how many it is, and what stands beneath. */
function unfolded(schema: Schema): { depth: number; end: Schema } {
  let depth = 0;
  let at = schema;
  for (; at.allOf; at = at.allOf[0]) depth++;
  return { depth, end: at };
}

const COMPOSED: readonly Form[] = ["allOf"];
const ANY: readonly Form[] = ["$ref", "allOf"];
const STREAM = { "x-telo-type": "Telo.Stream" };
const object = (end: Schema): Schema => ({ type: "object", properties: { end } });

/** A reader, the forms it follows a chain of, what the chain ends in, and its answer for one of `links` in `form`. */
interface Reader {
  readonly forms: readonly Form[];
  readonly end: Schema;
  read(schema: Schema, lookup: Lookup, end: Schema): unknown;
  answer(links: number, form: Form): unknown;
}

const READERS: Record<string, Reader> = {
  withLiveValuesSkipped: {
    forms: COMPOSED,
    end: object(STREAM),
    read: (schema, lookup) => unfolded(withLiveValuesSkipped(schema, lookup)),
    answer: (links) => ({ depth: links, end: object({}) }),
  },
  defaultBearingPaths: {
    forms: COMPOSED,
    end: object({ default: 1 }),
    read: defaultBearingPaths,
    answer: () => [["end"]],
  },
  declaredScalarPaths: {
    forms: COMPOSED,
    end: object({ type: "integer" }),
    read: declaredScalarPaths,
    answer: () => [{ path: ["end"], form: "int64" }],
  },
  reachesMembersSlot: {
    forms: COMPOSED,
    end: object({ type: "string" }),
    read: reachesMembersSlot,
    answer: () => false,
  },
  withContractDefaults: {
    forms: COMPOSED,
    end: object({ default: {}, properties: { inner: { default: 1 } } }),
    read: (schema, lookup) => {
      const filled: string[] = [];
      return [withContractDefaults({}, schema, lookup, (path) => filled.push(path)), filled];
    },
    answer: () => [{ end: { inner: 1 } }, ["end", "end.inner"]],
  },
  sensitivePaths: {
    forms: ANY,
    end: object({ "x-telo-sensitive": true }),
    read: (schema, lookup) => sensitivePaths(schema, lookup),
    answer: () => [["end"]],
  },
  spanAttributePaths: {
    forms: ANY,
    end: object({ type: "string", "x-telo-span-attribute": "acme.end" }),
    read: (schema, lookup) => {
      const { attributes, problems } = spanAttributePaths(schema, lookup);
      return { attributes, problems };
    },
    answer: () => ({ attributes: [{ path: ["end"], name: "acme.end" }], problems: [] }),
  },
  matchOverlap: {
    forms: ANY,
    end: { ...object({ type: "integer" }), pattern: "x" },
    read: (schema, lookup) =>
      (["string", "integer"] as const).map(
        (type) => matchOverlap(schema, { type: "object", required: ["end"], properties: { end: { type } } }, { lookup })?.notes,
      ),
    answer: (links) => [
      undefined,
      [
        // What the schema's own node says of it last, after all it leads to.
        { kind: "declared", key: "end", pointer: "" },
        { kind: "unjudged", keyword: "pattern", pointer: "/" },
        ...(links > 1 ? [{ kind: "open", key: "end", pointer: "" }] : []),
      ],
    ],
  },
  schemaNodesAt: {
    forms: ANY,
    end: object({ title: "end" }),
    read: (schema, lookup) => schemaNodesAt(schema, schema, ["end"], lookup),
    answer: () => [{ title: "end" }],
  },
  MergePatchSchema: {
    forms: ANY,
    end: object({ type: "string" }),
    read: (schema, lookup) => {
      const patcher = new MergePatchSchema(lookup);
      const patch = patcher.patch(schema, schema);
      return { patch, entries: Object.keys(patcher.definitions).length, last: Object.entries(patcher.definitions).at(-1) };
    },
    answer: (links) => ({
      patch: { type: "object", allOf: [{ $ref: "#/$defs/Acme.S1Patch" }] },
      entries: links,
      last: [`Acme.S${links}Patch`, object({ anyOf: [{ type: "string" }, { type: "null" }] })],
    }),
  },
  unspelledValueType: {
    forms: ANY,
    end: object(STREAM),
    read: (schema, lookup) => unspelledValueType(schema, lookup),
    answer: () => "Telo.Stream",
  },
  shapeNamedBy: {
    forms: ANY,
    end: object({ type: "string" }),
    read: (schema, lookup) => unfolded(shapeNamedBy(schema, schema, lookup)),
    answer: (links, form) => ({ depth: form === "$ref" ? 1 : links, end: object({ type: "string" }) }),
  },
  takesInput: {
    forms: ANY,
    end: object({}),
    read: (schema, lookup) => {
      const definition = { kind: "Telo.Definition", metadata: { name: "Called", module: "Acme" }, inputType: schema } as unknown as ResourceDefinition;
      const scope = {
        defs: new DefinitionRegistry(),
        shapes: lookup,
        contracts: { resolveDefinition: () => undefined, declarationsFor: () => listRequests([]), conditions: undefined! },
      };
      return [takesInput(definition, "end", scope), takesInput(definition, "other", scope)];
    },
    answer: () => [true, false],
  },
  fillReadingAt: {
    forms: ANY,
    end: { properties: { end: { type: "string" }, other: {} } },
    read: (schema, lookup) => {
      const reading = fillReadingAt({ properties: { at: { allOf: schema.allOf } } }, undefined, lookup, ["at"], "own");
      return [reading.beyondPresence, reading.read(["end"]).here, reading.read(["other"]).here];
    },
    answer: () => [true, true, false],
  },
  contractDeclaresMember: {
    forms: ANY,
    end: object({}),
    read: (schema, lookup) => [contractDeclaresMember(schema, "end", lookup), contractDeclaresMember(schema, "other", lookup)],
    answer: () => [true, false],
  },
  schemaAtTypePath: {
    forms: ANY,
    end: object({ title: "end" }),
    read: (schema, lookup) => schemaAtTypePath(schema, ["end"], lookup),
    answer: () => ({ title: "end" }),
  },
};

describe.each(Object.entries(READERS))("%s", (_, { forms, end, read, answer }) => {
  it.each(forms)("reads a long chain of references, each written as %s", (form) => {
    const links = 10_000;
    const { schema, lookup } = chain(links, form, end);
    expect(read(schema, lookup, end)).toEqual(answer(links, form));
  });

  it.each([
    ...forms.map((form) => ({ form, sizes: [250, 500, 1_000] })),
    // Each shape conjoined with the next twice: read once per way, its cost doubles with each.
    { form: "allOf twice" as const, sizes: [8, 16, 32, 64] },
  ])("reads each reference written as $form a bounded number of times", ({ form, sizes }) => {
    let before: number | undefined;
    // A size is read only once the one before it was, so a reader reading once per way never reaches the long ones.
    for (const links of sizes) {
      let followed = 0;
      const { schema, lookup } = chain(links, form, end, () => followed++);
      expect(read(schema, lookup, end)).toEqual(answer(links, form));
      if (before !== undefined) expect(followed).toBeLessThanOrEqual(2.5 * before);
      before = followed;
    }
  });
});

describe.each(["sensitivePaths", "spanAttributePaths"])("%s", (name) => {
  const { end, read, answer } = READERS[name]!;

  it("reads a shape closing on itself a bounded number of times, however many ways lead to it", () => {
    let before: number | undefined;
    for (const links of [8, 16, 32, 64]) {
      let followed = 0;
      const again = Object.defineProperty({}, "$ref", { enumerable: true, get: () => (followed++, `telo:Acme/S${links}`) });
      const { schema, lookup } = chain(links, "allOf twice", { ...end, properties: { ...end.properties, again } }, () => followed++);
      expect(read(schema, lookup, end)).toEqual(answer(links, "allOf twice"));
      if (before !== undefined) expect(followed).toBeLessThanOrEqual(2.5 * before);
      before = followed;
    }
  });

  it("reads a chain entered at each of its links a bounded number of times", () => {
    let before: number | undefined;
    for (const links of [250, 500, 1_000]) {
      let followed = 0;
      const { schema, lookup } = chain(links, "$ref", end, () => followed++);
      const entries = Array.from({ length: links }, (_, i) => ({ $ref: `telo:Acme/S${i + 1}` }));
      expect(read({ ...schema, anyOf: entries }, lookup, end)).toEqual(answer(links, "$ref"));
      if (before !== undefined) expect(followed).toBeLessThanOrEqual(2.5 * before);
      before = followed;
    }
  });
});

it("a schema nested deep in memory is read in its plain form and searched for references", () => {
  let nested: Schema = { "x-telo-type": "Telo.TcpPort" };
  let named: Schema = { $ref: "telo:Acme/End" };
  for (let i = 0; i < 10_000; i++) [nested, named] = [{ allOf: [nested] }, { allOf: [named] }];
  expect(unfolded(plainFormSchema(nested))).toEqual({ depth: 10_000, end: { type: "integer" } });
  expect(unfolded(shapeNamedBy(named, named, () => ({ type: "string" })))).toEqual({ depth: 10_000, end: { type: "string" } });
});

it("a shape several ways lead to is expanded, and stripped of live values, once", () => {
  const { schema, lookup } = chain(3, "allOf twice", object(STREAM));
  for (const read of [withLiveValuesSkipped(schema, lookup), shapeNamedBy(schema, schema, lookup)]) {
    const [first, second] = read.allOf[0].allOf as [Schema, Schema];
    expect(first).toBe(second);
  }
});

it("an object read in two documents is expanded in each, in either property order", () => {
  const base: Schema = {
    type: "object",
    properties: { a: { type: "object", properties: { t: { $ref: "#/$defs/T" } } } },
    $defs: { T: { type: "string" } },
  };
  const wrapping = { type: "object", properties: { inner: { $ref: "telo:Acme/Base#/properties/a" } } };
  const b = { $ref: "#/properties/a" };
  const c = { $ref: "#/$defs/T" };
  for (const properties of [{ b, c }, { c, b }]) {
    const extending = mergeTypeSchemas([base, { type: "object", properties, $defs: { T: wrapping } }]) as Schema;
    const read = shapeNamedBy(extending, extending, (id) => (id === "telo:Acme/Base" ? base : undefined));
    expect(read.properties.b.properties.t.properties.inner.properties.t).toEqual({ type: "string" });
  }
});

it("an expansion closing on itself through two documents ends", () => {
  const to = (shape: string): Schema => ({ type: "object", properties: { inner: { $ref: `telo:Acme/${shape}#/properties/a` } } });
  const base: Schema = {
    type: "object",
    properties: { a: { type: "object", properties: { t: { $ref: "#/$defs/T" } } } },
    $defs: { T: to("Extending") },
  };
  const extending = mergeTypeSchemas([base, { type: "object", $defs: { T: to("Base") } }]) as Schema;
  const read = shapeNamedBy(extending, extending, (id) => (id === "telo:Acme/Base" ? base : extending));
  // Both documents are read once each way round, and the reference followed first is left as written.
  const once = read.properties.a.properties.t.properties.inner.properties.t.properties.inner;
  expect(once.properties.t).toEqual({ $ref: "#/$defs/T" });
});

it("a node leading back to itself through its shape is not remembered as the contract's own", () => {
  const node: Schema = {
    type: "object",
    properties: { body: { "x-telo-type": "Telo.Stream" }, child: { $ref: "telo:Acme/Tree#/properties/node" } },
  };
  const tree: Schema = { type: "object", properties: { node, leaf: { $ref: "#/properties/node/properties/child" } } };
  const read = withLiveValuesSkipped(tree, (id) => (id === "telo:Acme/Tree" ? tree : undefined));
  expect(read.properties.leaf).toEqual({
    type: "object",
    properties: { body: {}, child: { $ref: "telo:Acme/Tree#/properties/node" } },
  });
});

it("a shape and one extending it are stripped the same in either property order", () => {
  const next: Schema = { type: "object", properties: { up: { $ref: "telo:Acme/Base" } } };
  const base: Schema = { type: "object", properties: { next, body: STREAM } };
  const extending = mergeTypeSchemas([base, { type: "object", properties: { note: { type: "string" } } }]);
  const refs = { a: { $ref: "#/$defs/base" }, b: { $ref: "#/$defs/extending" } };
  for (const properties of [refs, { b: refs.b, a: refs.a }]) {
    const read = withLiveValuesSkipped({ properties, $defs: { base, extending } }, (id) => (id === "telo:Acme/Base" ? base : undefined));
    expect(read.properties.b).toEqual({
      type: "object",
      properties: {
        next: { type: "object", properties: { up: { type: "object", properties: { next, body: {} } } } },
        body: {},
        note: { type: "string" },
      },
    });
  }
});

it("a default filled each step of the way is read by what declares the member again, and by nothing else twice", () => {
  // Each shape fills a member of its own with a map, and all of them declare `shared`, filled by the last alone.
  const reads = (levels: number): number => {
    let followed = 0;
    const to = (next: number) => Object.defineProperty({}, "$ref", { enumerable: true, get: () => (followed++, `telo:Acme/S${next}`) });
    const shapes = new Map<string, Schema>();
    for (let i = 0; i < levels; i++) {
      shapes.set(`telo:Acme/S${i}`, {
        ...(i < levels - 1 ? { allOf: [to(i + 1), to(i + 1)] } : {}),
        properties: {
          [`own${i}`]: { default: {}, properties: { inner: { default: i } } },
          shared: { ...(i === levels - 1 ? { default: {} } : {}), properties: { [`by${i}`]: { default: i } } },
        },
      });
    }
    const filled = withContractDefaults({}, { allOf: [to(0)] }, (id) => shapes.get(id)) as Record<string, Schema>;
    for (let i = 0; i < levels; i++) {
      expect(filled[`own${i}`]).toEqual({ inner: i });
      expect(filled.shared![`by${i}`]).toBe(i);
    }
    return followed;
  };
  let before = reads(8);
  for (const levels of [16, 32, 64]) {
    const followed = reads(levels);
    expect(followed).toBeLessThanOrEqual(2.5 * before);
    before = followed;
  }
});

it("a path fixed in two forms is left in the last one a branch of it fixes", () => {
  const money = { type: "object", properties: { amount: { type: "integer" } } };
  const share = { type: "object", properties: { amount: { type: "number" } } };
  const contract = {
    $defs: { money, share, refund: { allOf: [{ $ref: "#/$defs/money" }] } },
    anyOf: [{ $ref: "#/$defs/money" }, { $ref: "#/$defs/share" }, { $ref: "#/$defs/refund" }],
  };
  const paths = declaredScalarPaths(contract);
  expect(paths).toEqual([
    { path: ["amount"], form: "double" },
    { path: ["amount"], form: "int64" },
  ]);
  expect(normalizeDeclaredScalars({ amount: 5 }, paths)).toEqual({ amount: 5n });
});

it("a path whose forms alternate is left in the last one, which reads what no earlier one wrote", () => {
  const amount = (schema: Schema) => ({ properties: { amount: schema } });
  const integer = amount({ type: "integer" });
  const paths = declaredScalarPaths({ anyOf: [integer, amount({ "x-telo-type": "Telo.Uint64" }), { ...integer }] });
  expect(paths.map(({ form }) => form)).toEqual(["uint64", "int64"]);
  // No exact uint is read from a number past 2^53, so the integer stays one.
  expect(normalizeDeclaredScalars({ amount: 2 ** 60 }, paths)).toEqual({ amount: 2n ** 60n });
});

it("an attribute two paths carry is the last one's a branch marks", () => {
  const turn = { type: "object", properties: { turn: { type: "string", "x-telo-span-attribute": "acme.id" } } };
  const session = { type: "object", properties: { session: { type: "string", "x-telo-span-attribute": "acme.id" } } };
  const contract = {
    $defs: { turn, session },
    allOf: [{ $ref: "#/$defs/turn" }, { $ref: "#/$defs/session" }, { allOf: [{ $ref: "#/$defs/turn" }] }],
  };
  expect(spanAttributePaths(contract).attributes).toEqual([
    { path: ["session"], name: "acme.id" },
    { path: ["turn"], name: "acme.id" },
  ]);
});

it("a holder reading beneath a member that leads back to it is read there", () => {
  // `left` says nothing itself, and leads back to the node whose `right` is held to a type.
  const holder: Schema = { properties: { left: { properties: { up: { $ref: "#" } } }, right: { type: "string" } } };
  const reading = fillReadingAt(holder, holder, () => undefined, [], "own");
  expect([reading.read([]).here, reading.read(["left"]).here, reading.read(["left", "up", "right"]).here]).toEqual([true, true, true]);
});

it.each([["Untyped", "Typed"], ["Typed", "Untyped"]])(
  "a member two documents hold as one object is read in each, with %s first",
  (...order) => {
    const member = { $ref: "#/$defs/T" };
    const holding = (T: Schema): Schema => ({ properties: { x: member }, $defs: { T } });
    const shapes: Record<string, Schema> = { "telo:Acme/Untyped": holding({}), "telo:Acme/Typed": holding({ type: "string" }) };
    const holder = { allOf: order.map((name) => ({ $ref: `telo:Acme/${name}` })) };
    const reading = fillReadingAt(holder, holder, (id) => shapes[id], [], "own");
    expect([reading.beyondPresence, reading.read([]).here, reading.read(["x"]).here]).toEqual([true, true, true]);
  },
);

/** `Outer`'s `V` names `N`, one object both hold: `Outer`'s `T` is closed, `Other`'s leads back to `V`. */
function throughTwoDocuments(): { lookup: Lookup; branches: Schema[] } {
  const N: Schema = { allOf: [{ $ref: "#/$defs/T" }] };
  const closed = { type: "object", additionalProperties: false, properties: { a: {} } };
  const shapes: Record<string, Schema> = {
    "telo:Acme/Outer": { $defs: { T: closed, V: { $ref: "#/$defs/N" }, N } },
    "telo:Acme/Other": { $defs: { T: { $ref: "telo:Acme/Outer#/$defs/V" }, N } },
  };
  return { lookup: (id) => shapes[id], branches: [{ $ref: "telo:Acme/Outer#/$defs/V" }, { $ref: "telo:Acme/Other#/$defs/N" }] };
}

it.each([["written", false], ["reversed", true]])(
  "an input is dropped by a union reaching one object in two documents, its branches as %s",
  (_, reversed) => {
    const { lookup, branches } = throughTwoDocuments();
    const inputTypes = [
      { type: "object", anyOf: reversed ? [...branches].reverse() : branches },
      { type: "object", properties: { a: {}, z: {} } },
    ];
    const kinds = inputTypes.map(
      (inputType, at) =>
        ({ kind: "Telo.Definition", metadata: { name: `K${at}`, module: "Acme" }, extends: `Acme.K${at + 1}`, inputType }) as unknown as ResourceDefinition,
    );
    const scope = {
      defs: new DefinitionRegistry(),
      shapes: lookup,
      contracts: {
        resolveDefinition: (kind: string) => kinds[Number(kind.split("K")[1])],
        declarationsFor: () => listRequests([]),
        conditions: undefined!,
      },
    };
    expect([takesInput(kinds[0]!, "a", scope), takesInput(kinds[0]!, "z", scope)]).toEqual([true, false]);
    expect([...droppedInputsOf({ ...kinds[0]!, controllers: ["x"] } as ResourceDefinition, scope).keys()]).toEqual(["z"]);
  },
);

it.each([["written", false], ["reversed", true]])(
  "a match is disjoint from a union reaching one object in two documents, its branches as %s",
  (_, reversed) => {
    const { lookup, branches } = throughTwoDocuments();
    const schema = { type: "object", anyOf: reversed ? [...branches].reverse() : branches };
    expect(matchOverlap(schema, { type: "object", required: ["z"] }, { lookup })).toBeUndefined();
  },
);

it("lists the defaults a second way reaches where the first closed on an open node", () => {
  const contract = {
    $defs: { W: { properties: { x: { allOf: [{ allOf: [{ $ref: "#/$defs/W" }] }], properties: { n: { type: "integer", default: 1 } } } } } },
    anyOf: [{ $ref: "#/$defs/W/properties/x" }, { $ref: "#/$defs/W/properties/x/allOf/0" }],
  };
  expect(defaultBearingPaths(contract).map((path) => path.join("."))).toEqual(["n", "x.n"]);
});

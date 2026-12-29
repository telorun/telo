/**
 * The environment's listing, the own-type agreement and the conversion by schema at depths the
 * native stack cannot hold. Deep values are compared by a loop: `toEqual` recurses.
 */
import { describe, expect, it } from "vitest";
import { sha256OfText } from "../src/sha256.js";
// The listing and the visit counter are not exports: a digest says nothing about which text
// differs, and the number of nodes a conversion walks is no part of its answer.
import { environmentListing } from "../src/environment-digest.js";
import { typeVisits } from "../src/type-visits.js";
import { CelEnvironment, celUint, representBySchema, schemaOwnTypesAgree } from "../src/index.js";
import type { JsonSchemaNode } from "../src/json-schema-type.js";
import { listOf, optionalOf, STRING, type CelType } from "../src/cel-type.js";

const DEPTH = 10_000;

/** The whole error, since an exhausted stack is a `RangeError` too. */
const HOLDS_ITSELF = (what: string) => new RangeError(`${what} holds itself`);

/** `seed` wrapped `depth` times. */
function nested<T>(seed: T, wrap: (inner: T) => T, depth = DEPTH): T {
  let held = seed;
  for (let level = 0; level < depth; level += 1) held = wrap(held);
  return held;
}

/** How many times `step` can be taken down `value`, and what is left. */
function descend(value: unknown, step: (held: any) => unknown): [number, unknown] {
  let held = value;
  for (let levels = 0; ; levels += 1) {
    const next = typeof held === "object" && held !== null ? step(held) : undefined;
    if (next === undefined) return [levels, held];
    held = next;
  }
}

describe("the environment's listing", () => {
  // A record shape of every kind the writer has: a tuple whose rest is numbered before its
  // positions (`@9` is the rest's type), two pattern parts in the order held, a finite set,
  // an absent member, shared and named types, and a namespaced result.
  const object = (name: string) => ({ type: "object", properties: { [name]: { type: "string" } } });
  const schema = {
    type: "object",
    properties: {
      pair: { $ref: "#/$defs/pair" },
      again: { $ref: "#/$defs/pair" },
      choice: { enum: ["b", "a", 2, 1.5, true, null] },
      gone: false,
      loose: { type: "array", prefixItems: [{ $ref: "#/$defs/c" }, {}], items: { $ref: "#/$defs/d" } },
      tail: { $ref: "#/$defs/c" },
      tail2: { $ref: "#/$defs/d" },
      open: {
        allOf: [
          {
            type: "object",
            patternProperties: { "^z": { type: "string" }, "^a": { type: "object", properties: { p: { type: "integer" } } } },
            additionalProperties: { type: "boolean" },
          },
          { type: "object", patternProperties: { "^m": { type: "integer" } }, additionalProperties: object("q") },
        ],
      },
      either: { anyOf: [{ type: "string" }, { type: "array", items: { type: "integer" } }] },
    },
    additionalProperties: { type: "object", properties: { extra: { type: "number" } } },
    $defs: {
      pair: {
        type: "array",
        prefixItems: [object("a"), { type: "integer" }],
        items: { type: "object", properties: { b: { type: "boolean" } } },
      },
      c: object("c"),
      d: object("d"),
    },
  } as unknown as JsonSchemaNode;
  const structure =
    '{"again":list<({"a":string}|int|{"b":bool}) [@3,int] ...@4>,"choice":(string|int|double|bool|null),' +
    '"either":(string|list<int>),"loose":list<dyn [{"c":string},dyn] ...{"d":string}>,' +
    '"open":{[/"^a":{"p":int},/"^z":string,...bool],[/"^m":int,...{"q":string}]},"pair":@1,"tail":@10,"tail2":@9,' +
    '-"gone",="choice":[null,true,i2,d1.5,"a","b"],...{"extra":double}}';

  it("writes every shape as it has", () => {
    const environment = new CelEnvironment({ standardLibrary: false, limits: { maxDepth: 64 }, enableOptionalTypes: true })
      .registerType({ name: "Money", base: "int", fields: { amount: "int", tags: "list<string>" } })
      .registerVariable("shape", { schema })
      .registerVariable("price", "map<string,optional<Money>>")
      .registerNamespace("Acme", ["quote(int): Money", { name: "describe", returns: { schema } }]);
    expect(environmentListing(environment).filter((line) => !line.startsWith("function "))).toEqual([
      'namespace Acme closed ["describe(…): map","quote(int): Money"]',
      `namespace-result Acme "describe(…): map" ${structure}`,
      "option enableOptionalTypes true",
      "option homogeneousAggregateLiterals false",
      'option limits {"maxDepth":64}',
      "option standardLibrary false",
      "option unlistedVariablesAreDyn false",
      'type Money int [] {"amount":"int","tags":"list<string>"} null',
      'variable price map<string,optional<"Money"<>>> false',
      `variable shape ${structure} false`,
    ]);
  });

  it("is written and digested for a type and an option of any depth", () => {
    const type = nested<CelType>(STRING, (inner) => listOf(optionalOf(inner)));
    const limits = nested<unknown>(1, (inner) => ({ held: [inner] }));
    const environment = new CelEnvironment({ standardLibrary: false, limits: limits as never }).registerVariable("deep", type);
    const lines = environmentListing(environment);
    expect(lines).toContain(`variable deep ${"list<optional<".repeat(DEPTH)}string${">>".repeat(DEPTH)} false`);
    expect(lines).toContain(`option limits ${'{"held":['.repeat(DEPTH)}1${"]}".repeat(DEPTH)}`);
    expect(environment.digest()).toBe(sha256OfText(lines.join("\n")));
  });

  it("writes an object held at two places at each", () => {
    const held = { n: 1 };
    const environment = new CelEnvironment({ standardLibrary: false, limits: { a: held, b: held } as never });
    expect(environmentListing(environment)).toContain('option limits {"a":{"n":1},"b":{"n":1}}');
  });

  it("throws for an option holding itself, which has no text", () => {
    const limits: Record<string, unknown> = {};
    limits.held = [limits];
    const environment = new CelEnvironment({ standardLibrary: false, limits: limits as never });
    expect(() => environment.digest()).toThrow(HOLDS_ITSELF("canonicalJson: the value"));
  });
});

describe("the own-type agreement", () => {
  const document = (value: unknown) => ({ node: { const: value } });
  const enumerated = (value: unknown) => ({ node: { enum: [value] } });
  const deep = (leaf: number) => nested<unknown>(leaf, (inner) => [{ held: inner }]);

  it("compares values of any depth", () => {
    expect(schemaOwnTypesAgree(document(deep(1)), document(deep(1)), "")).toBe(true);
    expect(schemaOwnTypesAgree(enumerated(deep(1)), enumerated(deep(1)), "")).toBe(true);
    expect(schemaOwnTypesAgree(enumerated(deep(1)), enumerated(deep(2)), "")).toBe(false);
  });

  it("compares an enum value holding one object at two places", () => {
    const held = { n: 1 };
    const value = { a: held, b: held };
    expect(schemaOwnTypesAgree(enumerated(value), enumerated(value), "")).toBe(true);
  });

  it("throws for an enum value holding itself, which has no text", () => {
    const value: unknown[] = [];
    value.push({ held: value });
    expect(() => schemaOwnTypesAgree(enumerated(value), enumerated(1), "")).toThrow(HOLDS_ITSELF("canonicalJson: the value"));
  });
});

describe("representBySchema in depth", () => {
  it("converts a value and a schema of any depth", () => {
    const schema = nested<unknown>({ type: "integer" }, (inner) => ({ type: "object", properties: { a: inner } }));
    const value = nested<unknown>(5, (inner) => ({ a: inner }));
    expect(descend(representBySchema(value, schema), (held) => held.a)).toEqual([DEPTH, 5n]);
  });

  it("follows a chain of bare references of any length", () => {
    const $defs: Record<string, unknown> = { [`n${DEPTH}`]: { type: "integer" } };
    for (let at = 0; at < DEPTH; at += 1) $defs[`n${at}`] = { $ref: `#/$defs/n${at + 1}` };
    expect(representBySchema(5, { $ref: "#/$defs/n0", $defs })).toBe(5n);
  });

  it("leaves a value alone under a chain of references that loops", () => {
    expect(representBySchema(5, { $ref: "#/$defs/a", $defs: { a: { $ref: "#/$defs/b" }, b: { $ref: "#/$defs/a" } } })).toBe(5);
  });

  it("skips a node already being applied at the same place", () => {
    expect(representBySchema(5, { allOf: [{ $ref: "#" }] })).toBe(5);
    expect(representBySchema(5, { type: "integer", allOf: [{ $ref: "#" }] })).toBe(5n);
    expect(representBySchema(5, { type: "integer", anyOf: [{ $ref: "#" }] })).toBe(5n);
    expect(representBySchema(5, { type: "integer", oneOf: [{ $ref: "#" }] })).toBe(5n);
  });

  it("keeps -0 apart from 0 where a node is applied to both", () => {
    const converted = representBySchema([0, -0], { items: { allOf: [{ type: "number" }] } }) as number[];
    expect(converted.map((held) => Object.is(held, -0))).toEqual([false, true]);
  });

  it("applies a node again at another place of a value", () => {
    const schema = { allOf: [{ $ref: "#" }], properties: { n: { type: "integer" }, next: { $ref: "#" } } };
    expect(representBySchema({ n: 1, next: { n: 2 } }, schema)).toEqual({ n: 1n, next: { n: 2n } });
  });

  it("throws where the value holds itself under a schema recursing with it", () => {
    const value: Record<string, unknown> = {};
    value.next = value;
    expect(() => representBySchema(value, { properties: { next: { $ref: "#" } } })).toThrow(HOLDS_ITSELF("representBySchema: the value"));
  });

  it("converts a value holding itself under a schema that does not recurse", () => {
    const value: Record<string, unknown> = { n: 5 };
    value.next = value;
    const converted = representBySchema(value, { properties: { n: { type: "integer" }, next: { properties: { n: { type: "integer" } } } } });
    expect(converted).toMatchObject({ n: 5n, next: { n: 5n } });
    expect((converted as { next: { next: unknown } }).next.next).toBe(value);
  });

  it("converts a container two siblings share, however deep it is", () => {
    const shared = { n: 5 };
    const value = nested<unknown>({ left: { n: shared }, right: { n: shared } }, (inner) => ({ a: inner }));
    const schema = {
      type: ["object", "integer"],
      properties: { a: { $ref: "#" }, left: { $ref: "#" }, right: { $ref: "#" }, n: { $ref: "#" } },
    };
    expect(descend(representBySchema(value, schema), (held) => held.a)).toEqual([DEPTH, { left: { n: { n: 5n } }, right: { n: { n: 5n } } }]);
  });

  /** `levels` nodes, each applying the next one twice, over one integer node. */
  const diamond = (levels: number): unknown => {
    const $defs: Record<string, unknown> = { [`n${levels}`]: { type: "integer" } };
    for (let at = 0; at < levels; at += 1) {
      $defs[`n${at}`] = { allOf: [{ $ref: `#/$defs/n${at + 1}` }, { $ref: `#/$defs/n${at + 1}` }] };
    }
    return { $ref: "#/$defs/n0", $defs };
  };

  /** Holds the nodes a conversion visits to a number linear in its levels. */
  const linear = (represented: (levels: number) => unknown): void => {
    const visits = (levels: number): number => {
      const before = typeVisits();
      represented(levels);
      return typeVisits() - before;
    };
    let held = visits(8);
    expect(held).toBeGreaterThan(0);
    for (const levels of [16, 32, 64]) {
      const next = visits(levels);
      expect(next).toBeLessThanOrEqual(2.5 * held);
      held = next;
    }
  };

  it("applies shared parts in work linear in their depth", () => {
    linear((levels) => expect(representBySchema(5, diamond(levels))).toBe(5n));
  });

  it("applies a recursion looping in place in work linear in the value's depth", () => {
    // `allOf` comes back to the node at its own place, so every visit beneath is cut short.
    const schema = {
      allOf: [{ $ref: "#" }],
      properties: { a: { $ref: "#" }, n: { type: "integer" } },
      patternProperties: { "^a": { $ref: "#" } },
    };
    linear((levels) => {
      const value = nested<unknown>({ n: 1 }, (inner) => ({ a: inner, n: 1 }), levels);
      expect(descend(representBySchema(value, schema), (held) => held.a)).toEqual([levels, { n: 1n }]);
    });
  });

  it("does not answer a node inside a loop with what it answered where nothing was open", () => {
    // `b` enters each place at the root node, and `items` at `p`, where the root's other parts
    // are reached in another order.
    const schema = {
      type: "integer",
      oneOf: [{ $ref: "#/$defs/p" }],
      $defs: {
        p: { allOf: [{ $ref: "#" }], anyOf: [{ $ref: "#/$defs/s" }], oneOf: [{ type: "integer", format: "uint64" }] },
        s: { patternProperties: { b$: { $ref: "#" } }, items: { $ref: "#/$defs/p" } },
      },
    };
    expect(representBySchema({ ab: { b: { b: 3 } }, b: [[3]] }, schema)).toEqual({ ab: { b: { b: celUint(3n) } }, b: [[3n]] });
  });

  it("applies two schemas of one member in work linear in its depth", () => {
    const schema = { type: ["object", "integer"], properties: { a: { $ref: "#" } }, patternProperties: { "^a": { $ref: "#" } } };
    linear((levels) => {
      const value = nested<unknown>(5, (inner) => ({ a: inner }), levels);
      expect(descend(representBySchema(value, schema), (held) => held.a)).toEqual([levels, 5n]);
    });
  });
});

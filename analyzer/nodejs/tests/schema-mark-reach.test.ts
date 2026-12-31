import { mergeTypeSchemas } from "@telorun/sdk";
import { describe, expect, it } from "vitest";
import { sensitivePaths } from "../src/invocation-contract.js";
import { spanAttributePaths } from "../src/span-attribute.js";

/**
 * A recursive union of `width` node kinds, each holding a list of any node and
 * a few fields shaped by one shared named shape — the shape a UI node tree has,
 * where a walk guarded only along its own path visits each shape once per path.
 */
function nodeTree(width: number, marks: { sensitive?: boolean; span?: boolean } = {}) {
  const shapes: Record<string, Record<string, any>> = {
    "telo:Acme/Field": {
      type: "object",
      properties: {
        label: { type: "string" },
        secret: marks.sensitive ? { type: "string", "x-telo-sensitive": true } : { type: "string" },
      },
    },
    "telo:Acme/Node": { anyOf: [] as Record<string, any>[] },
  };
  for (let i = 0; i < width; i++) {
    shapes["telo:Acme/Node"]!.anyOf.push({ $ref: `telo:Acme/Kind${i}` });
    shapes[`telo:Acme/Kind${i}`] = {
      type: "object",
      properties: {
        type: { const: `kind${i}` },
        field: { $ref: "telo:Acme/Field" },
        children: { type: "array", items: { $ref: "telo:Acme/Node" } },
      },
    };
  }
  const schema: Record<string, any> = {
    type: "object",
    properties: {
      id: marks.span ? { type: "string", "x-telo-span-attribute": "acme.id" } : { type: "string" },
      node: { $ref: "telo:Acme/Node" },
    },
  };
  let lookups = 0;
  const resolveRef = (ref: string) => {
    lookups++;
    return shapes[ref];
  };
  return { schema, resolveRef, lookups: () => lookups };
}

describe("the contract walks over a recursive union", () => {
  it("stay linear in the schema graph when no subtree holds a mark", () => {
    const tree = nodeTree(12);
    expect(sensitivePaths(tree.schema, tree.resolveRef)).toEqual([]);
    expect(spanAttributePaths(tree.schema, tree.resolveRef).attributes).toEqual([]);
    // Without pruning each walk resolved Kind<i> once per path through the union,
    // which grows factorially with the width.
    expect(tree.lookups()).toBeLessThan(200);
  });

  it("still find a mark every node kind reaches through a shared shape", () => {
    const tree = nodeTree(2, { sensitive: true, span: true });
    // Each node kind reaches the shared shape at one path; the walk stops where the
    // union closes on itself.
    expect(sensitivePaths(tree.schema, tree.resolveRef)).toEqual([["node", "field", "secret"]]);
    expect(spanAttributePaths(tree.schema, tree.resolveRef).attributes).toEqual([
      { path: ["id"], name: "acme.id" },
    ]);
  });
});

describe("a $ref and the keywords beside it hold together", () => {
  const SECRET = { type: "string", "x-telo-sensitive": true };
  const BASE = { type: "object", properties: { apiKey: SECRET } };

  it.each<[string, Record<string, any>, string[][]]>([
    [
      "a local pointer beside a named shape, read in the document it is written in",
      { $ref: "telo:Acme/Base", properties: { key: { $ref: "#/$defs/Key" } }, $defs: { Key: SECRET } },
      [["apiKey"], ["key"]],
    ],
    ["the shape's own field, beside properties", { $ref: "telo:Acme/Base", properties: { note: { type: "string" } } }, [["apiKey"]]],
    [
      "the shape again, beneath a property beside it",
      { $ref: "telo:Acme/Base", properties: { parent: { $ref: "telo:Acme/Base" } } },
      [["apiKey"], ["parent", "apiKey"]],
    ],
    [
      "a sensitive mark the nearer keyword denies",
      { properties: { key: { $ref: "#/$defs/Key", "x-telo-sensitive": false } }, $defs: { Key: SECRET } },
      [["key"]],
    ],
  ])("reads %s", (_, contract, expected) => {
    expect(sensitivePaths(contract, () => BASE)).toEqual(expected);
  });

  it("reads an attribute whole beneath a node its shape is open at", () => {
    const contract = {
      $defs: { Text: { type: "string" } },
      properties: { a: { $ref: "#/$defs/Text", anyOf: [{ properties: { b: { $ref: "#/$defs/Text", "x-telo-span-attribute": "acme.id" } } }] } },
    };
    const { attributes, problems } = spanAttributePaths(contract);
    expect({ attributes, problems }).toEqual({ attributes: [{ path: ["a", "b"], name: "acme.id" }], problems: [] });
  });

  it("reports a mark reached through an item at the property writing the reference", () => {
    const list = (ref: string) => ({ $ref: ref, title: "beside" });
    const contract = {
      $defs: { Tags: { type: "array", items: { type: "string", "x-telo-span-attribute": "acme.tag" } }, Alias: { $ref: "#/$defs/Tags" } },
      properties: { first: list("#/$defs/Alias"), second: list("#/$defs/Alias") },
    };
    const { first, second } = contract.properties;
    expect(spanAttributePaths(contract).problems.map(({ node, path }) => [node, path])).toEqual([
      [first, ["first"]],
      [second, ["second"]],
    ]);
  });

  it("lists what one way to a node was cut short of, on another way to it", () => {
    // `part` leads back to `Whole`, whose member `part` is: open where the first way enters there.
    const part = { allOf: [{ allOf: [{ $ref: "#/$defs/Whole" }] }], properties: { key: SECRET } };
    const contract = {
      $defs: { Whole: { properties: { part } } },
      anyOf: [{ $ref: "#/$defs/Whole/properties/part" }, { $ref: "#/$defs/Whole/properties/part/allOf/0" }],
    };
    expect(sensitivePaths(contract)).toEqual([["key"], ["part", "key"]]);
  });
});

describe("an object a shape shares with one extending it is read in each document", () => {
  type Schema = Record<string, any>;
  const SECRET = { type: "string", "x-telo-sensitive": true };
  const ID = { type: "string", "x-telo-span-attribute": "acme.id" };
  const holding = (leaf: Schema): Schema => ({
    type: "object",
    properties: { a: { type: "object", properties: { t: { $ref: "#/$defs/T" } } } },
    $defs: { T: leaf },
  });
  /** `base` and a shape extending it, whose `$defs` take the place of the base's. */
  const read = (base: Schema, $defs: Schema, other?: (extending: Schema) => Schema) => {
    const extending: Schema = mergeTypeSchemas([base, { type: "object", $defs }]);
    const lookup = (id: string) => (id === "telo:Acme/Base" ? base : other?.(extending));
    return {
      sensitive: sensitivePaths(extending, lookup).map((path) => path.join(".")),
      attributes: spanAttributePaths(extending, lookup).attributes.map(({ path }) => path.join(".")),
    };
  };

  it("follows a chain meeting one object in a second document", () => {
    const keyed = (leaf: Schema): Schema => ({ type: "object", properties: { key: { $ref: "#/$defs/Key" } }, $defs: { Key: leaf } });
    const again = { Key: { $ref: "telo:Acme/Base#/properties/key" } };
    expect(read(keyed(SECRET), again)).toEqual({ sensitive: ["key"], attributes: [] });
    expect(read(keyed(ID), again)).toEqual({ sensitive: [], attributes: ["key"] });
  });

  it("descends into an object open in another document", () => {
    const wrapping = { T: { type: "object", properties: { inner: { $ref: "telo:Acme/Base#/properties/a" } } } };
    expect(read(holding(SECRET), wrapping)).toEqual({ sensitive: ["a.t.inner.t"], attributes: [] });
    expect(read(holding(ID), wrapping)).toEqual({ sensitive: [], attributes: ["a.t.inner.t"] });
  });

  it("follows a reference to the very object writing it, read in another document", () => {
    const own = (leaf: Schema): Schema => ({ $ref: "telo:Acme/Own", anyOf: [{ $ref: "#/$defs/Leaf" }], $defs: { Leaf: { properties: { key: leaf } } } });
    for (const [leaf, sensitive, attributes] of [
      [SECRET, ["held.key"], []],
      [ID, [], ["held.key"]],
    ] as const) {
      // Read in the holder's document the pointer names nothing, and in its own it does.
      const shape = own(leaf);
      const holder = { properties: { held: shape } };
      expect(sensitivePaths(holder, () => shape).map((path) => path.join("."))).toEqual(sensitive);
      expect(spanAttributePaths(holder, () => shape).attributes.map(({ path }) => path.join("."))).toEqual(attributes);
    }
  });

  it("ends at a cycle through two documents", () => {
    const to = (shape: string, mark: Schema): Schema => ({
      type: "object",
      properties: { inner: { $ref: `telo:Acme/${shape}#/properties/a` }, ...mark },
    });
    expect(read(holding(to("Extending", { own: SECRET })), { T: to("Base", { key: SECRET }) }, (extending) => extending)).toEqual({
      sensitive: ["a.t.inner.t.own", "a.t.key"],
      attributes: [],
    });
  });
});

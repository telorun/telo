import { describe, expect, it } from "vitest";
import { selfContainedSchema } from "../src/self-contained-schema.js";

// A registered schema handed to a reader holding no registry: every named
// shape it reaches is held under its own `$defs`, each reference made local.

type Schema = Record<string, any>;

const shapes: Record<string, Schema> = {
  "telo:Acme/Money": {
    $id: "telo:Acme/Money",
    type: "object",
    properties: { amount: { type: "number" }, unit: { $ref: "#/$defs/Unit" }, note: { $ref: "#/$defs/telo:Text" } },
    $defs: { Unit: { enum: ["eur", "usd"] }, "telo:Text": { type: "string" } },
  },
  "telo:Acme/Tree": {
    type: "object",
    properties: { children: { type: "array", items: { $ref: "telo:Acme/Tree" } } },
  },
};
const lookup = (id: string) => shapes[id];

describe("a schema made self-contained", () => {
  it("holds each shape it reaches under its own $defs, the shape's own pointers kept pointing inside it", () => {
    const { schema, unresolved } = selfContainedSchema(
      { type: "object", properties: { price: { $ref: "telo:Acme/Money" }, amount: { $ref: "telo:Acme/Money#/properties/amount" } } },
      lookup,
    );
    expect(unresolved).toEqual([]);
    expect(schema).toEqual({
      type: "object",
      properties: {
        price: { $ref: "#/$defs/telo-linked:Acme.Money" },
        amount: { $ref: "#/$defs/telo-linked:Acme.Money/properties/amount" },
      },
      $defs: {
        "telo:Text": { type: "string" },
        "telo-linked:Acme.Money": {
          type: "object",
          properties: {
            amount: { type: "number" },
            unit: { $ref: "#/$defs/telo-linked:Acme.Money/$defs/Unit" },
            note: { $ref: "#/$defs/telo:Text" },
          },
          $defs: { Unit: { enum: ["eur", "usd"] } },
        },
      },
    });
  });

  it("holds a recursive shape once, reaching itself by pointer", () => {
    const { schema } = selfContainedSchema({ $ref: "telo:Acme/Tree" }, lookup);
    expect(schema).toEqual({
      $ref: "#/$defs/telo-linked:Acme.Tree",
      $defs: {
        "telo-linked:Acme.Tree": {
          type: "object",
          properties: { children: { type: "array", items: { $ref: "#/$defs/telo-linked:Acme.Tree" } } },
        },
      },
    });
  });

  it("names each shape no lookup answers, leaving its reference as written", () => {
    const written = { type: "object", properties: { gone: { $ref: "telo:Acme/Gone" } } };
    expect(selfContainedSchema(written, lookup)).toEqual({ schema: written, unresolved: ["telo:Acme/Gone"] });
  });
});

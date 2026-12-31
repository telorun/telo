import { describe, expect, it } from "vitest";
import { ResourceContextImpl } from "../src/resource-context.js";
import { readTextEncoded } from "../src/text-encoded-values.js";

/** `ctx.readPlainEncoded` with `validated: false`: the value judged by the runtime's
 *  one validator, its defaults filled, text read into its declared types when it
 *  arrived as text, and a refusal named in the issue vocabulary. */
function context(): ResourceContextImpl {
  return new ResourceContextImpl(
    { getAnalysisRegistry: () => ({ schemaForId: () => undefined, canonicalSchemaIn: (schema: unknown) => schema }) } as never,
    { addRedactedValues: () => {} } as never,
    { name: "route" },
  );
}

function refusal(read: () => unknown): { code?: string; data?: unknown } {
  try {
    read();
  } catch (error) {
    return error as { code?: string; data?: unknown };
  }
  throw new Error("the value was not refused");
}

const query = {
  type: "object",
  properties: {
    limit: { type: "integer", maximum: 100 },
    ratio: { type: "number" },
    done: { type: "boolean" },
    after: { type: ["integer", "null"] },
    tags: { type: "array", items: { type: "integer" } },
    name: { type: "string" },
    page: { type: "integer", default: 1 },
  },
};

describe("ctx.readPlainEncoded", () => {
  it("fills every declared default the value leaves out", () => {
    const schema = {
      type: "object",
      properties: { size: { type: "string", default: "m" }, nested: { type: "object", properties: { n: { type: "integer", default: 3 } }, default: {} } },
    };
    expect(context().readPlainEncoded({}, schema, { validated: false })).toEqual({ size: "m", nested: { n: 3n } });
  });

  it("reads text into the types its slots declare and a single value at a list slot as a one-item list", () => {
    const bag = Object.assign(Object.create(null), {
      limit: "5",
      ratio: "0.5",
      done: "false",
      after: "",
      tags: "7",
      name: "12",
    });
    expect(context().readPlainEncoded(bag, query, { validated: false, from: "text" })).toEqual({
      limit: 5n,
      ratio: 0.5,
      done: false,
      after: null,
      tags: [7n],
      name: "12",
      page: 1n,
    });
  });

  it("reads text by what a slot references before what it composes beside the reference", () => {
    const schema = { $ref: "#/$defs/count", allOf: [{ type: "array" }], $defs: { count: { type: "number" } } };
    expect(readTextEncoded("5", schema, () => undefined)).toEqual([5]);
  });

  it("refuses text no declared type reads, at its place", () => {
    expect(refusal(() => context().readPlainEncoded({ limit: "abc" }, query, { validated: false, from: "text" }))).toMatchObject({
      code: "ERR_INPUT_INVALID",
      data: { issues: [{ pointer: "/limit", keyword: "type", params: { type: "integer" } }] },
    });
  });

  it("converts nothing in a value that arrived as JSON", () => {
    expect(refusal(() => context().readPlainEncoded({ limit: "5" }, query, { validated: false }))).toMatchObject({
      code: "ERR_INPUT_INVALID",
      data: { issues: [{ pointer: "/limit", keyword: "type", params: { type: "integer" } }] },
    });
  });

  it.each([
    ["a bound", { text: "a", limit: 500 }, { pointer: "/limit", keyword: "maximum", params: { comparison: "<=", limit: 100 } }],
    ["a missing property", {}, { pointer: "/text", keyword: "required", params: { missingProperty: "text" } }],
    ["an undeclared property", { text: "a", nope: 1 }, { pointer: "/nope", keyword: "additionalProperties", params: { additionalProperty: "nope" } }],
    ["an item of a list", { text: "a", items: [{ name: "long" }] }, { pointer: "/items/0/name", keyword: "maxLength", params: { limit: 3 } }],
    ["a keyword outside the vocabulary", { text: "a", either: true }, { pointer: "/either", keyword: "invalid", params: {} }],
  ])("names %s in the issue vocabulary", (_name, value, issue) => {
    const schema = {
      type: "object",
      required: ["text"],
      additionalProperties: false,
      properties: {
        text: { type: "string" },
        limit: { type: "integer", maximum: 100 },
        items: { type: "array", items: { type: "object", properties: { name: { type: "string", maxLength: 3 } } } },
        either: { not: { type: "boolean" } },
      },
    };
    expect(refusal(() => context().readPlainEncoded(value, schema, { validated: false }))).toMatchObject({
      code: "ERR_INPUT_INVALID",
      data: { issues: [issue] },
    });
  });

  it("refuses a source it does not know", () => {
    expect(refusal(() => context().readPlainEncoded({}, query, { from: "yaml" as never }))).toMatchObject({ code: "ERR_INVALID_VALUE" });
  });
});

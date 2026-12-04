import { DYN, INT, mapOf, recordOf, STRING } from "@telorun/cel";
import { readMessage } from "@telorun/sdk";
import { describe, expect, it } from "vitest";
import { celTypeValueKind, judgeValues, schemaValueKind } from "../src/text-judgement.js";

describe("what a CEL type admits as a message value", () => {
  it("reads the type itself, so a record and a map that print alike are told apart", () => {
    // Both print `map`: a reader of the text could not say which one a value is.
    expect(celTypeValueKind(recordOf(new Map([["a", STRING]])))).toEqual({ kind: "refused", describe: "a record" });
    expect(celTypeValueKind(mapOf(DYN, DYN))).toEqual({ kind: "refused", describe: "a map" });
    expect(celTypeValueKind(STRING)).toEqual({ kind: "string", describe: "a string" });
    expect(celTypeValueKind(INT)).toEqual({ kind: "number", describe: "a int" });
    expect(celTypeValueKind(DYN).kind).toBe("unknown");
  });
});

describe("what a declared schema admits as a message value", () => {
  it.each([
    ["a type list", { type: ["string", "integer"] }, "string"],
    ["an enum", { enum: ["NaN", 1] }, "string"],
    ["a const", { const: 3 }, "number"],
    ["an anyOf", { anyOf: [{ type: "number" }, { enum: ["NaN", "+Inf", "-Inf"] }] }, "string"],
    ["a oneOf", { oneOf: [{ type: "integer" }, { type: "number" }] }, "number"],
    ["an allOf whose declaring parts narrow it", { allOf: [{ type: ["string", "integer"] }, { type: ["integer", "boolean"] }, { description: "x" }] }, "number"],
    ["a type narrowed by its enum", { type: ["string", "boolean"], enum: ["on", "off"] }, "string"],
  ])("fills a placeholder through %s", (_, schema, kind) => {
    expect(schemaValueKind(schema).kind).toBe(kind);
  });

  it.each([
    ["a type list holding null", { type: ["string", "null"] }],
    ["an enum holding a boolean", { enum: ["a", true] }],
    ["an anyOf with an object branch", { anyOf: [{ type: "string" }, { type: "object" }] }],
  ])("refuses %s", (_, schema) => {
    expect(schemaValueKind(schema).kind).toBe("refused");
  });

  it("reads a schema declaring nothing as unknown, a branch admitting anything included", () => {
    expect(schemaValueKind({ description: "x" }).kind).toBe("unknown");
    expect(schemaValueKind({ anyOf: [{ type: "string" }, {}] }).kind).toBe("unknown");
  });

  it("lets only an all-number value select a plural case", () => {
    const read = readMessage({ plural: "n", cases: { one: "one", other: "{$n} many" } });
    if (!read.ok) throw new Error("the message reads");
    const judged = (schema: unknown) => judgeValues(read.message, new Map([["n", schemaValueKind(schema)]])).map((p) => p.code);
    expect(judged({ oneOf: [{ type: "integer" }, { const: 2.5 }] })).toEqual([]);
    expect(judged({ anyOf: [{ type: "number" }, { enum: ["NaN"] }] })).toEqual(["MESSAGE_PLACEHOLDER_VALUE_UNSUPPORTED"]);
  });
});

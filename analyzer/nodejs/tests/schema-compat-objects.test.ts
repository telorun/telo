import { describe, expect, it } from "vitest";
import { checkSchemaCompatibility } from "../src/schema-compat.js";

/** What the comparison reads of an object: the members a closed target names,
 *  and a node holding one `allOf` part beside its `type`. */

const labels = (properties: Record<string, unknown>, required: string[]) => ({
  type: "object",
  additionalProperties: false,
  required,
  properties,
});

describe("checkSchemaCompatibility over objects", () => {
  it("refuses a member the source always carries that a closed target validating the value does not name", () => {
    const source = labels({ route: { type: "string" }, code: { type: "string" } }, ["route", "code"]);
    const closed = labels({ route: { type: "string" } }, ["route"]);
    const validated = { targetRefusesUndeclared: true };
    expect(checkSchemaCompatibility(source, closed, undefined, undefined, validated).issues).toEqual([
      "/code: always present in source but not allowed by target",
    ]);
    expect(checkSchemaCompatibility(source, closed).compatible).toBe(true);
    expect(checkSchemaCompatibility(source, { ...closed, additionalProperties: true }, undefined, undefined, validated).compatible).toBe(true);
  });

  it("reads a node holding one inline allOf part beside its type as that part", () => {
    const source = { type: "object", description: "Labels.", allOf: [labels({ code: { type: "string" } }, ["code"])] };
    const target = { type: "object", allOf: [labels({ code: { type: "integer" } }, ["code"])] };
    expect(checkSchemaCompatibility(source, target).issues).toEqual([
      "/code: type mismatch — source is 'string', target expects 'integer'",
    ]);
    const twoParts = { ...target, allOf: [...target.allOf, { minProperties: 1 }] };
    expect(checkSchemaCompatibility(source, twoParts).compatible).toBe(true);
  });
});

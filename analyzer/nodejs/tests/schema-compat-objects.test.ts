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

  it("holds a member the source always carries to its type where the target validating the value requires none", () => {
    const source = labels({ route: { type: "string" } }, ["route"]);
    const target = labels({ route: { type: "integer" } }, []);
    const validated = { targetRefusesUndeclared: true };
    expect(checkSchemaCompatibility(source, target, undefined, undefined, validated).issues).toEqual([
      "/route: type mismatch — source is 'string', target expects 'integer'",
    ]);
    expect(checkSchemaCompatibility({ ...source, required: [] }, target, undefined, undefined, validated).compatible).toBe(true);
    expect(checkSchemaCompatibility(source, target).compatible).toBe(true);
  });

  describe("against a union, where every value the source admits has to be taken", () => {
    const object = (properties: Record<string, unknown>, required: string[] = []) => ({ type: "object", properties, required });
    const text = { type: "string" };
    const listOf = (items: Record<string, unknown>) => object({ rows: { type: "array", items } });
    const taken = (source: Record<string, any>, ...anyOf: Record<string, unknown>[]) =>
      checkSchemaCompatibility(source, { anyOf }, undefined, undefined, {
        targetFillsDefaults: true,
        targetRefusesUndeclared: true,
        everySourceValue: true,
      }).compatible;
    const needsA = object({ a: text }, ["a"]);
    const needsB = object({ b: text }, ["b"]);
    const bansA = object({ a: false });

    it.each([
      ["one alternative refuses a member's absence and another its presence", object({ a: text }), [needsA, bansA]],
      ["the split is within a member", object({ in: object({ a: text }) }), [object({ in: needsA }), object({ in: bansA })]],
      ["one requires the member holding what the other bans", object({ in: object({ a: text }) }), [object({ in: {} }, ["in"]), object({ in: bansA })]],
      ["the elements of a list of one split it", object({ rows: { type: "array", maxItems: 1, items: object({ a: text }) } }), [listOf(needsA), listOf(bansA)]],
    ])("takes them all where %s", (_case, source, alternatives) => {
      expect(taken(source as Record<string, any>, ...(alternatives as Record<string, unknown>[]))).toBe(true);
    });

    it.each([
      ["leaving out what each requires", object({ a: text, b: text }), [needsA, needsB]],
      ["carrying a member one bans without the one the other requires", object({ a: text, b: text }), [bansA, needsB]],
      ["leaving a member empty where one bans it and the other requires more of it", object({ in: object({ a: text }) }), [object({ in: needsA }), object({ in: false })]],
      ["a list holding an element of each", listOf(object({ a: text })), [listOf(needsA), listOf(bansA)]],
    ])("refuses %s, one value no alternative takes", (_case, source, alternatives) => {
      expect(taken(source as Record<string, any>, ...(alternatives as Record<string, unknown>[]))).toBe(false);
    });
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

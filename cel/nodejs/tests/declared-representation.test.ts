/** The exact-only conversion by schema and the plain JSON form of a result, over their vectors. */
import { describe, expect, it } from "vitest";
import {
  celMapFromEntries,
  celResultToPlainJson,
  celUint,
  parseDuration,
  parseTimestamp,
  representBySchema,
} from "../src/index.js";
import vectors from "./__fixtures__/declared-representation.json" with { type: "json" };

type Expected = { int: string } | { double: number } | { map: Record<string, Expected> } | { list: Array<Expected | string> } | string;

function decode(expected: Expected | string): unknown {
  if (typeof expected === "string") return expected;
  if ("int" in expected) return BigInt(expected.int);
  if ("double" in expected) return expected.double;
  if ("map" in expected) return Object.fromEntries(Object.entries(expected.map).map(([key, item]) => [key, decode(item)]));
  return expected.list.map(decode);
}

describe("representBySchema", () => {
  for (const row of vectors.representation) {
    it(row.name, () => {
      expect(representBySchema(row.value, row.schema)).toEqual(decode(row.expect as Expected));
    });
  }

  it("makes a safe whole number at a uint64 node an unsigned integer, and leaves a negative one an int", () => {
    const schema = { type: "object", properties: { u: { type: "integer", format: "uint64" } } };
    expect(representBySchema({ u: 7 }, schema)).toEqual({ u: celUint(7n) });
    expect(representBySchema({ u: -1 }, schema)).toEqual({ u: -1n });
  });

  it("copies only what changed", () => {
    const value = { a: "x" };
    expect(representBySchema(value, { type: "object", properties: { a: { type: "string" } } })).toBe(value);
  });
});

describe("celResultToPlainJson", () => {
  const build = (value: any): unknown => {
    if (value !== null && typeof value === "object" && !Array.isArray(value)) {
      if ("int" in value) return BigInt(value.int);
      if ("uint" in value) return celUint(BigInt(value.uint));
      if ("timestamp" in value) return parseTimestamp(value.timestamp);
      if ("duration" in value) return parseDuration(value.duration);
      if ("bytes" in value) return new Uint8Array(value.bytes);
      if ("intMap" in value) return celMapFromEntries(value.intMap.flatMap(([key, item]: [number, unknown]) => [BigInt(key), item]));
      if ("double" in value) return Number(value.double);
    }
    return value;
  };
  for (const row of vectors.plain) {
    it(row.name, () => {
      expect(celResultToPlainJson(build(row.value))).toEqual(row.expect);
    });
  }

  it("refuses a host value rather than writing it", () => {
    expect(() => celResultToPlainJson(new Date())).toThrow(/host value/);
  });
});


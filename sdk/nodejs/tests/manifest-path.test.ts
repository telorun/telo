/** The manifest path grammar against its normative vectors (`sdk/manifest-path/vectors/`). */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { concretePathOf, fieldPathOf, parseConcretePath, parseFieldPath, type ConcretePathKey, type FieldPathSegment } from "../src/index.js";

const VECTORS = new URL("../../manifest-path/vectors/", import.meta.url);
const read = <T>(file: string): T[] => JSON.parse(readFileSync(new URL(file, VECTORS), "utf8"));

describe("concrete path writer", () => {
  for (const row of read<{ name: string; keys: ConcretePathKey[]; path: string }>("write.json")) {
    it(row.name, () => {
      expect(concretePathOf(row.keys)).toBe(row.path);
      expect(parseConcretePath(row.path)).toEqual(row.keys);
    });
  }
});

describe("concrete path reader", () => {
  for (const row of read<{ name: string; path: string; keys: ConcretePathKey[] | null }>("parse.json")) {
    it(row.name, () => {
      expect(parseConcretePath(row.path) ?? null).toEqual(row.keys);
    });
  }
});

describe("field path", () => {
  for (const row of read<{ name: string; path: string; segments: FieldPathSegment[] | null }>("field.json")) {
    it(row.name, () => {
      expect(parseFieldPath(row.path) ?? null).toEqual(row.segments);
      if (row.segments) expect(fieldPathOf(row.segments)).toBe(row.path);
    });
  }
});

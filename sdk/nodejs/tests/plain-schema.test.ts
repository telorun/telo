/**
 * The shared plain-schema vectors (`sdk/value-types/plain-schemas/vectors.json`), which
 * `telorun-sdk-core` runs too: every lowering row, and every text row against its entry's
 * codec and its `plainSchema`.
 */
import { readFileSync } from "node:fs";
import { Ajv } from "ajv";
import { describe, expect, it } from "vitest";
import { PLAIN_ENCODINGS } from "../src/plain-encoding.js";
import { plainSchemaOf } from "../src/plain-json.js";
import { schemaPattern } from "../src/schema-pattern.js";
import { VALUE_TYPES } from "../src/value-type.js";

interface Vectors {
  readonly lowering: readonly { readonly id: string; readonly schema: unknown; readonly expect: unknown }[];
  readonly texts: Readonly<
    Record<string, readonly { readonly text: string; readonly decodes: boolean; readonly schemaAccepts: boolean }[]>
  >;
}

const vectors: Vectors = JSON.parse(
  readFileSync(new URL("../../value-types/plain-schemas/vectors.json", import.meta.url), "utf8"),
);

// Pinned, so a deleted row fails the run rather than leaving it self-consistent.
const LOWERING_ROWS = 13;
const TEXT_ROWS = 29;

describe("the plain-schema vectors", () => {
  it("hold the pinned number of rows", () => {
    expect(vectors.lowering.length).toBe(LOWERING_ROWS);
    expect(Object.values(vectors.texts).flat().length).toBe(TEXT_ROWS);
  });

  it.each(vectors.lowering.map((row) => [row.id, row] as const))("lowers %s, idempotently", (_, row) => {
    expect(plainSchemaOf(row.schema)).toEqual(row.expect);
    expect(plainSchemaOf(row.expect)).toEqual(row.expect);
  });

  it("answers an unchanged schema by identity", () => {
    const row = vectors.lowering.find((candidate) => candidate.id === "plain_schema_unchanged")!;
    expect(plainSchemaOf(row.schema)).toBe(row.schema);
  });

  // Strict, with Telo's pattern language: an unknown keyword in a plain schema refuses to compile.
  const ajv = new Ajv({ strict: true, code: { regExp: schemaPattern } });
  for (const [name, rows] of Object.entries(vectors.texts)) {
    it.each(rows.map((row) => [JSON.stringify(row.text), row] as const))(`holds ${name} to %s`, (_, row) => {
      const entry = VALUE_TYPES.get(name)!;
      const accepts = ajv.compile(entry.plainSchema!);
      expect(PLAIN_ENCODINGS[entry.encoding!]!.decode(row.text) !== undefined).toBe(row.decodes);
      expect(accepts(row.text)).toBe(row.schemaAccepts);
      expect(row.decodes && !row.schemaAccepts).toBe(false);
    });
  }
});

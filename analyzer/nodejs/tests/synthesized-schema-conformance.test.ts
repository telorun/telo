import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { SchemaSynthesis, synthesizedSchemaProblems } from "../src/synthesized-schema.js";

/** The schema a value stands for under `x-telo-synthesized-schema`, against the vectors in `analyzer/synthesized-schema-conformance/`. */

interface KindEntry {
  schema?: Record<string, any>;
  extends?: string;
  inputType?: unknown;
  outputType?: unknown;
}

interface Row {
  id: string;
  schema: Record<string, any>;
  documents?: { id: string; schema: Record<string, any> }[];
  kinds?: Record<string, KindEntry>;
  value?: Record<string, any>;
  at?: string[];
  yields?: Record<string, any>;
  refused?: { path: string; message: string }[];
}

const rows = (JSON.parse(readFileSync(new URL("../../synthesized-schema-conformance/vectors.json", import.meta.url), "utf8")) as { rows: Row[] }).rows;

describe.each(rows)("synthesized schema $id", (row) => {
  const shapes = (id: string) => row.documents?.find((d) => d.id === id)?.schema;
  const kindOf = (declaration: Record<string, any>) =>
    typeof declaration.kind === "string" ? row.kinds?.[declaration.kind] : undefined;
  it(row.refused ? "refuses the annotation" : "yields the expected schema", () => {
    if (row.refused) {
      expect(synthesizedSchemaProblems(row.schema, shapes, true)).toEqual(row.refused);
      return;
    }
    for (const entry of [{ schema: row.schema }, ...Object.values(row.kinds ?? {})]) {
      expect(synthesizedSchemaProblems(entry.schema, shapes, true)).toEqual([]);
    }
    const synthesis = new SchemaSynthesis({
      kindSchemaOf: (declaration) => (declaration === row.value ? row.schema : kindOf(declaration)?.schema),
      shapesFor: () => shapes,
      declarationAt: (value) =>
        value && typeof value === "object" && kindOf(value as Record<string, any>) ? (value as Record<string, any>) : undefined,
      typeSchemaOf: (value) => (value && typeof value === "object" ? (value as { schema?: Record<string, any> }).schema : undefined),
      contractOf: (declaration, direction) => {
        if (declaration[direction] !== undefined) return { value: declaration[direction], holder: declaration };
        for (let kind = kindOf(declaration); kind; kind = kind.extends ? row.kinds?.[kind.extends] : undefined) {
          if (kind[direction] !== undefined) return { value: kind[direction], holder: kind as Record<string, any> };
        }
        return undefined;
      },
    });
    expect(synthesis.schemaAt(row.value!, row.at!)).toEqual(row.yields);
  });
});

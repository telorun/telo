import { readFileSync } from "node:fs";
import { join } from "node:path";
import { isCelDuration, opaqueSchemaView, toPlainJson } from "@telorun/sdk";
import { describe, expect, it } from "vitest";
import { schemaDefaults } from "../src/schema-defaults.js";
import { schemaIfJudgement } from "../src/schema-if-judgement.js";
import { SchemaNodeValidator } from "../src/schema-node-validator.js";
import { createAjv } from "../src/schema-validation.js";
import { valueTypeDefaultFiller } from "../src/value-type-defaults.js";
import { ROOT } from "./configuration-corpus.js";

interface Row {
  id: string;
  schema: Record<string, any>;
  documents?: { id: string; schema: Record<string, any> }[];
  value: unknown;
  filled: unknown;
  /** Pointers into `filled` holding nothing: a list position left a hole. */
  holes?: string[];
  /** Pointers into `filled` holding a default decoded as its literal is. */
  decodedAt?: string[];
  /** Pointers into `value` naming nodes not known yet: the reader alone. */
  unknownAt?: string[];
}

const { rows } = JSON.parse(readFileSync(join(ROOT, "analyzer/schema-default-conformance/vectors.json"), "utf8")) as { rows: Row[] };

const segmentsOf = (pointer: string) => pointer.slice(1).split("/").map((s) => s.replace(/~1/g, "/").replace(/~0/g, "~"));

function at(root: unknown, pointer: string): unknown {
  return segmentsOf(pointer).reduce<unknown>((node, key) => (node as Record<string, unknown> | undefined)?.[key], root);
}

function put(root: unknown, pointer: string, value: unknown): void {
  const keys = segmentsOf(pointer);
  let holder = root as Record<string, unknown>;
  for (const key of keys.slice(0, -1)) holder = holder[key] as Record<string, unknown>;
  if (value === undefined) delete holder[keys[keys.length - 1]!];
  else holder[keys[keys.length - 1]!] = value;
}

/** `row.filled` as a filled value reads: its holes made holes. */
function expectedOf(row: Row): unknown {
  const expected = structuredClone(row.filled);
  for (const hole of row.holes ?? []) put(expected, hole, undefined);
  return expected;
}

/** A filled value as the row writes it: each decoded default checked decoded,
 *  then written in its plain encoding. */
function written(row: Row, filled: unknown): unknown {
  if (!row.decodedAt) return filled;
  for (const pointer of row.decodedAt) expect(isCelDuration(at(filled, pointer))).toBe(true);
  return toPlainJson(filled);
}

/** A node not known yet: a leaf to the reader, a stand-in to the `if` judgement. */
const UNKNOWN = Object.freeze({ notKnownYet: true });

describe("schema-default conformance", () => {
  for (const row of rows) {
    it(row.id, () => {
      const shapes = new Map((row.documents ?? []).map((d) => [d.id, d.schema]));
      const external = (id: string) => shapes.get(id);
      const nodes = new SchemaNodeValidator(createAjv("analysis-verbose"), {
        resolveReference: external,
        run: (check, value) => check(opaqueSchemaView(value)),
      });
      const decide = schemaIfJudgement(nodes, { unknown: (v) => v === UNKNOWN });

      if (!row.unknownAt) {
        // The validator: an instance-typed default filled decoded first, as every
        // validator of Telo's runs it, then the filling configuration.
        const ajv = createAjv("filling");
        for (const document of row.documents ?? []) ajv.addSchema(document.schema, document.id);
        const validated = structuredClone(row.value);
        valueTypeDefaultFiller(row.schema, external, decide)?.(validated);
        expect(ajv.compile(row.schema)(validated)).toBe(true);
        expect(written(row, validated)).toEqual(expectedOf(row));
      }

      const value = structuredClone(row.value);
      for (const pointer of row.unknownAt ?? []) put(value, pointer, UNKNOWN);
      const before = structuredClone(value);
      const read = schemaDefaults(row.schema, { external, leaf: (v) => v === UNKNOWN, decide }).fill(value);
      expect(value).toEqual(before);
      for (const pointer of row.unknownAt ?? []) put(read, pointer, at(row.value, pointer));
      expect(written(row, read)).toEqual(expectedOf(row));
    });
  }
});

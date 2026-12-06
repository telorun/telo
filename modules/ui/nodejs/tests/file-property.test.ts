import { CelEnvironment, registerFunctionCatalog } from "@telorun/cel";
import { isMultipartFileMember } from "@telorun/analyzer";
import { plainSchemaOfValue } from "@telorun/sdk";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parseAllDocuments } from "yaml";
import { fileCardinality, isNeverKept } from "../src/file-property.js";

type CardinalityRow = { name: string; property: unknown; cardinality: "one" | "many" | null };
type KeptRow = { name: string; property: unknown; neverKept: boolean };

const read = (name: string) => JSON.parse(readFileSync(new URL(`../../conformance/${name}.json`, import.meta.url), "utf8")).rows;
const cardinalityRows: CardinalityRow[] = read("file-cardinality");
const keptRows: KeptRow[] = read("never-kept");

const docs = parseAllDocuments(readFileSync(new URL("../../telo.yaml", import.meta.url), "utf8"), {
  logLevel: "silent",
  customTags: [{ tag: "!cel", resolve: (text: string) => text }, { tag: "!ref", resolve: (text: string) => text }],
}).map((doc) => doc.toJS());
const bodyOf = (name: string): string => docs.find((doc) => doc.kind === "Telo.Function" && doc.metadata?.name === name)!.body;
const environment = new CelEnvironment();
registerFunctionCatalog(environment, { handlers: { plainSchema: plainSchemaOfValue as never } });
// `neverKept` calls `Self.fileCardinality`: its body is inlined here, the module's own call being resolved by the analyzer.
const neverKept = bodyOf("neverKept").replace("Self.fileCardinality(property)", `(${bodyOf("fileCardinality")})`);

describe("how many files a property holds", () => {
  it.each(cardinalityRows)("$name (the controllers' reading)", (row) => {
    expect(fileCardinality(row.property) ?? null).toBe(row.cardinality);
  });

  it.each(cardinalityRows)("$name (Ui.fileCardinality)", (row) => {
    expect(environment.evaluate(bodyOf("fileCardinality"), { property: row.property })).toBe(row.cardinality);
  });

  it.each(cardinalityRows)("$name (the analyzer's multipart member)", (row) => {
    expect(isMultipartFileMember(row.property)).toBe(row.cardinality !== null);
  });
});

describe("what a record never keeps", () => {
  it.each(keptRows)("$name (the controllers' reading)", (row) => {
    expect(isNeverKept(row.property)).toBe(row.neverKept);
  });

  it.each(keptRows)("$name (Ui.neverKept)", (row) => {
    expect(environment.evaluate(neverKept, { property: row.property })).toBe(row.neverKept);
  });
});

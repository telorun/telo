import type { ResourceManifest } from "@telorun/sdk";
import { describe, expect, it } from "vitest";
import { StaticAnalyzer } from "../src/analyzer.js";
import { observeRelationParity, type RelationParityReport } from "../src/cel-site-judgements.js";
import { DefinitionRegistry } from "../src/definition-registry.js";
import { guardedReaders, UNGUARDED_READER_GROUPS, type RelationReader, type RelationReaderTable } from "../src/relation-sites.js";
import { checkSchemaCompatibility } from "../src/schema-compat.js";
import { declared } from "../src/schema-comparison.js";
import { createAjv } from "../src/schema-validation.js";
import { withSyntheticPositions } from "../src/with-synthetic-positions.js";
import { loadGenerated } from "./configuration-cost-fixtures.js";

/**
 * A relation reader declares its comparisons and validates nothing: every
 * validation entry point refuses while one of its methods runs, the door it is
 * handed answering outside that extent.
 */
describe("the relation reader guard", () => {
  it("exempts no reader", () => {
    expect([...UNGUARDED_READER_GROUPS]).toEqual([]);
  });

  const validating = (validate: () => unknown): RelationReader => ({
    instances: () => [{ anchor: [] }],
    reads: () => ({ places: [] }),
    judge: (_instance, { door }) => {
      door.place([]);
      return declared([], () => {
        validate();
        return [];
      });
    },
  });
  const door = (validate: () => unknown) => ({ place: () => validate() }) as any;
  const judged = (table: RelationReaderTable, group: keyof RelationReaderTable, validate: () => unknown) => {
    const judgement = table[group].judge({ anchor: [] } as any, { door: door(validate) } as any) as any;
    return () => judgement.phrase([], []);
  };

  it("refuses a validation or a schema comparison a reader's phrase asks for, and lets its door answer", () => {
    const registry = new DefinitionRegistry();
    for (const validate of [
      () => createAjv(),
      () => registry.validateResourceConfig({}, { type: "object" }),
      () => checkSchemaCompatibility({ type: "string" }, { type: "string" }),
    ]) {
      const table = guardedReaders({ stepInputs: validating(validate), resourceRules: validating(validate) } as unknown as RelationReaderTable);
      for (const group of ["stepInputs", "resourceRules"] as const) {
        expect(judged(table, group, validate)).toThrow(new RegExp(`internal: the ${group} relation reader asked for`));
      }
    }
  });
});

/**
 * A slot whose value branches both accept a written object: the value-branch
 * plan is judged lazily in written order, so the second branch is never
 * validated once the first accepts.
 */
describe("a reference slot's value branches", () => {
  const app = { kind: "Telo.Application", metadata: { name: "Acme" } };
  const definition = {
    kind: "Telo.Definition",
    metadata: { name: "Table", module: "acme" },
    capability: "Telo.Provider",
    schema: {
      type: "object",
      properties: {
        type: {
          anyOf: [
            { title: "First", type: "object", required: ["size"], properties: { size: { type: "integer" } } },
            { title: "Second", type: "object", required: ["size"] },
            { type: "object", "x-telo-ref": { kind: "acme.Table", use: "schema" } },
          ],
        },
      },
    },
  };
  const table = { kind: "acme.Table", metadata: { name: "messages" }, type: { size: 4 } };

  it("validates no branch after the first that accepts", () => {
    const proto = DefinitionRegistry.prototype as any;
    const original = proto.validateWithRefs;
    const titles: string[] = [];
    proto.validateWithRefs = function (data: unknown, schema: Record<string, any>, ...rest: unknown[]) {
      if (typeof schema?.title === "string") titles.push(schema.title);
      return original.call(this, data, schema, ...rest);
    };
    try {
      const found = new StaticAnalyzer().analyze(
        withSyntheticPositions([app, definition, table] as unknown as ResourceManifest[]),
      );
      expect(found.map((d) => d.code)).toEqual([]);
    } finally {
      proto.validateWithRefs = original;
    }
    expect(titles.length).toBeGreaterThan(0);
    expect(titles.filter((title) => title !== "First")).toEqual([]);
  });
});

/**
 * A projected contract whose modifier default an `if` over the entry decides —
 * the key column not nullable, every other one nullable — and an entry nested
 * past what a condition can be judged on, read by a call site and by the
 * contract's own check, in a plain analysis and with the call behind a choice.
 */
function conditionalDefaults(choices: boolean): string {
  let deep = "1";
  for (let depth = 0; depth < 110; depth++) deep = `{ a: ${deep} }`;
  const call = ["name: call", "invoke: !ref form", "inputs: { id: null, name: null }"];
  return [
    "kind: Telo.Application",
    "metadata: { name: ConditionalDefaults }",
    "variables:",
    "  flag1: { env: FLAG_1, type: boolean, default: false }",
    "targets:",
    "  - !ref stepping",
    "---",
    "kind: Telo.Definition",
    "metadata: { name: Table }",
    "capability: Telo.Provider",
    "controllers:",
    "  - pkg:npm/none@0.0.0",
    "x-telo-schema-projection: { entries: /columns, key: type, nullable: nullable }",
    "schema:",
    "  type: object",
    "  properties:",
    "    columns:",
    "      type: object",
    "      additionalProperties:",
    "        type: object",
    "        allOf:",
    "          - if: { required: [key], properties: { key: { const: true } } }",
    "            then: { properties: { nullable: { default: false } } }",
    "            else: { properties: { nullable: { default: true } } }",
    "        properties:",
    "          type: { type: string, x-telo-schema-map: { int: { type: integer }, text: { type: string } } }",
    "          key: { type: boolean }",
    "          nullable: { type: boolean }",
    "          extra: {}",
    "---",
    "kind: Telo.Definition",
    "metadata: { name: Form }",
    "capability: Telo.Invocable",
    "controllers:",
    "  - pkg:npm/none@0.0.0",
    "inputType: { type: object, x-telo-schema-projection-from: /table }",
    "schema:",
    "  type: object",
    "  properties:",
    "    table: { x-telo-ref: { kind: Self.Table, use: dependency } }",
    "---",
    "kind: Self.Table",
    "metadata: { name: users }",
    "columns:",
    "  id: { type: int, key: true }",
    "  name: { type: text }",
    "---",
    "kind: Self.Table",
    "metadata: { name: nested }",
    "columns:",
    `  deep: { type: text, extra: ${deep} }`,
    "---",
    "kind: Self.Form",
    "metadata: { name: form }",
    "table: !ref users",
    "---",
    "kind: Self.Form",
    "metadata: { name: unjudged }",
    "table: !ref nested",
    "---",
    "kind: Telo.Sequence",
    "metadata: { name: stepping }",
    "steps:",
    ...(choices
      ? ["  - !if", '    if: !cel "variables.flag1"', "    then:", ...call.map((line) => `      ${line}`)]
      : call.map((line, i) => `${i === 0 ? "  - " : "    "}${line}`)),
    "",
  ].join("\n");
}

describe("a projected contract's conditional modifier default", () => {
  const found = async (name: string, choices: boolean) => {
    const loaded = await loadGenerated(name, conditionalDefaults(choices));
    const reports: RelationParityReport[] = [];
    const stop = observeRelationParity((report) => reports.push(report));
    try {
      const diagnostics = new StaticAnalyzer()
        .analyze(loaded.manifests, { moduleDocuments: loaded.moduleDocuments })
        .filter((d) => d.code === "CONTRACT_INPUTS_MISMATCH" || d.code === "SCHEMA_NESTING_EXCEEDED")
        .map((d) => `${d.code} ${(d.data as { path?: string }).path ?? ""}: ${d.message.replace(/ \(when [^)]*\)$/, "")}`.replace(/\.then(?=\.|$)/g, ""));
      return { diagnostics: [...new Set(diagnostics)].sort(), reports };
    } finally {
      stop();
    }
  };

  it("is decided per entry, through both drivers alike", async () => {
    const plain = await found("conditional-defaults-plain.yaml", false);
    const keyed = await found("conditional-defaults-choices.yaml", true);
    expect(keyed.reports.flatMap((r) => [...r.census, ...r.regions, ...r.carves, ...r.observed, ...r.byName])).toEqual([]);
    const by: Record<string, number> = {};
    for (const r of keyed.reports) for (const [g, n] of Object.entries(r.anchorsByGroup)) by[g] = (by[g] ?? 0) + n;
    expect(by.stepInputs).toBeGreaterThan(0);
    expect(keyed.diagnostics).toEqual(plain.diagnostics);
    // The key column takes the `then` default and refuses null; `name` takes
    // `else`; the nested entry's condition cannot be judged.
    expect(plain.diagnostics).toEqual([
      "CONTRACT_INPUTS_MISMATCH steps[0].inputs.id: Telo.Sequence/stepping: inputs at 'steps[0].inputs.id' do not satisfy form's declared inputType: /id must be integer",
      "SCHEMA_NESTING_EXCEEDED : Self.Table (ConditionalDefaults.Table)/nested: the resource cannot be validated — it is nested deeper than the 100 levels a validation follows: nest it less deeply.",
      "SCHEMA_NESTING_EXCEEDED table: Self.Form: the entry 'deep' at '/table', against the conditional deciding its 'nullable' default, cannot be validated — it is nested deeper than the 100 levels a validation follows: nest it less deeply.",
    ]);
  }, 120_000);
});

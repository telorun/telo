import { describe, expect, it } from "vitest";
import { resolvedReference } from "../src/resolved-reference.js";
import type { ProjectionScope } from "../src/schema-projection.js";
import { synthesisOf } from "../src/value-schema-slot.js";

/** A `from` pointer crossing a reference and ending at `inputType` /
 *  `outputType` reads the contract the named resource resolves to. */

const SAMPLE = {
  type: "object",
  properties: { time: { type: "string" }, value: { type: "number" } },
  required: ["time", "value"],
  additionalProperties: false,
};
const WITHOUT_TIME = {
  type: "object",
  properties: { value: { type: "number" } },
  required: ["value"],
  additionalProperties: false,
};
const shape = { kind: "Telo.JsonSchema", schema: SAMPLE };

const derived = (direction: string) => ({
  kind: "Telo.Definition",
  metadata: { name: "Derived", module: "Acme" },
  capability: "Telo.Type",
  schema: {
    type: "object",
    properties: { source: { "x-telo-ref": { kind: "Telo.Invocable", use: "schema" } } },
    "x-telo-synthesized-schema": { omit: { from: `0/source/${direction}` }, names: ["time"] },
  },
});

function synthesized(direction: string, definitions: Record<string, any>[], source: Record<string, any>) {
  const byKind = new Map(definitions.map((d) => [`Acme.${d.metadata.name}`, d]));
  byKind.set("Acme.Derived", derived(direction));
  const declarations = new Map([[source.metadata.name, source]]);
  const scope: ProjectionScope = {
    resolveDefinition: (kind) => byKind.get(kind),
    resolveManifest: (value) => {
      const name = (value as { name?: unknown } | undefined)?.name;
      const manifest = typeof name === "string" ? declarations.get(name) : undefined;
      return manifest ? { manifest } : undefined;
    },
    referenceSlots: (declaration) => (declaration.kind === "Acme.Derived" ? ["source"] : []),
  };
  const declaration = { kind: "Acme.Derived", metadata: { name: "d" }, source: resolvedReference(source.kind, source.metadata.name) };
  return synthesisOf({ scope, typeSchemaOf: (value) => (value as { schema?: Record<string, any> }).schema }).schemaAt(declaration, []);
}

const operation = (fields: Record<string, unknown> = {}) => ({
  kind: "Telo.Definition",
  metadata: { name: "Op", module: "Acme" },
  capability: "Telo.Invocable",
  ...fields,
});

describe("a contract-reading `from`", () => {
  it("reads the instance's own contract", () => {
    const source = { kind: "Acme.Op", metadata: { name: "op" }, inputType: shape };
    expect(synthesized("inputType", [operation()], source)).toEqual(WITHOUT_TIME);
  });

  it("reads the kind's contract where the instance declares none", () => {
    const source = { kind: "Acme.Op", metadata: { name: "op" } };
    expect(synthesized("inputType", [operation({ inputType: shape })], source)).toEqual(WITHOUT_TIME);
  });

  it("reads the nearest contract along `extends`", () => {
    const child = { kind: "Telo.Definition", metadata: { name: "Child", module: "Acme" }, extends: "Acme.Op" };
    const source = { kind: "Acme.Child", metadata: { name: "op" } };
    expect(synthesized("outputType", [operation({ outputType: shape }), child], source)).toEqual(WITHOUT_TIME);
  });
});

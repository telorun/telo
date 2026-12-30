import { CelEnvironment, registerFunctionCatalog, type NamespaceDispatch } from "@telorun/cel";
import { plainSchemaOfValue } from "@telorun/sdk";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parseAllDocuments } from "yaml";
import { closeSchema, type JsonSchema } from "../src/model-schema.js";
import { variantRefusal } from "../src/record-fit.js";

type Row = { name: string; property: JsonSchema | boolean; model: JsonSchema; refusal: "noObject" | "noShape" | null };

const rows: Row[] = JSON.parse(readFileSync(new URL("../../conformance/variant-refusals.json", import.meta.url), "utf8")).rows;
const functions = new Map(
  parseAllDocuments(readFileSync(new URL("../../telo.yaml", import.meta.url), "utf8"), {
    logLevel: "silent",
    customTags: [{ tag: "!cel", resolve: (text: string) => text }, { tag: "!ref", resolve: (text: string) => text }],
  })
    .map((doc) => doc.toJS() as { kind: string; metadata?: { name?: string }; params?: { name: string }[]; body?: string })
    .filter((doc) => doc.kind === "Telo.Function")
    .map((doc) => [doc.metadata!.name!, doc] as const),
);
// The catalog's `plainSchema` is the host's: the SDK's plain form, as the analyzer binds it.
const environment = new CelEnvironment();
registerFunctionCatalog(environment, { handlers: { plainSchema: plainSchemaOfValue as never } });
environment.registerNamespace("Self", [], { open: true });
const self: NamespaceDispatch = (namespace, name) => (args) => call(name, args);

function call(name: string, args: readonly unknown[]): never {
  const { params, body } = functions.get(name)!;
  return environment.evaluate(body!, Object.fromEntries(params!.map((param, index) => [param.name, args[index]])) as never, { namespaceFunction: self }) as never;
}

// A row's schemas hold no reference, so closing them asks the context for nothing.
const closed = (schema: JsonSchema): JsonSchema => closeSchema(schema, schema, {} as never);

describe("which variant a union field's property refuses", () => {
  it.each(rows)("$name (the controller)", ({ property, model, refusal }) => {
    expect(variantRefusal(typeof property === "boolean" ? property : closed(property), closed(model), "type") ?? null).toBe(refusal);
  });

  it.each(rows)("$name (the rule)", ({ property, model, refusal }) => {
    expect(call("variantRefusal", [property, model, "type"])).toBe(refusal);
  });
});

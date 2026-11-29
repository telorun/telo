import type { ResourceContext } from "@telorun/sdk";
import { describe, expect, it } from "vitest";
import { filterFields } from "../src/filters-controller.js";
import { fragmentSchema, itemsOf, mergedSchema, modelSchema, modelShape, schemaAt } from "../src/model-schema.js";

const shapes: Record<string, object> = {
  "telo:App/Report": { type: "object", properties: { totals: { $ref: "telo:App/Totals" }, title: { type: "string" } } },
  "telo:App/Totals": { type: "object", properties: { count: { type: "integer" }, next: { $ref: "telo:App/Totals" } } },
  "telo:App/Node": {
    type: "object",
    properties: { name: { type: "string" }, parent: { $ref: "telo:App/Node" }, children: { type: "array", items: { $ref: "telo:App/Node" } } },
  },
};
const ctx = { lookupSchema: (name: string) => shapes[name] } as unknown as ResourceContext;
const reader = { ctx, owner: "test" };
const model = modelSchema({ name: "Node", $ref: "telo:App/Node" }, ctx, "t");

/** Every local reference of `schema` that names nothing inside `schema` itself. */
function dangling(schema: any): string[] {
  const missing: string[] = [];
  const visit = (node: any) => {
    if (Array.isArray(node)) return node.forEach(visit);
    if (node === null || typeof node !== "object") return;
    for (const [key, value] of Object.entries(node)) {
      if (key === "$ref" && typeof value === "string" && value.startsWith("#")) {
        const name = value.startsWith("#/$defs/") ? value.slice(8) : undefined;
        if (!(name !== undefined && schema.$defs && name in schema.$defs)) missing.push(value);
      } else visit(value);
    }
  };
  visit(schema);
  return missing;
}

describe("a schema taken out of a closed model", () => {
  it("is left as it is where it leads nowhere", () => {
    expect(fragmentSchema(model.properties.name, model)).toBe(model.properties.name);
  });

  it("carries the entries it reaches, so a recursive shape's references resolve inside it", () => {
    expect(model.properties.parent).toEqual({ $ref: "#" });
    const report = modelSchema({ name: "Report", $ref: "telo:App/Report" }, ctx, "t");
    expect(report.properties.totals).toEqual({ $ref: "#/$defs/S0" });
    for (const [root, property] of [[model, "parent"], [model, "children"], [report, "totals"]] as const) {
      const taken = root.properties[property];
      expect(dangling(taken)).not.toEqual([]);
      expect(dangling(fragmentSchema(taken, root))).toEqual([]);
    }
  });

  it("is delivered self-contained by a filter field, a merged row shape and a path into the model", () => {
    const accepted = { filters: [{ property: "parent", operator: "eq" as const }], sort: [], facets: [] };
    const [field] = filterFields(model, accepted, undefined, "t");
    expect(dangling(field.schema)).toEqual([]);
    const report = modelSchema({ name: "Report", $ref: "telo:App/Report" }, ctx, "t");
    const [nested] = filterFields(report, { filters: [{ property: "totals", operator: "eq" as const }], sort: [], facets: [] }, undefined, "t");
    expect(dangling(nested.schema)).toEqual([]);
    const target = schemaAt(modelShape(model, reader, "model"), ["children"], reader, "model");
    expect(dangling(mergedSchema(target, reader))).toEqual([]);
    const row = itemsOf(target!, reader, "model.children");
    expect(dangling(mergedSchema(row, reader))).toEqual([]);
  });
});

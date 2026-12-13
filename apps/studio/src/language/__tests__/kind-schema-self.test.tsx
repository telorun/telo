import { cleanup, render, screen } from "@testing-library/react";
import { afterAll, describe, expect, it } from "vitest";
import { collectRefTargets, refKindNames } from "../../components/resource-schema-form/ref-candidates";
import { ReferenceSelectField } from "../../components/resource-schema-form/reference-select-field";
import type { JsonSchemaProperty } from "../../components/resource-schema-form/types";
import { engineModel } from "../../components/views/topology/module-graph-view/__tests__/todo-starter";
import { structuredModelOf } from "../structured-model";

afterAll(cleanup);

/** Every reference slot of `schema` whose kind is named `kind`. */
function slotsOf(node: unknown, kind: RegExp, found: JsonSchemaProperty[] = []): JsonSchemaProperty[] {
  if (Array.isArray(node)) node.forEach((item) => slotsOf(item, kind, found));
  else if (node && typeof node === "object") {
    const record = node as Record<string, unknown>;
    if (JSON.stringify(record["x-telo-ref"] ?? "").match(kind)) found.push(record as JsonSchemaProperty);
    Object.values(record).forEach((value) => slotsOf(value, kind, found));
  }
  return found;
}

describe("the todo starter's Navbar", () => {
  it("names its icon slot's kind as the starter reaches it, never as the Ui library's own `Self`", async () => {
    const { model, kindSchemas } = await engineModel();
    const schema = kindSchemas.schema("Ui.Navbar")!;
    expect(slotsOf(schema, /Self\./)).toEqual([]);
    const [icon] = slotsOf(schema, /Icon/);
    expect(collectRefTargets(icon as Record<string, unknown>)).toEqual(["Ui.Icon"]);

    const registry = structuredModelOf(model, new Map());
    expect(refKindNames(["Ui.Icon"], registry)).not.toContain("Self.Icon");
    render(
      <ReferenceSelectField
        prop={icon}
        value={undefined}
        onValueChange={() => {}}
        onBlur={() => {}}
        resolvedResources={[]}
        registry={{ ...registry, userFacingKindsForRef: () => [] }}
      />,
    );
    expect(screen.getByText("No Ui.Icon to link here. Import a module that provides one.")).toBeTruthy();
  }, 60000);
});

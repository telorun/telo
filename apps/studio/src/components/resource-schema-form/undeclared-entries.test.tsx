import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { ResourceSchemaForm } from ".";

afterEach(cleanup);

const metadataSchema = {
  type: "object",
  properties: { name: { type: "string" }, version: { type: "string" } },
  additionalProperties: true,
};

describe("a form over an object that accepts more keys than it declares", () => {
  it("shows a written key the schema does not declare", () => {
    render(
      <ResourceSchemaForm
        schema={metadataSchema}
        values={{ name: "app", title: "Hello World" }}
        onChange={() => undefined}
      />,
    );
    expect(screen.getByDisplayValue("title")).toBeDefined();
    expect(screen.getByDisplayValue("Hello World")).toBeDefined();
  });

  it("draws nothing extra when every written key is declared", () => {
    render(
      <ResourceSchemaForm schema={metadataSchema} values={{ name: "app" }} onChange={() => undefined} />,
    );
    expect(screen.queryByText("Other entries")).toBeNull();
  });
});

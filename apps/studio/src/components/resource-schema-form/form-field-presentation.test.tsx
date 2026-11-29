import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { ResourceSchemaForm } from "./index";

afterEach(cleanup);

function renderForm(schema: Record<string, unknown>, values: Record<string, unknown> = {}) {
  return render(<ResourceSchemaForm schema={schema} values={values} onChange={() => undefined} />);
}

describe("every control is named", () => {
  it("by its field's label, or by what it is a part of", () => {
    renderForm(
      {
        type: "object",
        properties: {
          host: { title: "Host", type: "string" },
          port: { title: "Port", type: "integer" },
          mode: { title: "Mode", type: "string", enum: ["a", "b"] },
          hosts: { title: "Hosts", type: "array", items: { type: "string" } },
          headers: { title: "Headers", type: "object", additionalProperties: { type: "string" } },
          schema: { title: "Schema", type: "object" },
        },
      },
      { hosts: ["x"], headers: { A: "1" }, schema: { type: "object", properties: { a: { type: "string" } } } },
    );
    expect(screen.getByRole("textbox", { name: /^Host\s*\(string\)/ })).toBeInTheDocument();
    expect(screen.getByRole("spinbutton", { name: /^Port/ })).toBeInTheDocument();
    expect(screen.getByRole("combobox", { name: /^Mode/ })).toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: "Hosts item 1" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Remove item 1" })).toBeInTheDocument();
    expect(screen.getByRole("group", { name: /^Schema/ })).toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: "Property name" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Remove property" })).toBeInTheDocument();
    expect(screen.getByRole("combobox", { name: "Property type" })).toBeInTheDocument();
  });

  it("inside a map, an entry's key and value are named by the map and the key", async () => {
    renderForm(
      { type: "object", properties: { headers: { title: "Headers", type: "object", additionalProperties: { type: "string" } } } },
      { headers: { A: "1" } },
    );
    screen.getByRole("button", { name: /Headers/ }).click();
    expect(await screen.findByRole("textbox", { name: "Headers entry key" })).toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: "Headers A" })).toBeInTheDocument();
  });
});

describe("which fields are drawn first, and which at all", () => {
  const schema = {
    type: "object",
    required: ["listen"],
    properties: {
      name: { title: "Name", type: "string" },
      legacyPort: { title: "Port (moved)", type: "integer", deprecated: true },
      listen: {
        title: "Listen",
        type: "object",
        properties: { port: { title: "Port", type: "integer" } },
      },
    },
  };

  it("puts required fields first, marks them, opens a required object and hides a deprecated field with no value", () => {
    renderForm(schema);
    const labels = screen.getAllByText(/^(Name|Listen|Port)/).map((el) => el.textContent);
    expect(labels[0]).toMatch(/^Listen/);
    expect(screen.getByText("*")).toBeInTheDocument();
    expect(screen.getByRole("spinbutton", { name: /^Port/ })).toBeInTheDocument();
    expect(screen.queryByText(/Port \(moved\)/)).toBeNull();
  });

  it("still draws a deprecated field once it holds a value", () => {
    renderForm(schema, { legacyPort: 80 });
    expect(screen.getByText(/Port \(moved\)/)).toBeInTheDocument();
  });
});

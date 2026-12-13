import userEvent from "@testing-library/user-event";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { ResourceSchemaForm } from "./index";
import { openShapes } from "../../test-support/value-shapes";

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

describe("a tool-written field", () => {
  const schema = {
    type: "object",
    properties: {
      name: { title: "Name", type: "string" },
      identity: { title: "Emitted identity", type: "string", readOnly: true },
    },
  };

  it("is hidden while unset and drawn once it holds a value", () => {
    renderForm(schema);
    expect(screen.queryByText(/Emitted identity/)).toBeNull();
    cleanup();
    renderForm(schema, { identity: "x" });
    expect(screen.getByText(/Emitted identity/)).toBeInTheDocument();
  });
});

describe("a list item that is a reference or a gated or inline shape", () => {
  const schema = {
    type: "object",
    properties: {
      targets: {
        title: "Targets",
        type: "array",
        items: {
          "x-telo-ref": { kind: ["Acme.Service"], use: "call" },
          anyOf: [
            { title: "start", type: "string" },
            {
              title: "invoke",
              type: "object",
              required: ["invoke"],
              properties: {
                invoke: { title: "Invoke", type: "string" },
                inputs: { title: "Inputs", type: "object", additionalProperties: true },
              },
            },
          ],
        },
      },
    },
  };

  it("is drawn as the shape the written value matches, with that shape's own fields", async () => {
    renderForm(schema, { targets: [{ invoke: "writeLine", inputs: { text: "hi" } }] });
    const shapes = await openShapes(userEvent.setup());
    expect(shapes.chosen("invoke")).toBe(true);
    expect(shapes.chosen("start")).toBe(false);
    await userEvent.keyboard("{Escape}{Escape}");
    expect(screen.getByRole("textbox", { name: /^Invoke/ })).toBeInTheDocument();
    expect(screen.queryByText(/Select type kind/)).toBeNull();
  });
});

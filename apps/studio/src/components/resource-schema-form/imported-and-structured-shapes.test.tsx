import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { makeTaggedSentinel } from "@telorun/templating";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ResourceSchemaForm } from "./index";
import type { RefResolver } from "./ref-candidates";
import { EditInYamlContext } from "./unsupported-field";
import { getByTooltip } from "../../test-support/tooltip-queries";

afterEach(cleanup);

describe("a reference to an imported instance", () => {
  const registry: RefResolver = {
    acceptedKindsForRef: () => new Set(["Console.WriteLine"]),
    resolveKind: (kind) => kind,
    importedInstances: () => [{ kind: "Console.WriteLine", name: "Console.writeLine" }],
  };

  it("is drawn as the instance, alias and kind included", () => {
    render(
      <ResourceSchemaForm
        schema={{
          type: "object",
          properties: {
            invoke: { "x-telo-ref": { kind: ["Console.WriteLine"], use: "call" } },
          },
        }}
        values={{ invoke: makeTaggedSentinel("ref", "Console.writeLine") }}
        onChange={vi.fn()}
        registry={registry}
      />,
    );
    expect(getByTooltip(document.body, "Console.writeLine (Console.WriteLine)")).toBeTruthy();
  });
});

describe("a reference chip in a narrow panel", () => {
  it("truncates from its end and carries its full text as a tooltip", () => {
    render(
      <div style={{ width: 280 }}>
        <ResourceSchemaForm
          schema={{
            type: "object",
            properties: { invoke: { "x-telo-ref": { kind: ["Console.WriteLine"], use: "call" } } },
          }}
          values={{ invoke: makeTaggedSentinel("ref", "Console.writeLine") }}
          onChange={vi.fn()}
          registry={{
            acceptedKindsForRef: () => new Set(["Console.WriteLine"]),
            resolveKind: (kind) => kind,
            importedInstances: () => [{ kind: "Console.WriteLine", name: "Console.writeLine" }],
          }}
        />
      </div>,
    );
    const chip = getByTooltip(document.body, "Console.writeLine (Console.WriteLine)");
    expect(chip.className).toContain("truncate");
    expect(chip.className).toContain("max-w-full");
    expect(chip.textContent).toBe("Console.writeLineConsole.WriteLine");
  });
});

describe("an object field written without a type", () => {
  it("draws a tagged member through its own editor, never its parsed form", async () => {
    render(
      <ResourceSchemaForm
        schema={{
          type: "object",
          properties: {
            listen: {
              title: "Listen",
              properties: { port: { title: "Port", "x-telo-eval": "compile" } },
            },
          },
        }}
        values={{ listen: { port: makeTaggedSentinel("cel", "ports.http") } }}
        onChange={vi.fn()}
      />,
    );
    expect(screen.queryByText(/__tagged/)).toBeNull();
    expect(screen.queryByText(/object with 1 key/)).toBeNull();
    await userEvent.click(screen.getByText("Listen"));
    expect(await screen.findByText("Port")).toBeTruthy();
    expect(screen.queryByText(/__tagged/)).toBeNull();
  });

  it("shows a tagged value it cannot draw as its YAML spelling", () => {
    render(
      <ResourceSchemaForm
        schema={{ type: "object", properties: { mode: { type: "string" } } }}
        values={{ mode: { inner: makeTaggedSentinel("cel", "ports.http") } }}
        onChange={vi.fn()}
      />,
    );
    expect(screen.queryByText(/__tagged/)).toBeNull();
    expect(screen.getByText(/!cel ports\.http/)).toBeTruthy();
  });
});

describe("an array whose items are a choice of shapes", () => {
  const items = {
    type: "object",
    oneOf: [
      { required: ["type"], properties: { type: { const: "page" }, path: { type: "string" } } },
      { required: ["type"], properties: { type: { const: "link" }, to: { type: "string" } } },
    ],
  };

  it("is edited item by item, with no unsupported label", () => {
    render(
      <ResourceSchemaForm
        schema={{ type: "object", properties: { items: { type: "array", items } } }}
        values={{ items: [{ type: "page", path: "/a" }] }}
        onChange={vi.fn()}
      />,
    );
    expect(screen.queryByText(/Unsupported field shape/)).toBeNull();
    expect(screen.getByRole("button", { name: "+ Add item" })).toBeTruthy();
    expect(screen.getByRole("tab", { name: "page" })).toBeTruthy();
    expect(screen.getByRole("tab", { name: "link" })).toBeTruthy();
    expect(screen.getByDisplayValue("/a")).toBeTruthy();
  });

  it("sends a shape with no items to the YAML", async () => {
    const edit = vi.fn();
    render(
      <EditInYamlContext.Provider value={edit}>
        <ResourceSchemaForm
          schema={{ type: "object", properties: { items: { type: "array", title: "Items" } } }}
          values={{ items: [1] }}
          onChange={vi.fn()}
        />
      </EditInYamlContext.Provider>,
    );
    await userEvent.click(screen.getByRole("button", { name: "Edit Items in YAML" }));
    expect(edit).toHaveBeenCalledOnce();
  });
});

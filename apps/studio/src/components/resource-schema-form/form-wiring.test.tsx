import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { makeTaggedSentinel } from "@telorun/templating";
import { ResourceSchemaForm } from "./index";
import { MapField } from "./map-field";
import { ReferenceSelectField } from "./reference-select-field";
import type { RefResolver } from "./ref-candidates";
import type { JsonSchemaProperty, ResolvedResourceOption } from "./types";
import { getByTooltip } from "../../test-support/tooltip-queries";

afterEach(cleanup);

const noop = () => {};

describe("a label names its control", () => {
  it("points at the control's own id for a key holding dots and quotes", () => {
    render(
      <ResourceSchemaForm
        schema={{
          type: "object",
          properties: {
            "color.background": { type: "string" },
            'say "hi"': { type: "string" },
          },
        }}
        values={{}}
        onChange={noop}
      />,
    );
    for (const key of ["color.background", 'say "hi"']) {
      const label = screen.getByText(key, { selector: "label" });
      const target = label.getAttribute("for");
      expect(target).toBeTruthy();
      expect(document.getElementById(target!)).toBeInstanceOf(HTMLInputElement);
    }
  });
});

describe("a reference is shown as written", () => {
  const prop = { "x-telo-ref": { kind: "Console.WriteLine", use: "call" } } as unknown as JsonSchemaProperty;
  const registry = {
    importedInstances: () => [{ kind: "Console.WriteLine", name: "Console.writeLine" }],
    acceptedKindsForRef: () => new Set(["Console.WriteLine"]),
    resolveKind: (kind: string) => kind,
  } as unknown as RefResolver;

  it("reads the name the author wrote, the kind only beside it", () => {
    render(
      <ReferenceSelectField
        prop={prop}
        value={makeTaggedSentinel("ref", "Console.writeLine")}
        onValueChange={noop}
        onBlur={noop}
        resolvedResources={[]}
        registry={registry}
      />,
    );
    expect(getByTooltip(document.body, "Console.writeLine (Console.WriteLine)").firstChild?.textContent).toBe(
      "Console.writeLine",
    );
    expect(screen.queryByText(/Console\.WriteLine:/)).toBeNull();
  });

  it("names the kind as the module being edited reaches it", () => {
    render(
      <ReferenceSelectField
        prop={{ "x-telo-ref": { kind: "Self.Icon", use: "dependency" } } as unknown as JsonSchemaProperty}
        value={undefined}
        onValueChange={noop}
        onBlur={noop}
        resolvedResources={[] as ResolvedResourceOption[]}
        registry={
          {
            acceptedKindsForRef: () => new Set<string>(),
            resolveKind: (kind: string) => kind,
            kindNamesForRef: () => ["Ui.Icon"],
          } as unknown as RefResolver
        }
      />,
    );
    expect(screen.getByText("No Ui.Icon to link here. Import a module that provides one.")).toBeTruthy();
  });

  it("says, neutrally, that nothing is there to link when no candidate exists", () => {
    render(
      <ReferenceSelectField
        prop={{ "x-telo-ref": { kind: "Font.Family", use: "dependency" } } as unknown as JsonSchemaProperty}
        value={undefined}
        onValueChange={noop}
        onBlur={noop}
        resolvedResources={[] as ResolvedResourceOption[]}
      />,
    );
    expect(screen.getByText("No Font.Family to link here. Import a module that provides one.")).toBeTruthy();
    expect(screen.queryByRole("combobox")).toBeNull();
  });
});

describe("a step's own form types its arguments", () => {
  const step = {
    type: "object",
    properties: {
      invoke: {
        type: "object",
        "x-telo-ref": { kind: "Telo.Executable", use: "call", inputs: "/inputs" },
      },
      inputs: { title: "Inputs", type: "object", additionalProperties: true },
    },
  };
  const registry = {
    importedInstances: () => [],
    acceptedKindsForRef: () => undefined,
    resolveKind: (kind: string) => kind,
    inputTypeForKind: (kind: string) =>
      kind === "Console.WriteLine"
        ? { type: "object", required: ["output"], properties: { output: { type: "string" } } }
        : undefined,
  } as unknown as RefResolver;

  it("draws the called kind's contract instead of an open map", async () => {
    render(
      <ResourceSchemaForm
        schema={step}
        values={{ invoke: makeTaggedSentinel("ref", "greet"), inputs: {} }}
        onChange={noop}
        resolvedResources={[{ kind: "Console.WriteLine", name: "greet" } as ResolvedResourceOption]}
        registry={registry}
      />,
    );
    // A call's arguments sit open, with no header to open first.
    expect(screen.queryByRole("button", { name: /Inputs/ })).toBeNull();
    expect(screen.getByText("output", { selector: "label" })).toBeTruthy();
  });
});

describe("a scope's members", () => {
  it("are drawn as a list of declarations, not a text box", () => {
    render(
      <ResourceSchemaForm
        schema={{
          type: "object",
          properties: { with: { title: "With", "x-telo-scope": { regions: ["/steps"] } } },
        }}
        values={{ with: [{ kind: "Console.WriteLine", metadata: { name: "out" } }] }}
        onChange={noop}
      />,
    );
    expect(screen.getByText("(array)", { selector: "span" })).toBeTruthy();
    expect(screen.getByDisplayValue("Console.WriteLine")).toBeTruthy();
    expect(screen.getByText("+ Add item")).toBeTruthy();
  });
});

describe("a map's header", () => {
  it("lets its title shrink so the count and Clear keep their own room", () => {
    render(
      <MapField
        rootFieldName="inputs"
        resolvedResources={[]}
        fieldPath="inputs"
        prop={{ title: "Inputs", description: "A map of values", type: "object", additionalProperties: { type: "string" } }}
        value={{ a: "x" }}
        onValueChange={noop}
        onErrorChange={noop}
      />,
    );
    const count = screen.getByText("1 entry");
    expect(count.className).toContain("shrink-0");
    expect(screen.getByRole("button", { name: "Clear" }).className).toContain("whitespace-nowrap");
    expect(count.parentElement?.className).toContain("overflow-hidden");
    // The title keeps its room, and the description waits behind an icon that never shrinks.
    expect(screen.getByText("Inputs").className).toContain("shrink-0");
    expect(screen.queryByText(/A map of values/)).toBeNull();
    expect(screen.getByRole("button", { name: "About Inputs" }).closest("span")?.className).toContain("shrink-0");
  });
});

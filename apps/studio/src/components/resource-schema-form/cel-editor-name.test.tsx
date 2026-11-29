import { makeTaggedSentinel } from "@telorun/templating";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useControlName } from "./field-naming";
import { ResourceSchemaForm } from "./index";

// The editor is swapped for a textarea carrying the name the real one gives
// Monaco as its aria-label.
vi.mock("./cel-expression-editor", () => ({
  CelExpressionEditor: ({ value }: { value: string }) => (
    <textarea aria-label={useControlName()} value={value} readOnly />
  ),
}));

afterEach(cleanup);

describe("the CEL editor's accessible name in a map", () => {
  it("names each entry's editor by the field and the entry key", async () => {
    render(
      <ResourceSchemaForm
        schema={{
          type: "object",
          properties: {
            inputs: {
              title: "Inputs",
              type: "object",
              "x-telo-eval": "runtime",
              additionalProperties: { type: "string" },
            },
          },
        }}
        values={{
          inputs: {
            name: makeTaggedSentinel("cel", "a"),
            birthdate: makeTaggedSentinel("cel", "b"),
          },
        }}
        onChange={() => undefined}
        celTarget={{ resource: { kind: "Acme.X", name: "x" }, pointer: "" }}
      />,
    );
    await userEvent.click(screen.getByRole("button", { name: /Inputs.*2 entries/ }));
    expect(screen.getByRole("textbox", { name: "Inputs name" })).toHaveValue("a");
    expect(screen.getByRole("textbox", { name: "Inputs birthdate" })).toHaveValue("b");
  });
});

import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ResourceSchemaForm } from "./index";

afterEach(cleanup);

function renderForm(schema: Record<string, unknown>, values: Record<string, unknown> = {}) {
  const onChange = vi.fn();
  render(<ResourceSchemaForm schema={schema} values={values} onChange={onChange} />);
  return onChange;
}

const form = (inputs: Record<string, unknown>) => ({
  type: "object",
  properties: { inputs },
});

describe("an object with no declared members", () => {
  it("is a map of values when it sits in a CEL region", async () => {
    const onChange = renderForm(
      form({ type: "object", "x-telo-context": { type: "object" }, additionalProperties: true }),
      { inputs: { id: "1" } },
    );
    expect(screen.queryByRole("button", { name: "+ Add property" })).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: /^inputs.*entr/i }));
    expect(screen.getByDisplayValue("id")).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: "+ Add entry" }));
    await userEvent.type(screen.getAllByPlaceholderText("key")[1], "name");
    expect(onChange).toHaveBeenLastCalledWith({ inputs: { id: "1", name: "" } });
  });

  it("is a map of values when additionalProperties says so, and an eval mode alone is enough", () => {
    renderForm(form({ type: "object", additionalProperties: { type: "string" } }));
    expect(screen.getByRole("button", { name: "+ Add entry" })).toBeTruthy();
    cleanup();
    renderForm(form({ type: "object", "x-telo-eval": "runtime" }));
    expect(screen.getByRole("button", { name: "+ Add entry" })).toBeTruthy();
  });

  it("stays a schema position when it declares neither", () => {
    renderForm(form({ type: "object" }));
    expect(screen.getByRole("button", { name: "+ Add property" })).toBeTruthy();
  });
});

describe("an entry holding what its field does not describe", () => {
  it("is drawn read-only in words, never as a text box, and can still be removed", async () => {
    const onChange = renderForm(
      form({ type: "object", additionalProperties: true }),
      { inputs: { id: "1", properties: { a: 1, b: 2 }, tags: ["x"] } },
    );
    await userEvent.click(screen.getByRole("button", { name: /inputs/ }));
    expect(screen.queryByDisplayValue("[object Object]")).toBeNull();
    expect(screen.getByText("object with 2 keys")).toBeTruthy();
    expect(screen.getByText("list of 1 item")).toBeTruthy();
    expect(screen.getByText('{"a":1,"b":2}')).toBeTruthy();

    await userEvent.click(screen.getAllByRole("button", { name: "Remove entry" })[1]);
    expect(onChange).toHaveBeenLastCalledWith({ inputs: { id: "1", tags: ["x"] } });
  });
});

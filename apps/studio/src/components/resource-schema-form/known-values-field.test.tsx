import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it } from "vitest";
import { CelFieldContext } from "../../language/cel-field-context";
import { ScalarField } from "./scalar-field";

afterEach(cleanup);

const target = { resource: { kind: "Acme.Policy", name: "policy" }, pointer: "", path: ["fallback"] };

function renderField(onValueChange: (next: unknown) => void, field = target) {
  const asked: unknown[] = [];
  const source = {
    modulePath: "/app/telo.yaml",
    session: {
      celCompletion: async () => [],
      knownValues: async (params: unknown) => {
        asked.push(params);
        return [{ value: "notes.read", description: "Read every note" }, { value: "notes.write" }];
      },
    },
  };
  render(
    <CelFieldContext.Provider value={source}>
      <ScalarField
        prop={{ type: "string" }}
        value=""
        kind="string"
        onValueChange={onValueChange}
        onBlur={() => {}}
        target={field}
      />
    </CelFieldContext.Provider>,
  );
  return asked;
}

describe("a field with known values", () => {
  it("asks the engine for the field and picks a value from the list", async () => {
    const picked: unknown[] = [];
    const asked = renderField((next) => picked.push(next));
    await waitFor(() => expect(asked).toEqual([{ modulePath: "/app/telo.yaml", resource: target.resource, path: "fallback" }]));

    await userEvent.click(screen.getByRole("combobox"));
    expect(await screen.findByText("Read every note")).toBeTruthy();
    await userEvent.click(screen.getByText("notes.write"));
    expect(picked).toEqual(["notes.write"]);
  });

  it("picks a value with ArrowDown and Enter", async () => {
    const picked: unknown[] = [];
    renderField((next) => picked.push(next));
    await userEvent.click(await screen.findByRole("combobox"));
    await screen.findByText("Read every note");
    await userEvent.keyboard("{ArrowDown}{Enter}");
    expect(picked).toEqual(["notes.write"]);
  });

  it("keeps a map key with a dot whole in the path it asks for", async () => {
    const path = ["grants", "notes.read", "action"];
    const asked = renderField(() => {}, { ...target, path });
    await waitFor(() =>
      expect(asked).toEqual([{ modulePath: "/app/telo.yaml", resource: target.resource, path: 'grants["notes.read"].action' }]),
    );
    expect(await screen.findByRole("combobox")).toBeTruthy();
  });

  it("keeps free entry", async () => {
    const typed: unknown[] = [];
    renderField((next) => typed.push(next));
    await waitFor(() => expect(screen.getByRole("combobox")).toBeTruthy());
    await userEvent.type(screen.getByRole("combobox"), "x");
    expect(typed).toEqual(["x"]);
  });
});

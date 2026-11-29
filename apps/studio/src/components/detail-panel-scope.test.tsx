import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ModuleViewData, Selection } from "../model";
import { DetailPanel } from "./DetailPanel";
import { DiagnosticsProvider } from "./diagnostics/DiagnosticsContext";

beforeEach(() => vi.useFakeTimers({ shouldAdvanceTime: true }));
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const mapSchema = {
  type: "object",
  properties: {
    inputs: { title: "Inputs", type: "object", additionalProperties: { type: "string" } },
    note: { title: "Note", type: "string" },
  },
};
const apiSchema = { type: "object", properties: { routes: { type: "array", items: mapSchema } } };

function viewDataFor(resources: { kind: string; name: string; fields: Record<string, unknown> }[]): ModuleViewData {
  return {
    manifest: {
      kind: "Application",
      metadata: { name: "app" },
      resources: resources.map((r) => ({ ...r, sourceFile: "/t.yaml" })),
      targets: [],
      imports: [],
    },
    kinds: new Map([
      ["Acme.Api", { fullKind: "Acme.Api", schema: apiSchema, capability: "Telo.Mount" }],
      ["Acme.Map", { fullKind: "Acme.Map", schema: mapSchema, capability: "Telo.Invocable" }],
    ]),
    importedConfig: new Map(),
    sourceFiles: [],
  } as unknown as ModuleViewData;
}

function panel(viewData: ModuleViewData) {
  const onUpdateResource = vi.fn();
  const ui = (selected: { kind: string; name: string }, selection: Selection | null) => (
    <DiagnosticsProvider
      navigate={() => undefined}
      diagnostics={{ byResource: new Map(), byFile: new Map() }}
      activeFilePaths={[]}
    >
      <DetailPanel
        selectedResource={selected}
        canvasResource={null}
        selection={selection}
        viewData={viewData}
        registry={null}
        readOnly={false}
        onSourceEdit={() => undefined}
        onExtractInline={() => undefined}
        onInlineReference={() => undefined}
        onUpdateResource={onUpdateResource}
        onSelectResource={() => undefined}
        onSelect={() => undefined}
        onCreateAndLink={() => undefined}
      />
    </DiagnosticsProvider>
  );
  return { ui, onUpdateResource };
}

const api = { kind: "Acme.Api", name: "api" };
const route = (index: number): Selection => ({ resource: api, pointer: `/routes/${index}`, schema: mapSchema });

describe("moving to another part of a resource", () => {
  const viewData = viewDataFor([{ ...api, fields: { routes: [{ note: "zero" }, { note: "one" }] } }]);

  it("leaves an unfinished map row behind", () => {
    const { ui } = panel(viewData);
    const view = render(ui(api, route(0)));
    fireEvent.click(screen.getByRole("button", { name: /Add entry/ }));
    expect(screen.getByText("Key cannot be empty")).toBeTruthy();

    view.rerender(ui(api, route(1)));
    expect(screen.queryByText("Key cannot be empty")).toBeNull();
    expect(screen.getByLabelText(/^Note/)).toHaveValue("one");
  });

  it("writes a pending edit to the part it was made in", () => {
    const { ui, onUpdateResource } = panel(viewData);
    const view = render(ui(api, route(0)));
    fireEvent.change(screen.getByLabelText(/^Note/), { target: { value: "edited" } });
    view.rerender(ui(api, route(1)));
    act(() => vi.advanceTimersByTime(1000));
    expect(onUpdateResource.mock.calls).toEqual([
      ["Acme.Api", "api", { routes: [{ note: "edited" }, { note: "one" }] }],
    ]);
  });
});

describe("moving to another resource of the same kind", () => {
  const a = { kind: "Acme.Map", name: "a" };
  const b = { kind: "Acme.Map", name: "b" };

  it("leaves an unfinished map row behind, and what is typed there is written", () => {
    const { ui, onUpdateResource } = panel(
      viewDataFor([
        { ...a, fields: {} },
        { ...b, fields: { note: "b" } },
      ]),
    );
    const view = render(ui(a, null));
    fireEvent.click(screen.getByRole("button", { name: /Add entry/ }));
    view.rerender(ui(b, null));
    expect(screen.queryByText("Key cannot be empty")).toBeNull();

    fireEvent.change(screen.getByLabelText(/^Note/), { target: { value: "bb" } });
    act(() => vi.advanceTimersByTime(1000));
    expect(onUpdateResource.mock.calls).toEqual([["Acme.Map", "b", { note: "bb" }]]);
  });
});

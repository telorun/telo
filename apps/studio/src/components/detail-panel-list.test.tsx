import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { ModuleViewData, Selection } from "../model";
import { makeTaggedSentinel } from "@telorun/templating";
import { DetailPanel, propertyAt } from "./DetailPanel";
import { DiagnosticsProvider } from "./diagnostics/DiagnosticsContext";

afterEach(cleanup);

const entrySchema = { type: "object", properties: { note: { title: "Note", type: "string" } } };
const listSchema = { title: "Routes", type: "array", items: entrySchema };
const zoneSchema = { title: "Zone", type: "string" };
const apiSchema = { type: "object", properties: { routes: listSchema, other: { type: "number" }, zone: zoneSchema } };
const api = { kind: "Acme.Api", name: "api" };

const viewData = {
  manifest: {
    kind: "Application",
    metadata: { name: "app" },
    resources: [{ ...api, fields: { routes: [{ note: "zero" }, { note: "one" }], other: 1 }, sourceFile: "/t.yaml" }],
    targets: [],
    imports: [],
  },
  kinds: new Map([["Acme.Api", { fullKind: "Acme.Api", schema: apiSchema, capability: "Telo.Mount" }]]),
  importedConfig: new Map(),
  sourceFiles: [],
} as unknown as ModuleViewData;

function renderSelection(selection: Selection, updates: unknown[][]) {
  render(
    <DiagnosticsProvider
      navigate={() => undefined}
      diagnostics={{ byResource: new Map(), byFile: new Map() }}
      activeFilePaths={[]}
    >
      <DetailPanel
        selectedResource={api}
        canvasResource={null}
        selection={selection}
        viewData={viewData}
        registry={null}
        readOnly={false}
        onSourceEdit={() => undefined}
        onExtractInline={() => undefined}
        onInlineReference={() => undefined}
        onUpdateResource={(...args: unknown[]) => updates.push(args)}
        onSelectResource={() => undefined}
        onSelect={() => undefined}
        onCreateAndLink={() => undefined}
      />
    </DiagnosticsProvider>,
  );
}

describe("a selection naming a list", () => {
  it("edits the list's entries and writes the list beside its holder's other fields", async () => {
    const updates: unknown[][] = [];
    renderSelection({ resource: api, pointer: "/routes", schema: listSchema }, updates);
    const notes = screen.getAllByLabelText(/^Note/);
    expect(notes.map((input) => (input as HTMLInputElement).value)).toEqual(["zero", "one"]);
    fireEvent.change(notes[1]!, { target: { value: "edited" } });
    await waitFor(() =>
      expect(updates).toEqual([["Acme.Api", "api", { routes: [{ note: "zero" }, { note: "edited" }], other: 1 }]]),
    );
  });
});

describe("a selection naming an unset scalar", () => {
  it("shows its control and writes the value beside its holder's other fields", async () => {
    const updates: unknown[][] = [];
    renderSelection({ resource: api, pointer: "/zone", schema: zoneSchema }, updates);
    expect(screen.queryByText("No schema fields.")).toBeNull();
    fireEvent.change(screen.getByLabelText(/^Zone/), { target: { value: "UTC" } });
    await waitFor(() =>
      expect(updates).toEqual([
        ["Acme.Api", "api", { routes: [{ note: "zero" }, { note: "one" }], other: 1, zone: "UTC" }],
      ]),
    );
  });
});

describe("a selection naming a tagged scalar", () => {
  it("is the one property of its holder, carrying the tagged value", () => {
    const tagged = makeTaggedSentinel("cel", '"UTC"');
    const found = propertyAt({ timeZone: tagged }, { pointer: "/timeZone", schema: { type: "string" } });
    expect(found?.pointer).toBe("");
    expect(found?.values).toEqual({ timeZone: tagged });
  });
});

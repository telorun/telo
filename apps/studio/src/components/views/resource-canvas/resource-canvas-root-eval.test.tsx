import { makeTaggedSentinel } from "@telorun/templating";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { ModuleViewData, ParsedResource } from "../../../model";
import { DiagnosticsProvider } from "../../diagnostics/DiagnosticsContext";
import type { TopologyViewProps } from "../topology/topology-view";
import { ResourceFormView } from "../topology/views/adapters";

afterEach(cleanup);

// A provider's field with no annotation of its own: a path, or the in-memory marker.
const connection = {
  type: "object",
  properties: {
    file: {
      title: "File",
      anyOf: [
        { const: ":memory:" },
        { type: "string", "x-telo-type": { name: "Telo.HostPath", entry: "file" } },
      ],
    },
  },
};
const resource = {
  kind: "Acme.Connection",
  name: "db",
  fields: { file: makeTaggedSentinel("cel", "variables.dbFile") },
} as ParsedResource;

function renderForm(role: string) {
  const viewData = {
    kinds: new Map([[resource.kind, { schema: connection, role }]]),
  } as unknown as ModuleViewData;
  const props = {
    viewData,
    resource,
    schema: connection,
    resolvedResources: [],
    onUpdateResource: () => undefined,
    onCreateAndLink: () => undefined,
    onSelectResource: () => undefined,
    onBackgroundClick: () => undefined,
    hideHeader: true,
  } as unknown as TopologyViewProps;
  render(
    <DiagnosticsProvider
      navigate={() => undefined}
      diagnostics={{ byResource: new Map(), byFile: new Map() }}
      activeFilePaths={[]}
    >
      <ResourceFormView {...props} />
    </DiagnosticsProvider>,
  );
}

describe("a whole-resource form over an unannotated field", () => {
  it("shows a provider's written !cel as an expression, never as an object", () => {
    renderForm("Telo.Provider");
    expect(screen.getByRole("button", { name: /How .* is written/ }).textContent).toContain("!cel");
    expect(screen.queryByDisplayValue("[object Object]")).toBeNull();
  });

  it("offers no expression on an operation's", () => {
    renderForm("Telo.Operation");
    expect(screen.getByText("File")).toBeInTheDocument();
    expect(screen.queryByText("!cel")).toBeNull();
  });
});

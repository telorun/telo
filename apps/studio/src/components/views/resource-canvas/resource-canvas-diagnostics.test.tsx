import { DiagnosticSeverity, type NormalizedDiagnostic } from "@telorun/ide-support";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { ParsedResource } from "../../../model";
import { DiagnosticsProvider } from "../../diagnostics/DiagnosticsContext";
import { ResourceCanvas } from "./ResourceCanvas";

afterEach(cleanup);

const schema = {
  type: "object",
  required: ["listen"],
  properties: {
    name: { title: "Name", type: "string" },
    listen: { title: "Listen", type: "string" },
  },
};
const resource = { kind: "Acme.Server", name: "server", fields: { name: "x" } } as ParsedResource;

const at = (path: string, message: string): NormalizedDiagnostic => ({
  range: { start: { line: 1, character: 0 }, end: { line: 1, character: 5 } },
  severity: DiagnosticSeverity.Error,
  code: "SCHEMA_VIOLATION",
  source: "telo",
  message,
  data: { resource: { kind: resource.kind, name: resource.name }, path, filePath: "/t.yaml" },
});

describe("the whole-resource form", () => {
  it("shows a diagnostic at its field, a missing required field included", () => {
    render(
      <DiagnosticsProvider
        navigate={() => undefined}
        diagnostics={{
          byResource: new Map([
            [
              "/t.yaml",
              new Map([
                [
                  "server",
                  [at("listen", "is missing required property 'listen'"), at("name", "name is bad")],
                ],
              ]),
            ],
          ]),
          byFile: new Map(),
        }}
        activeFilePaths={["/t.yaml"]}
      >
        <ResourceCanvas
          resource={resource}
          schema={schema}
          resolvedResources={[]}
          onUpdateResource={() => undefined}
          onCreateAndLink={() => undefined}
          onSelectResource={() => undefined}
          onBackgroundClick={() => undefined}
          hideHeader
        />
      </DiagnosticsProvider>,
    );
    expect(screen.getByText("is missing required property 'listen'")).toBeInTheDocument();
    expect(screen.getByText("name is bad")).toBeInTheDocument();
  });
});

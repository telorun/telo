import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { ResourceSchemaForm } from "./components/resource-schema-form";
import type { ParsedManifest, Workspace } from "./model";
import { buildModuleViewData } from "./view-data";

afterEach(cleanup);

const workspace = {
  rootDir: "/ws",
  modules: new Map(),
  importGraph: new Map(),
  importedBy: new Map(),
  documents: new Map(),
  resourceDocIndex: new Map(),
} as unknown as Workspace;

const manifest = {
  filePath: "/ws/app/telo.yaml",
  kind: "Application",
  metadata: { name: "app" },
  targets: [],
  imports: [],
  resources: [],
} as unknown as ParsedManifest;

describe("the kinds the built-in vocabulary declares", () => {
  const kinds = buildModuleViewData(workspace, manifest).kinds;

  it("are available without an import, document kinds and abstracts left out", () => {
    expect(kinds.get("Telo.Value")?.capability).toBe("Telo.Invocable");
    expect(kinds.get("Telo.Sequence")?.capability).toBe("Telo.Runnable");
    expect(kinds.get("Telo.OpenUrl")?.alias).toBe("Telo");
    expect(kinds.get("Telo.Abstract")).toBeUndefined();
    expect(kinds.get("Telo.Invocable")).toBeUndefined();
  });

  it("draw the form their definition declares", () => {
    const value = kinds.get("Telo.Value")!;
    render(
      <ResourceSchemaForm
        schema={value.schema}
        document={value.schema}
        values={{}}
        onChange={() => undefined}
      />,
    );
    expect(screen.getByText(/^Bindings/)).toBeTruthy();
    expect(screen.queryByText("No schema fields.")).toBeNull();
  });
});

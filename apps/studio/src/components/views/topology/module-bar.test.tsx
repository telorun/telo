import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { moduleRootResource } from "../../../application-adapter";
import type { StructuredModel } from "../../../language/structured-model";
import type { ModuleViewData, ParsedManifest, Selection } from "../../../model";
import { ModuleBar } from "./ModuleBar";

afterEach(() => {
  cleanup();
});

const property = (title: string | undefined, extra: Record<string, unknown> = {}) => ({
  ...(title ? { title } : {}),
  ...extra,
});

function bar(manifest: ParsedManifest, properties: Record<string, unknown>) {
  const selected: Selection[] = [];
  const viewData = { manifest, kinds: new Map(), importedConfig: new Map() } as unknown as ModuleViewData;
  const structuredModel = { moduleRootSchema: () => ({ properties }) } as unknown as StructuredModel;
  render(
    <ModuleBar
      viewData={viewData}
      root={moduleRootResource(manifest)}
      structuredModel={structuredModel}
      readOnly={false}
      hubUrl={undefined}
      manifestCacheUrl={undefined}
      selection={null}
      onRequestAddImport={() => undefined}
      onRenameField={() => undefined}
      onRemoveImport={() => undefined}
      onUpgradeImport={async () => undefined}
      onUpgradeAllImports={async () => undefined}
      onOpenModule={() => undefined}
      onUpdateResource={() => undefined}
      onCreateResourceOfKind={() => undefined}
      onSelect={(selection) => selected.push(selection)}
    />,
  );
  return selected;
}

const base = { filePath: "/m/telo.yaml", imports: [], resources: [] };

describe("the module bar's fields", () => {
  it("lists every property of an Application's schema but targets and kind, and opens a field's form", () => {
    const selected = bar(
      {
        ...base,
        kind: "Application",
        metadata: { name: "Acme" },
        targets: [],
        documentFields: { tracing: { sinks: ["a", "b"] }, acmeExtra: "on" },
      } as ParsedManifest,
      {
        kind: {},
        metadata: property("Metadata"),
        targets: property("Targets"),
        tracing: property("Tracing"),
        metrics: property("Metrics", { default: "off" }),
        translations: property(undefined),
        acmeExtra: property("Acme extra"),
      },
    );
    for (const title of ["Metadata", "Tracing", "Metrics", "Translations", "Acme extra"]) {
      expect(screen.getByText(title)).toBeTruthy();
    }
    expect(screen.queryByText("Targets")).toBeNull();
    expect(screen.queryByText("kind")).toBeNull();
    expect(screen.getByText("sinks")).toBeTruthy();
    expect(screen.getByText("off (default)")).toBeTruthy();
    expect(screen.getByText("on")).toBeTruthy();
    expect(screen.getAllByText("None").length).toBeGreaterThan(0);

    fireEvent.click(screen.getByText("tracing"));
    expect(selected).toHaveLength(1);
    expect(selected[0].pointer).toBe("/tracing");
    expect(selected[0].resource.name).toBe("Acme");
    // The eval mode is the analyzer's answer for the field, never forced here.
    expect(selected[0].celEval).toBeUndefined();
  });

  it("gives a Library the same fields without exports", () => {
    const selected = bar(
      { ...base, kind: "Library", metadata: { name: "AcmeLib" }, documentFields: { lang: "en" } } as ParsedManifest,
      {
        kind: {},
        exports: property("Exports"),
        lang: property("Language"),
        lifecycle: property("Lifecycle"),
      },
    );
    expect(screen.getByText("Language")).toBeTruthy();
    expect(screen.getByText("Lifecycle")).toBeTruthy();
    expect(screen.queryByText("Exports")).toBeNull();
    fireEvent.click(screen.getByText("lifecycle"));
    expect(selected[0].pointer).toBe("/lifecycle");
  });
});

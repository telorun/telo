import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DefinitionTable } from "./DefinitionTable";
import { KindTable } from "./KindTable";
import { ResourceTable } from "./ResourceTable";

vi.mock("../../diagnostics/DiagnosticsContext", () => ({
  useActiveFilePaths: () => new Set<string>(),
  useDiagnosticsState: () => ({ byResource: new Map(), byFile: new Map() }),
}));
vi.mock("../../diagnostics/DiagnosticBadge", () => ({ DiagnosticBadge: () => null }));
vi.mock("../../../diagnostics-aggregate", () => ({ summarizeResource: () => null, getModuleFiles: () => [] }));

afterEach(cleanup);

const noop = () => {};

describe("Outline tables", () => {
  it("lists every resource except the module document and kind declarations", () => {
    const resources = [
      { kind: "Telo.Application", name: "App" },
      { kind: "Telo.Definition", name: "Thing" },
      { kind: "Telo.NeedType", name: "Access", fields: {} },
      { kind: "Telo.CelEnvironment", name: "Browser" },
      { kind: "Telo.Value", name: "value" },
      { kind: "Acme.Server", name: "server" },
    ];
    const props = {
      viewData: { manifest: { resources }, kinds: new Map() },
      onSelectResource: noop,
      onNavigateResource: noop,
      onDeleteResource: noop,
      query: "",
    };
    render(<ResourceTable {...(props as unknown as Parameters<typeof ResourceTable>[0])} />);
    expect(screen.getByText("value")).toBeInTheDocument();
    expect(screen.getByText("server")).toBeInTheDocument();
    expect(screen.queryByText("App")).toBeNull();
    for (const name of ["Thing", "Access", "Browser"]) expect(screen.queryByText(name)).toBeNull();
  });

  it("lists every declaring document in Definitions, saying what it declares", () => {
    const resources = [
      { kind: "Telo.Abstract", name: "Base" },
      { kind: "Telo.NeedType", name: "Access", fields: {} },
      { kind: "Telo.KeyedTranslations", name: "Texts", fields: {} },
      { kind: "Telo.CelEnvironment", name: "Browser" },
      { kind: "Telo.Value", name: "value" },
    ];
    const props = { viewData: { manifest: { resources }, kinds: new Map() }, onSelectResource: noop, query: "" };
    render(<DefinitionTable {...(props as unknown as Parameters<typeof DefinitionTable>[0])} />);
    const rows = screen.getAllByRole("row").slice(1).map((row) => row.textContent);
    expect(rows).toEqual(["Baseabstract kind", "Accesskind", "Textskind", "Browserenvironment"]);
  });

  it("leaves the built-in vocabulary out of Kinds", () => {
    const kinds = new Map([
      ["Telo.Value", { fullKind: "Telo.Value", alias: "Telo", kindName: "Value", builtin: true }],
      ["Acme.Server", { fullKind: "Acme.Server", alias: "Acme", kindName: "Server" }],
    ]);
    render(<KindTable {...({ viewData: { kinds }, query: "" } as unknown as Parameters<typeof KindTable>[0])} />);
    expect(screen.getByText("Acme.Server")).toBeInTheDocument();
    expect(screen.queryByText("Telo.Value")).toBeNull();
  });
});

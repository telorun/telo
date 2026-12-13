import { builtinDocumentSchema } from "@telorun/analyzer";
import { describe, expect, it } from "vitest";
import { rootFieldSections } from "./module-root-fields";

const schema = (name: string) => builtinDocumentSchema(name) as Record<string, unknown>;
const fields = (name: string, written: Record<string, unknown>, skip: string[]) =>
  rootFieldSections(schema(name), written, new Set(skip)).map((section) => section.field);

describe("the module bar's generic sections over the built-in schemas", () => {
  it("lists exactly an Application's hand-edited properties", () => {
    expect(fields("Application", {}, ["imports", "variables", "secrets", "ports", "logging", "targets"])).toEqual([
      "metadata", "include", "files", "assets", "native", "sources", "needs",
      "tracing", "metrics", "translations", "restrictions", "lang", "timeZone",
    ]);
  });

  it("lists exactly a Library's hand-edited properties", () => {
    expect(fields("Library", {}, ["imports", "variables", "secrets", "exports"])).toEqual([
      "metadata", "lifecycle", "resources", "needs", "include", "files", "assets", "native",
      "sources", "migrations", "restrictions", "lang",
    ]);
  });

  it("shows a set tool-written or unused property, the tool-written one read-only", () => {
    const sections = rootFieldSections(
      schema("Application"),
      { layers: [], filesIntegrity: "sha256-x", requires: { telo: ">=1.0.0" }, lifecycle: "isolated" },
      new Set(["imports", "variables", "secrets", "ports", "logging", "targets"]),
    );
    const byField = new Map(sections.map((section) => [section.field, section]));
    expect(["layers", "filesIntegrity", "requires"].map((f) => byField.get(f)?.readOnly)).toEqual([true, true, true]);
    expect(byField.get("lifecycle")?.isSet).toBe(true);
    expect(byField.get("lifecycle")?.readOnly).toBe(false);
  });
});

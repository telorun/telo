import type { ResourceContext } from "@telorun/sdk";
import { describe, expect, it } from "vitest";
import { LiveCatalog } from "../src/dashboard-catalog.js";
import { saveDashboard } from "../src/saving-operations.js";
import type { DashboardStore } from "../src/store-contract.js";
import { reader } from "./stored-text.js";

// Internal: that nothing was asked about a refused document shows in no answer.

/** A catalog that writes down whom it asks, and an application that allows everything. */
function catalogAsking() {
  const asked: string[] = [];
  const answer = (whom: string, value: unknown) => async () => {
    asked.push(whom);
    return value;
  };
  const absent = answer("store", { outcome: "absent" });
  const store: DashboardStore = {
    readDashboard: absent as DashboardStore["readDashboard"],
    readDocument: absent as DashboardStore["readDocument"],
    listDashboards: absent as unknown as DashboardStore["listDashboards"],
    listVersions: absent as unknown as DashboardStore["listVersions"],
    saveVersion: absent as unknown as DashboardStore["saveVersion"],
    removeDashboard: absent as DashboardStore["removeDashboard"],
  };
  const ctx = { ...reader, resolveRef: (held: unknown) => held, prepareDeclaration: answer("runtime", { diagnostics: [{ code: "WRONG", message: "wrong", severity: "error" }] }) } as unknown as ResourceContext;
  const policy = { invoke: answer("policy", { allow: true }) };
  return { asked, catalog: new LiveCatalog({ kind: "Dashboards.Catalog", metadata: { name: "catalog" }, store, policy }, ctx) };
}

const dashboard = (rest: string) => `kind: Dashboards.Dashboard\nname: one\ntitle: One\n${rest}\n`;
const listed = (many: number, item: (index: number) => string) => Array.from({ length: many }, (_, index) => item(index)).join(", ");

const LIMIT = "ERR_DASHBOARD_LIMIT_EXCEEDED";
const INVALID = "ERR_DASHBOARD_INVALID";

/** Merged, each line would double the one above it. */
const merging = (key: string) => `x0: &x0 { k: 1 }\n${Array.from({ length: 18 }, (_, index) => `x${index + 1}: &x${index + 1} { ${key}: [*x${index}, *x${index}] }`).join("\n")}\n`;

/** The runtime has a bound of its own on how often aliases repeat a value within a value. */
const MULTIPLIED = { issues: [expect.objectContaining({ pointer: "", code: "MANIFEST_PARSE_FAILED", message: expect.stringContaining("expand into more copies") })] };

const REFUSED: Record<string, { document: string; code: string; says: Record<string, unknown> }> = {
  "past its bytes": { document: dashboard(`cells: []${" ".repeat(262_144)}`), code: LIMIT, says: { limit: "bytes" } },
  "past its values, a few of them written": {
    document: dashboard(`tags: &columns [${listed(2_500, () => "a")}]\ncells: [${listed(50, () => "*columns")}]`),
    code: LIMIT,
    says: { limit: "values", maximum: 30_000 },
  },
  "past its panels": { document: dashboard(`cells: [${listed(201, (index) => `{ panel: { kind: Dashboards.TextPanel, name: p${index} } }`)}]`), code: LIMIT, says: { limit: "panels" } },
  "past its parts": { document: dashboard(`cells: [${listed(1_000, () => "{ kind: Dashboards.TextControl }")}]`), code: LIMIT, says: { limit: "parts" } },
  "past its bytes, most of them repeated": {
    document: dashboard(`cells: [{ panel: { kind: Dashboards.TextPanel, name: p0, text: &note "${"a".repeat(60_000)}" } }, ${listed(4, (index) => `{ panel: { kind: Dashboards.TextPanel, name: p${index + 1}, text: *note } }`)}]`),
    code: LIMIT,
    says: { limit: "bytes", maximum: 262_144 },
  },
  "past its questions, each overlay asking one": {
    document: dashboard(`cells: [${listed(30, (index) => `{ panel: { kind: Dashboards.ChartPanel, name: p${index}, overlays: [${listed(10, () => "{}")}] } }`)}]`),
    code: LIMIT,
    says: { limit: "queries", maximum: 300 },
  },
  "past its questions, of repeats and choices": {
    document: dashboard(`controls: [${listed(200, () => "{ kind: Dashboards.ChoiceControl }")}]\ncells: [${listed(101, (index) => `{ panel: { kind: Dashboards.RepeatPanel, name: p${index} } }`)}]`),
    code: LIMIT,
    says: { limit: "queries", maximum: 300 },
  },
  "of an older YAML, merging a mapping with itself": { document: `%YAML 1.1\n---\n${merging("<<")}`, code: INVALID, says: MULTIPLIED },
  "merging a mapping with itself by a tag": { document: merging("!!merge <<"), code: INVALID, says: MULTIPLIED },
  "nested past the levels of a document": { document: dashboard(`cells: ${"[".repeat(100)}${"]".repeat(100)}`), code: INVALID, says: { issues: [expect.objectContaining({ pointer: "", code: "SCHEMA_NESTING_EXCEEDED" })] } },
  "nested past what a parser can follow": { document: dashboard(`cells: ${"[".repeat(100_000)}`), code: INVALID, says: { issues: [expect.objectContaining({ pointer: "", code: "SCHEMA_NESTING_EXCEEDED" })] } },
  "nested as deeply in blocks": { document: "- ".repeat(100_000), code: INVALID, says: { issues: [expect.objectContaining({ code: "SCHEMA_NESTING_EXCEEDED" })] } },
  "writing one key twice": { document: dashboard("cells: []\ncells: []"), code: INVALID, says: { issues: [expect.objectContaining({ pointer: "", code: "MANIFEST_PARSE_FAILED" })] } },
  "past its expressions, most of them repeated": {
    document: dashboard(`tags: &tags [${listed(100, () => '!cel "a"')}]\ncells: [${listed(50, () => "*tags")}]`),
    code: LIMIT,
    says: { limit: "expressions", maximum: 5_000 },
  },
  "holding itself": { document: dashboard("cells: &all [*all]"), code: INVALID, says: { issues: [expect.objectContaining({ pointer: "", code: "MANIFEST_PARSE_FAILED" })] } },
};

describe("a refused document", () => {
  it.each(Object.entries(REFUSED))("%s is asked about nowhere", async (_what, { document, code, says }) => {
    const { asked, catalog } = catalogAsking();
    await expect(catalog.openDraft({ document, principal: null })).rejects.toMatchObject({ code, data: says });
    await expect(saveDashboard(catalog, { dashboard: "one", document, principal: null })).rejects.toMatchObject({ code, data: says });
    expect(asked).toEqual([]);
  });

  it("is told apart from one whose mistakes the runtime finds", async () => {
    const { asked, catalog } = catalogAsking();
    await expect(catalog.openDraft({ document: dashboard("cells: []"), principal: null })).rejects.toMatchObject({ code: INVALID, data: { issues: [{ code: "WRONG" }] } });
    expect(asked).toEqual(["policy", "runtime"]);
  });
});

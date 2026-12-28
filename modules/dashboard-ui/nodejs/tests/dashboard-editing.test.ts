import { describe, expect, it } from "vitest";
import { DashboardDocument } from "../src/editor/dashboard-document.js";
import { cel, writtenDocument } from "../src/editor/document-writer.js";
import type { Palette, PaletteDataset } from "../src/editor/editor-palette.js";
import { filteredBy } from "../src/editor/dashboard-settings.js";
import { namesAt } from "../src/editor/kind-form.js";
import { CHART_TEMPLATES, templatePanel } from "../src/editor/panel-templates.js";
import { picturesOf } from "../src/editor/preview-pictures.js";

const sales: PaletteDataset = {
  key: "sales",
  dimensions: [
    { name: "orderId", title: "Order", type: "text" },
    { name: "orderedAt", title: "Ordered", type: "instant" },
    { name: "quantity", title: "Order", type: "integer" },
    { name: "region", title: "Region", type: "text" },
  ],
  measures: [{ name: "revenue", title: "Revenue" }],
};
const palette: Palette = { kinds: [], datasets: [sales], composites: [], marks: [], charts: [], shapes: [] };

describe("a panel begun from a template", () => {
  const lines = CHART_TEMPLATES.find(({ name }) => name === "templateLines")!;

  it("asks for the names its dataset has", () => {
    expect(templatePanel(lines, sales)).toEqual({
      kind: "Dashboards.ChartPanel",
      query: { dataset: "sales", dimensions: ["orderedAt", "region"], grains: { orderedAt: "auto" }, measures: ["revenue"] },
      chart: { kind: "Visualization.Plot", marks: [{ kind: "Visualization.LineMark", x: cel("row.orderedAt"), y: cel("row.revenue"), color: cel("row.region") }] },
    });
  });

  it("is not offered over a dataset lacking what it draws", () => {
    expect(templatePanel(lines, { ...sales, dimensions: sales.dimensions.filter(({ type }) => type !== "instant") })).toBeUndefined();
  });
});

describe("letting viewers filter", () => {
  const empty = DashboardDocument.of({ kind: "Dashboards.Dashboard", parameters: { region: { type: "string" } }, cells: [] });

  it("writes a parameter of its own name, its control and its filter", () => {
    expect(filteredBy(empty, palette, "sales", "region").at([])).toEqual({
      ...empty.value,
      parameters: { region: { type: "string" }, region2: { type: "string" } },
      controls: [{ kind: "Dashboards.ChoiceControl", parameter: "region2", label: "Region", dataset: "sales", dimension: "region" }],
      filters: [{ dataset: "sales", dimension: "region", operator: "eq", parameter: "region2" }],
    });
  });

  it("gives the parameter of a dimension the values that dimension has", () => {
    expect(filteredBy(empty, palette, "sales", "quantity").at(["parameters", "quantity"])).toEqual({ type: "integer" });
  });

  it("writes both ends of a period for a time", () => {
    const { controls, filters } = filteredBy(empty, palette, "sales", "orderedAt").value;
    expect(controls).toEqual([{ kind: "Dashboards.DateRangeControl", from: "from", to: "to" }]);
    expect(filters).toEqual([
      { dataset: "sales", dimension: "orderedAt", operator: "gte", parameter: "from" },
      { dataset: "sales", dimension: "orderedAt", operator: "lt", parameter: "to" },
    ]);
  });
});

describe("the names offered at a place", () => {
  it("are said by their titles, the name beside a title two fields share, and only a time takes a grain", () => {
    const document = DashboardDocument.of({ cells: [{ panel: { query: { dataset: "sales", dimensions: ["orderedAt"], measures: ["revenue"] } } }] });
    const at = (...path: (string | number)[]) => ["cells", 0, "panel", "query", ...path];
    expect(namesAt("dimensions", document, palette, at("dimensions"))).toEqual([["orderId", "Order (orderId)"], ["orderedAt", "Ordered"], ["quantity", "Order (quantity)"], ["region", "Region"]]);
    expect(namesAt("timeDimensions", document, palette, at("grains"))).toEqual([["orderedAt", "Ordered"]]);
    expect(namesAt("selected", document, palette, at("sort", 0, "property"))).toEqual([["orderedAt", "Ordered"], ["revenue", "Revenue"]]);
  });
});

describe("the picture of a draft", () => {
  it("is given back panel by panel, those of a section, a tab and a repeat at their own places", () => {
    const text = (word: string) => ({ type: "text", text: word });
    const grid = (...contents: unknown[][]) => ({ type: "grid", cells: contents.map((children) => ({ content: { type: "stack", children } })) });
    const note = (name: string) => ({ panel: { kind: "Dashboards.TextPanel", name } });
    const document = DashboardDocument.parse(
      writtenDocument({ cells: [note("a"), { panel: { kind: "Dashboards.SectionPanel", name: "s", cells: [note("b")] } }, { panel: { kind: "Dashboards.TabsPanel", name: "t", tabs: [{ cells: [] }, { cells: [note("c")] }] } }, { panel: { kind: "Dashboards.RepeatPanel", name: "r", panel: note("d").panel } }] }),
    );
    const { above, panels } = picturesOf(document, [text("Title"), grid([text("A")], [{ type: "collapsible", children: [text("About"), grid([text("B")])] }], [{ type: "tabs", tabs: [{ children: [grid()] }, { children: [grid([text("C")])] }] }], [grid([text("D of one value")], [text("D of another")])])]);
    expect(above).toEqual([text("Title")]);
    expect(Object.fromEntries(["/cells/0/panel", "/cells/1/panel/cells/0/panel", "/cells/2/panel/tabs/1/cells/0/panel", "/cells/3/panel/panel"].map((pointer) => [pointer, panels.get(pointer)]))).toEqual({
      "/cells/0/panel": [text("A")],
      "/cells/1/panel/cells/0/panel": [text("B")],
      "/cells/2/panel/tabs/1/cells/0/panel": [text("C")],
      "/cells/3/panel/panel": [text("D of one value")],
    });
  });
});

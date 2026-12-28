import { expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { prepareChart, type ChartInput } from "../src/index.js";

const defaults: ChartInput = JSON.parse(readFileSync(new URL("../../conformance/defaults.json", import.meta.url), "utf8"));

const read = (name: string) => ({ expression: `row.${name}`, chain: { root: "row", path: [name] } });

it("is laid out again for the widths of another font, and again for the first", () => {
  const chart = prepareChart({
    ...defaults,
    row: { type: "object", properties: { team: { type: "string" }, cost: { type: "number" } } },
    rows: [{ team: "Red", cost: 40 }],
    chart: { kind: "Visualization.Plot", marks: [{ kind: "Visualization.BarMark", x: read("team"), y: read("cost") }] },
  });
  const leftEdge = (width: number) => chart.layout(chart.texts.map(() => width)).panels[0]!.x;
  const narrow = leftEdge(10);
  // The gutter is as wide as the longest label beside the axis.
  expect(leftEdge(25)).toBe(narrow + 15);
  expect(leftEdge(10)).toBe(narrow);
});

it("is drawn at any height up to the one offered, however little was measured for it", () => {
  const rows = Array.from({ length: 12 }, (_, at) => ({ team: `Team ${at}`, cost: 12 - at }));
  const row = { type: "object", properties: { team: { type: "string" }, cost: { type: "number" } } };
  const kinds = {
    Treemap: { levels: [read("team")], value: read("cost") },
    Sunburst: { levels: [read("team")], value: read("cost") },
    Table: { columns: [{ value: read("team") }] },
    Stat: { value: read("cost") },
  };
  for (const [kind, channels] of Object.entries(kinds)) {
    const chart = prepareChart({ ...defaults, row, rows, width: 300, height: 200, chart: { kind: `Visualization.${kind}`, ...channels } });
    const widths = chart.texts.map(() => 30);
    for (const height of [200, 90, 20]) {
      const scene = chart.layout(widths, height);
      expect([scene.height, scene.panels.every(({ y, height: own }) => y + own <= height)]).toEqual([height, true]);
    }
    expect(() => chart.layout(widths, 201)).toThrow(RangeError);
  }
});

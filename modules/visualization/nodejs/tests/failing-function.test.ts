import { expect, it } from "vitest";
import { chartTheme, chartWords, prepareChart, type ChartInput, type DrawMark } from "../src/index.js";

const reading = ((call: { rows: { y: { missing: { deep: number } } }[] }) => call.rows.map(({ y }) => y.missing.deep)) as unknown as DrawMark;
Object.defineProperty(reading, "name", { value: "lollipop" });

const channels = { y: { value: { expression: "row.n" } } };
const over = (chart: ChartInput["chart"]): ChartInput => ({
  chart,
  row: { type: "object", properties: { n: { type: "number" } } },
  rows: [{ n: 1 }],
  overlays: [],
  timeZone: "UTC",
  weekStart: "monday",
  locale: "en",
  now: 0,
  width: 200,
  height: 100,
  theme: chartTheme({}),
  words: chartWords("en"),
  drawingOf: () => reading,
});

it.each([
  ["the custom mark at `marks/0`", { kind: "Visualization.Plot", marks: [{ kind: "Visualization.CustomMark", mark: "lollipop", channels }] }],
  ["the custom chart", { kind: "Visualization.CustomChart", chart: "lollipop", channels }],
])("what a drawing function throws is a failure of %s, naming the function", (part, chart) => {
  const prepared = prepareChart(over(chart));
  let failure: unknown;
  try {
    prepared.layout(prepared.texts.map(() => 10));
  } catch (error) {
    failure = error;
  }
  expect(failure).toMatchObject({ name: "ChartFailure", code: undefined, data: { function: "lollipop" }, cause: expect.any(TypeError) });
  const { message, cause } = failure as Error & { cause: Error };
  expect(message).toBe(`The drawing function \`lollipop\` of ${part} failed: ${cause.message}`);
});

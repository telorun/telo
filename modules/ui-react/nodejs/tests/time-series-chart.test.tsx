// @vitest-environment jsdom
import { act } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { render, type Rendered } from "./harness.js";

let rendered: Rendered | undefined;
afterEach(() => {
  rendered?.unmount();
  rendered = undefined;
});

const minute = (index: number) => new Date(Date.UTC(2026, 10, 5, 10, index * 10)).toISOString();
const points = (values: unknown[]) => values.map((value, index) => ({ time: minute(index), value }));
const SERIES = [
  { labels: { host: "a" }, points: points([1, 2, "NaN", 4, "+Inf", 6, 7]) },
  { labels: { host: "b" }, points: points([2, 2, 3, 3, 4, 4, 5]) },
];

const chart = (over: Record<string, unknown> = {}) => ({
  type: "time-series-chart",
  series: { value: SERIES },
  label: null,
  from: null,
  to: null,
  mode: "line",
  stacked: false,
  format: "number",
  unit: null,
  zoom: null,
  fill: false,
  ...over,
});
const show = (node: unknown) => render({ path: "/", pages: { "/": { title: "Chart", children: [node as never] } } });
const key = (element: Element, name: string) => act(async () => void element.dispatchEvent(new KeyboardEvent("keydown", { key: name, bubbles: true, cancelable: true })));
const pointer = (element: Element, type: string, clientX: number) => act(async () => void element.dispatchEvent(new MouseEvent(type, { clientX, bubbles: true, cancelable: true })));
const readout = (r: Rendered) => r.parts("time-series-readout-item").map((item) => item.textContent);

describe("a time series chart", () => {
  it("draws a line per run of values, a gap ending a run and a lone point drawn as a dot", async () => {
    rendered = await show(chart());
    const [a, b] = ["a", "b"].map((_, index) => rendered!.parts("time-series-line").filter((line) => line.getAttribute("data-series") === String(index)));
    expect(a.map((line) => line.tagName.toLowerCase())).toEqual(["path", "circle", "path"]);
    expect(b.map((line) => line.tagName.toLowerCase())).toEqual(["path"]);
    expect(rendered.parts("time-series-legend-item").map((item) => item.textContent)).toEqual(["host=a", "host=b"]);
  });

  it("draws nothing but a notice when no series holds a value in the range", async () => {
    rendered = await show(chart({ series: { value: [{ labels: {}, points: points(["NaN", "-Inf"]) }] } }));
    expect(rendered.part("time-series-empty").textContent).toBe("No data in this range.");
    expect(rendered.parts("time-series-plot")).toEqual([]);
    rendered.unmount();
    rendered = await show(chart({ series: { value: [] } }));
    expect(rendered.part("time-series-empty")).toBeTruthy();
  });

  it("reads out every shown series' value at the instant the arrow keys reach, a gap as no value", async () => {
    rendered = await show(chart({ unit: { message: ["req/s"], lang: "en" } }));
    const plot = rendered.part("time-series-plot");
    await key(plot, "ArrowRight");
    expect(readout(rendered)).toEqual(["host=a1 req/s", "host=b2 req/s"]);
    await key(plot, "ArrowRight");
    await key(plot, "ArrowRight");
    expect(readout(rendered)).toEqual(["host=aNo value", "host=b3 req/s"]);
    await key(plot, "Escape");
    expect(rendered.parts("time-series-readout")).toEqual([]);
  });

  it("reads out at the instant nearest the pointer", async () => {
    rendered = await show(chart());
    const plot = rendered.part("time-series-plot");
    // The plot spans x = 64 to 628 for the seven points; the pointer is nearest the fifth.
    await pointer(plot, "pointermove", 64 + 564 * (4 / 6) + 3);
    expect(rendered.part("time-series-readout-time").getAttribute("datetime")).toBe(minute(4));
  });

  it("hides and shows a series from its legend entry, which says so", async () => {
    rendered = await show(chart());
    const [legendA] = rendered.parts("time-series-legend-item");
    await rendered.click(legendA);
    expect(legendA.getAttribute("aria-pressed")).toBe("false");
    expect(rendered.parts("time-series-line").map((line) => line.getAttribute("data-series"))).toEqual(["1"]);
    await key(rendered.part("time-series-plot"), "ArrowRight");
    expect(readout(rendered)).toEqual(["host=b2"]);
    await rendered.click(legendA);
    expect(legendA.getAttribute("aria-pressed")).toBe("true");
    expect(rendered.parts("time-series-line").length).toBe(4);
  });

  it("zooms into the span dragged, writes it to the address parameters it names and resets it", async () => {
    rendered = await show(chart({ zoom: { from: "from", to: "to" } }));
    const plot = rendered.part("time-series-plot");
    expect(rendered.parts("time-series-reset")).toEqual([]);
    await pointer(plot, "pointerdown", 64 + 564 / 3);
    await pointer(plot, "pointermove", 64 + (564 * 2) / 3);
    expect(rendered.part("time-series-selection")).toBeTruthy();
    await pointer(plot, "pointerup", 64 + (564 * 2) / 3);
    const search = new URLSearchParams(window.location.search);
    expect([search.get("from"), search.get("to")]).toEqual([minute(2), minute(4)]);
    expect(rendered.parts("time-series-selection")).toEqual([]);
    await rendered.click(rendered.part("time-series-reset"));
    expect(window.location.search).toBe("");
    expect(rendered.parts("time-series-reset")).toEqual([]);
  });

  it("does not zoom on a click that did not drag", async () => {
    rendered = await show(chart());
    const plot = rendered.part("time-series-plot");
    await pointer(plot, "pointerdown", 200);
    await pointer(plot, "pointerup", 202);
    expect(rendered.parts("time-series-reset")).toEqual([]);
  });

  it("draws the range the page gives, over the data's own", async () => {
    rendered = await show(chart({ from: { value: minute(1) }, to: { value: minute(3) } }));
    const axis = rendered.parts("time-series-axis").map((label) => label.textContent);
    expect(axis.slice(-5)[0]).toMatch(/10:10/);
    expect(axis.slice(-5)[4]).toMatch(/10:30/);
  });
});
